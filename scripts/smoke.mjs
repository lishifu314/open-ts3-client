#!/usr/bin/env node
/**
 * Two-client local integration smoke test:
 *  1) connect alice and bob with freshly generated identities,
 *  2) relay a channel text message,
 *  3) relay one encoded voice frame alice -> bob,
 *  4) echo that frame bob -> alice and verify the bytes.
 *
 * The encoded frame is the 3-byte Opus silence frame (F8 FF FE). This checks
 * transport/relay/echo only; it is not a microphone or audio-quality test.
 */
import { generateIdentitySync } from "@honeybbq/teamspeak/client";
import { sendChannelMessage, updateClient } from "@honeybbq/teamspeak";
import { connectTs3Client, createTs3Client, formatVoiceStats, runVoiceEcho, wait } from "../src/ts3-client.mjs";

const addr = process.env.TEAMSPEAK_ADDR || "127.0.0.1:9987";
const FRAME = Uint8Array.from([0xf8, 0xff, 0xfe]);
const TEXT = "open-ts3-client smoke: hello channel";
const VOICE_TIMEOUT_MS = 10_000;

function options(nickname) {
  return {
    addr,
    nickname,
    serverPassword: undefined,
    defaultChannel: undefined,
    channelPassword: undefined,
    noReconnect: true,
    verbose: false,
    connectTimeoutMs: 20_000,
  };
}

function eventPromise(client, name, predicate) {
  return new Promise((resolve) => {
    const off = client.on(name, (payload) => {
      if (!predicate(payload)) return;
      off();
      resolve(payload);
    });
  });
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms} ms）`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function sameBytes(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function hex(bytes) {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join(" ");
}

async function main() {
  // Smoke identities are ephemeral and never written to disk.
  const alice = createTs3Client(generateIdentitySync(8), options("open-ts3-alice"));
  const bob = createTs3Client(generateIdentitySync(8), options("open-ts3-bob"));
  let exitCode = 0;

  const bobText = eventPromise(
    bob,
    "textMessage",
    (message) => message.invokerID === alice.clientID && message.message === TEXT,
  );
  const bobVoice = eventPromise(
    bob,
    "voiceData",
    (voice) =>
      voice.clientID === alice.clientID &&
      !voice.whisper &&
      voice.data.length > 0 &&
      sameBytes(voice.data, FRAME),
  );
  const bobEchoSent = bobVoice.then((voice) => {
    bob.sendVoice(voice.data, voice.codec);
    return voice;
  });
  const aliceEcho = eventPromise(
    alice,
    "voiceData",
    (voice) =>
      voice.clientID === bob.clientID &&
      !voice.whisper &&
      voice.data.length > 0 &&
      sameBytes(voice.data, FRAME),
  );

  try {
    console.log(`[smoke] 目标服务器: ${addr}`);
    await Promise.all([
      connectTs3Client(alice, { connectTimeoutMs: 20_000 }),
      connectTs3Client(bob, { connectTimeoutMs: 20_000 }),
    ]);
    console.log(`[smoke] PASS connect alice clientID=${alice.clientID} session=${alice.session}`);
    console.log(`[smoke] PASS connect bob   clientID=${bob.clientID} session=${bob.session}`);
    if (alice.channelID !== bob.channelID) {
      throw new Error(`两个客户端不在同一默认频道: alice=${alice.channelID}, bob=${bob.channelID}`);
    }
    console.log(`[smoke] PASS same initial channel cid=${alice.channelID}`);

    const voiceFlags = {
      isInputMuted: false,
      isOutputMuted: false,
      hasInputHardware: true,
      hasOutputHardware: true,
      isAway: false,
    };
    await Promise.all([
      updateClient(alice, voiceFlags, { timeoutMs: 5_000 }),
      updateClient(bob, voiceFlags, { timeoutMs: 5_000 }),
    ]);

    await sendChannelMessage(alice, TEXT);
    await withTimeout(bobText, VOICE_TIMEOUT_MS, "文字消息中继");
    console.log(`[smoke] PASS text relay alice -> bob: "${TEXT}"`);

    alice.sendVoice(FRAME, 4);
    await withTimeout(bobVoice, VOICE_TIMEOUT_MS, "语音帧 alice -> bob");
    await withTimeout(bobEchoSent, VOICE_TIMEOUT_MS, "bob 发送语音回显");
    console.log(`[smoke] PASS voice relay alice -> bob: ${FRAME.length} bytes [${hex(FRAME)}], codec=4 (OpusVoice)`);

    const echoed = await withTimeout(aliceEcho, VOICE_TIMEOUT_MS, "语音回显 bob -> alice");
    console.log(
      `[smoke] PASS voice echo bob -> alice: ${echoed.data.length} bytes [${hex(echoed.data)}], codec=${echoed.codec}`,
    );

    // Also exercise the same helper the CLI --echo-voice mode uses.
    const controller = new AbortController();
    const helperTask = runVoiceEcho(bob, {
      signal: controller.signal,
      log: (line) => console.log(`[smoke] helper: ${line}`),
    });
    const helperVoice = eventPromise(
      bob,
      "voiceData",
      (voice) =>
        voice.clientID === alice.clientID &&
        !voice.whisper &&
        voice.data.length > 0 &&
        sameBytes(voice.data, FRAME),
    );
    await wait(50);
    alice.sendVoice(FRAME, 4);
    await withTimeout(helperVoice, VOICE_TIMEOUT_MS, "runVoiceEcho helper 接收");
    await wait(200);
    controller.abort();
    const echoStats = await helperTask;
    if (echoStats.echoed < 1) throw new Error("runVoiceEcho helper 没有回显任何语音帧");
    console.log(`[smoke] PASS runVoiceEcho helper stats: ${formatVoiceStats(echoStats)}`);

    console.log("[smoke] RESULT: PASS (connect + channels + text relay + voice relay + voice echo)");
  } catch (error) {
    exitCode = 1;
    console.error(`[smoke] RESULT: FAIL — ${error?.message ?? error}`);
  } finally {
    const settled = await Promise.allSettled([
      alice.disconnect({ reasonMessage: "smoke shutdown" }),
      bob.disconnect({ reasonMessage: "smoke shutdown" }),
    ]);
    const failedDisconnect = settled.find((result) => result.status === "rejected");
    if (failedDisconnect) {
      console.error(`[smoke] disconnect warning: ${failedDisconnect.reason?.message ?? failedDisconnect.reason}`);
    } else {
      console.log("[smoke] PASS cleanup: both clients disconnected");
    }
  }

  return exitCode;
}

main().then((code) => {
  process.exitCode = code;
});
