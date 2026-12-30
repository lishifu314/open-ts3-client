import { Client, defaultClientShouldRetry } from "@honeybbq/teamspeak/client";
import { Codec, listChannels, listClients, sendChannelMessage } from "@honeybbq/teamspeak";
import { createPacer } from "./pace.mjs";

export { Codec, sendChannelMessage };

/** Make untrusted server text safe for a single terminal line. */
export function safeDisplay(value, maxLength = 120) {
  const clean = String(value ?? "")
    // CSI and OSC escape sequences.
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    // C0/C1 controls, DEL, and bidi embedding/override controls.
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, Math.max(0, maxLength - 1))}…`;
}

function resolveLogger(options, prefix) {
  if (!options.verbose) return undefined;
  const tag = prefix || "[ts3]";
  const write = (level, msg, ...args) => {
    const extra = args.length ? ` ${args.map((x) => safeDisplay(x, 500)).join(" ")}` : "";
    console.error(`${tag} [${level}] ${safeDisplay(msg, 500)}${extra}`);
  };
  return {
    debug: (msg, ...args) => write("debug", msg, ...args),
    info: (msg, ...args) => write("info", msg, ...args),
    warn: (msg, ...args) => write("warn", msg, ...args),
    error: (msg, ...args) => write("error", msg, ...args),
  };
}

/**
 * Build a TeamSpeak voice-protocol client from an Identity object.
 * Identity material stays inside the SDK; only optional redacted SDK logs are emitted.
 */
export function createTs3Client(identity, options, { loggerPrefix, onFlood } = {}) {
  const clientOptions = {
    logger: resolveLogger(options, loggerPrefix),
    lineMiddleware: [createPacer({ onFlood })],
  };

  if (!options.noReconnect) {
    clientOptions.reconnect = { shouldRetry: defaultClientShouldRetry };
  }
  if (options.serverPassword) clientOptions.serverPassword = options.serverPassword;
  if (options.defaultChannel) clientOptions.defaultChannel = options.defaultChannel;
  if (options.channelPassword) clientOptions.defaultChannelPassword = options.channelPassword;

  return new Client(identity, options.addr, options.nickname, clientOptions);
}

/** Connect and wait until the server view (channels/clients) is ready. */
export async function connectTs3Client(client, options = {}) {
  const connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
  await client.connect({ signal: AbortSignal.timeout(connectTimeoutMs) });
  await client.view.whenReady({ signal: AbortSignal.timeout(8_000) });
  return client;
}

/**
 * A listing has a few columns only: no avatar, for one. The live view knows
 * everything about whoever is visible, so its values go over the listing's.
 */
function withView(rows, view) {
  return rows.map((row) => {
    const seen = view.get(row.id);
    if (!seen) return row;
    return { ...row, ...Object.fromEntries(Object.entries(seen).filter(([, value]) => value !== undefined)) };
  });
}

/**
 * Current channels and clients. Try the complete server listings first, then
 * fall back per-list to the SDK's real-time server view. Stock TeamSpeak 3
 * guests often lack the channel/client list permissions (error 2568), while
 * the view still contains their current channel and the visible clients.
 *
 * @returns {{ channels: any[], clients: any[], source: "query" | "view" | "partial", limitations: string[] }}
 */
export async function fetchSnapshot(client) {
  const [channelResult, clientResult] = await Promise.allSettled([
    listChannels(client, { timeoutMs: 5_000 }),
    listClients(client, { timeoutMs: 5_000, away: true, voice: true, groups: true }),
  ]);
  const limitations = [];
  if (channelResult.status === "rejected") {
    limitations.push(`频道完整列表: ${safeDisplay(channelResult.reason?.message ?? channelResult.reason, 240)}`);
  }
  if (clientResult.status === "rejected") {
    limitations.push(`客户端完整列表: ${safeDisplay(clientResult.reason?.message ?? clientResult.reason, 240)}`);
  }

  const channels = channelResult.status === "fulfilled"
    ? withView(channelResult.value, client.view.channels)
    : [...client.view.channels.values()];
  const clients = clientResult.status === "fulfilled"
    ? withView(clientResult.value, client.view.clients)
    : [...client.view.clients.values()];
  const source = limitations.length === 0 ? "query" : limitations.length === 2 ? "view" : "partial";
  return { channels, clients, source, limitations };
}

export function formatChannels(channels, clients = []) {
  const counts = new Map();
  for (const client of clients) {
    counts.set(client.channelID, (counts.get(client.channelID) ?? 0) + 1);
  }
  const lines = ["频道 (id / 名称 / 人数):"];
  if (channels.length === 0) {
    lines.push("  (无频道或无权限查看)");
    return lines.join("\n");
  }
  for (const channel of channels) {
    const marker = channel.hasPassword ? " [有密码]" : "";
    lines.push(`  ${channel.id}  ${safeDisplay(channel.name, 60)}  (${counts.get(channel.id) ?? 0} 人)${marker}`);
  }
  return lines.join("\n");
}

export function formatClients(clients) {
  const lines = ["客户端 (id / 昵称 / 频道ID / 类型):"];
  if (clients.length === 0) {
    lines.push("  (无客户端或无权限查看)");
    return lines.join("\n");
  }
  for (const client of clients) {
    lines.push(`  ${client.id}  ${safeDisplay(client.nickname, 60)}  cid=${client.channelID}  type=${client.type}`);
  }
  return lines.join("\n");
}

/**
 * Print incoming private/channel/server text messages. Returns an unsubscribe function.
 */
export function attachTextMessageLogger(client, sink = (line) => console.log(line)) {
  return client.on("textMessage", (message) => {
    const scope = message.targetMode === 1 ? "私聊" : message.targetMode === 2 ? "频道" : "服务器";
    sink(`[${scope}] ${safeDisplay(message.invokerName, 60)}: ${safeDisplay(message.message, 500)}`);
  });
}

export function formatVoiceStats(stats) {
  return `收到 ${stats.received}，回显 ${stats.echoed}，跳过 ${stats.skipped}，失败 ${stats.failed}，回显字节 ${stats.bytes}`;
}

/**
 * Echo non-whisper voice frames from other clients back to the channel.
 * This only relays encoded Opus frames; decoding, microphone capture, and
 * speaker playback belong to an application audio layer.
 */
export async function runVoiceEcho(client, { signal, log = () => {} } = {}) {
  const stats = { received: 0, echoed: 0, skipped: 0, failed: 0, bytes: 0 };
  try {
    for await (const voice of client.events("voiceData", { signal })) {
      stats.received += 1;
      if (voice.whisper || voice.clientID === client.clientID || voice.data.length === 0) {
        stats.skipped += 1;
        continue;
      }
      try {
        client.sendVoice(voice.data, voice.codec);
        stats.echoed += 1;
        stats.bytes += voice.data.length;
        if (stats.echoed === 1 || stats.echoed % 100 === 0) {
          log(`已回显 ${stats.echoed} 个语音帧（来自客户端 ${voice.clientID}，本帧 ${voice.data.length} 字节）`);
        }
      } catch (error) {
        stats.failed += 1;
        log(`语音回显失败: ${safeDisplay(error?.message ?? error, 300)}`);
      }
    }
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
  return stats;
}

/**
 * Resolve after ms milliseconds (or immediately on abort). With ms <= 0 it
 * waits until the signal aborts. A timer wakes the caller cleanly; the signal
 * event listener is always removed.
 */
export function wait(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer;
    const done = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    if (typeof ms === "number" && ms > 0) timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
