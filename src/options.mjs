import os from "node:os";
import path from "node:path";
import {
  DEFAULT_BITRATE_KBPS,
  DEFAULT_CAPTURE_PROCESSING,
  DEFAULT_VAD_THRESHOLD,
  DEFAULT_VOICE_QUALITY,
  DEFAULT_VOLUME,
  MAX_BITRATE_KBPS,
  MIN_BITRATE_KBPS,
  VOICE_QUALITY_PRESETS,
} from "./audio.mjs";

export const DEFAULT_IDENTITY_FILE = path.join(os.homedir(), ".open-ts3-client", "identity.txt");

export const HELP_TEXT = `open-ts3-client — 可实连的开源 TeamSpeak 3 客户端 CLI

用法:
  node src/cli.mjs [选项]

连接:
  --addr <host[:port]>            服务器地址，默认 127.0.0.1（端口可省略，默认 9987）
  --nickname <name>               昵称，默认 open-ts3-client
  --server-password <password>    服务器密码（也可用环境变量 TEAMSPEAK_SERVER_PASSWORD）
  --default-channel <name>        初始频道名；省略则加入服务器默认频道
  --channel-password <password>   初始频道密码
  --identity-file <path>          身份文件，默认 ~/.open-ts3-client/identity.txt
  --no-reconnect                  关闭断线自动重连
  --connect-timeout-ms <ms>       连接超时，默认 15000

动作与退出:
  --message <text>                连上后向当前频道发送一条文字消息
  --voice                         启用完整语音：麦克风采集 + Opus + 发送 + 接收 + 扬声器播放
  --no-mic                        只接收并播放语音（自动启用语音模式）
  --no-playback                   只采集并发送语音（自动启用语音模式）
  --echo-voice                    只回显其他客户端发来的 Opus 语音帧，不做播放
  --list-audio                    列出可用录音设备后退出（Windows/ffmpeg dshow）
  --listen-ms <ms>                监听指定毫秒后自动退出；默认 0 表示持续运行到 Ctrl+C
  --verbose                       在 stderr 输出 SDK 连接日志
  --help, -h                      显示本帮助

语音与音频:
  --input-device <device>         麦克风设备名（Windows 为 dshow 列表中的名字）
  --input-format <format>         覆盖 ffmpeg 输入格式，默认 Windows=dshow / Linux=pulse / macOS=avfoundation
  --vad-threshold <0..1>          语音活动门限（归一化 RMS），默认 ${DEFAULT_VAD_THRESHOLD}；0 表示始终发送
  --quality <档位>                音质档位：economy（${VOICE_QUALITY_PRESETS.economy.bitrateKbps} kbps）/ standard（${VOICE_QUALITY_PRESETS.standard.bitrateKbps} kbps，默认）/ clear（${VOICE_QUALITY_PRESETS.clear.bitrateKbps} kbps）
  --bitrate <kbps>                自定义 Opus 码率，范围 ${MIN_BITRATE_KBPS}-${MAX_BITRATE_KBPS}；给出时覆盖 --quality
  --no-highpass                   关闭 80 Hz 高通滤波（默认开，+0 ms）
  --no-denoise                    关闭 afftdn 降噪（默认开，约 +20 ms）
  --agc                           开启 speechnorm 自动增益（默认关，约 +20 ms）
  --volume <0..100>               播放音量，默认 ${DEFAULT_VOLUME}
  需要 PATH 中有 ffmpeg 与 ffplay，也可用 FFMPEG_PATH / FFPLAY_PATH 指定。
  默认使用系统默认输出设备；Windows 麦克风留空时自动选择 dshow 的第一个 audio 输入。

环境变量:
  TEAMSPEAK_ADDR, TEAMSPEAK_NICKNAME, TEAMSPEAK_SERVER_PASSWORD,
  TEAMSPEAK_DEFAULT_CHANNEL, TEAMSPEAK_CHANNEL_PASSWORD,
  TEAMSPEAK_IDENTITY_FILE, TEAMSPEAK_IDENTITY, FFMPEG_PATH, FFPLAY_PATH

示例:
  npm start -- --addr 127.0.0.1:9987 --nickname demo --voice
  npm start -- --addr 127.0.0.1 --nickname demo --no-mic
  npm start -- --addr 127.0.0.1 --nickname demo --no-playback
  npm start -- --addr 127.0.0.1 --list-audio
  npm start -- --addr 127.0.0.1 --message "hello" --listen-ms 2500
  npm run smoke
  npm run voice-smoke

说明:
  --voice / --no-mic / --no-playback 与 --echo-voice 不能同时使用。
  TEAMSPEAK_IDENTITY 可直接提供 Identity.export() 文本，优先级高于身份文件，且不会写入磁盘。
  身份文件包含私钥，请按密码同级敏感信息保管，勿提交或外传。`;

const VALUE_FLAGS = new Map([
  ["--addr", "addr"],
  ["--nickname", "nickname"],
  ["--server-password", "serverPassword"],
  ["--default-channel", "defaultChannel"],
  ["--channel-password", "channelPassword"],
  ["--identity-file", "identityFile"],
  ["--message", "message"],
  ["--listen-ms", "listenMs"],
  ["--connect-timeout-ms", "connectTimeoutMs"],
  ["--input-device", "inputDevice"],
  ["--input-format", "inputFormat"],
  ["--vad-threshold", "vadThreshold"],
  ["--bitrate", "bitrateKbps"],
  ["--quality", "voiceQuality"],
  ["--volume", "volume"],
]);

const BOOLEAN_FLAGS = new Map([
  ["--echo-voice", "echoVoice"],
  ["--voice", "voice"],
  ["--no-mic", "noMic"],
  ["--no-playback", "noPlayback"],
  ["--list-audio", "listAudio"],
  ["--no-highpass", "noHighpass"],
  ["--no-denoise", "noDenoise"],
  ["--agc", "agc"],
  ["--no-reconnect", "noReconnect"],
  ["--verbose", "verbose"],
  ["--help", "help"],
  ["-h", "help"],
]);

function parseBoolean(valueText, flag) {
  if (valueText === undefined) return true;
  if (/^(1|true|yes|on)$/i.test(valueText)) return true;
  if (/^(0|false|no|off)$/i.test(valueText)) return false;
  throw new Error(`${flag} expects true/false`);
}

function parseInteger(valueText, flag, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (valueText === undefined || !/^\d+$/.test(valueText)) {
    throw new Error(`${flag} expects an integer`);
  }
  const value = Number(valueText);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${flag} expects an integer in [${min}, ${max}]`);
  }
  return value;
}

function parseUnitNumber(valueText, flag) {
  if (valueText === undefined || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(valueText)) {
    throw new Error(`${flag} expects a number in [0, 1]`);
  }
  const value = Number(valueText);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${flag} expects a number in [0, 1]`);
  }
  return value;
}

/**
 * Merge environment defaults with CLI flags. Returns only presentation/runtime
 * options; never export identity material or log option objects.
 */
export function readOptions(argv = process.argv.slice(2), env = process.env) {
  const cli = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== "string" || !arg.startsWith("-")) {
      throw new Error(`Unexpected argument: ${String(arg)}`);
    }

    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inlineValue = eq >= 0 ? arg.slice(eq + 1) : undefined;

    if (BOOLEAN_FLAGS.has(flag)) {
      cli.set(BOOLEAN_FLAGS.get(flag), parseBoolean(inlineValue, flag));
      continue;
    }

    if (VALUE_FLAGS.has(flag)) {
      let value = inlineValue;
      if (value === undefined) {
        i += 1;
        if (i >= argv.length) throw new Error(`${flag} requires a value`);
        value = argv[i];
      }
      cli.set(VALUE_FLAGS.get(flag), value);
      continue;
    }

    throw new Error(`Unknown option: ${flag}`);
  }

  const raw = {
    addr: cli.get("addr") ?? env.TEAMSPEAK_ADDR ?? "127.0.0.1",
    nickname: cli.get("nickname") ?? env.TEAMSPEAK_NICKNAME ?? "open-ts3-client",
    serverPassword: cli.get("serverPassword") ?? env.TEAMSPEAK_SERVER_PASSWORD ?? undefined,
    defaultChannel: cli.get("defaultChannel") ?? env.TEAMSPEAK_DEFAULT_CHANNEL ?? undefined,
    channelPassword: cli.get("channelPassword") ?? env.TEAMSPEAK_CHANNEL_PASSWORD ?? undefined,
    identityFile: cli.get("identityFile") ?? env.TEAMSPEAK_IDENTITY_FILE ?? DEFAULT_IDENTITY_FILE,
    identity: env.TEAMSPEAK_IDENTITY ?? undefined,
    message: cli.get("message"),
    echoVoice: cli.get("echoVoice") ?? false,
    voice: cli.get("voice") ?? false,
    noMic: cli.get("noMic") ?? false,
    noPlayback: cli.get("noPlayback") ?? false,
    listAudio: cli.get("listAudio") ?? false,
    inputDevice: cli.get("inputDevice"),
    inputFormat: cli.get("inputFormat"),
    vadThreshold: parseUnitNumber(
      cli.get("vadThreshold") ?? String(DEFAULT_VAD_THRESHOLD),
      "--vad-threshold",
    ),
    voiceQuality: cli.get("voiceQuality") ?? DEFAULT_VOICE_QUALITY,
    bitrateKbps: cli.has("bitrateKbps")
      ? parseInteger(cli.get("bitrateKbps"), "--bitrate", { min: MIN_BITRATE_KBPS, max: MAX_BITRATE_KBPS })
      : null,
    processing: {
      highpass: cli.has("noHighpass") ? !cli.get("noHighpass") : DEFAULT_CAPTURE_PROCESSING.highpass,
      denoise: cli.has("noDenoise") ? !cli.get("noDenoise") : DEFAULT_CAPTURE_PROCESSING.denoise,
      agc: cli.get("agc") ?? DEFAULT_CAPTURE_PROCESSING.agc,
    },
    volume: parseInteger(
      cli.get("volume") ?? String(DEFAULT_VOLUME),
      "--volume",
      { min: 0, max: 100 },
    ),
    listenMs: parseInteger(cli.get("listenMs") ?? "0", "--listen-ms", { min: 0 }),
    connectTimeoutMs: parseInteger(
      cli.get("connectTimeoutMs") ?? "15000",
      "--connect-timeout-ms",
      { min: 100, max: 600_000 },
    ),
    noReconnect: cli.get("noReconnect") ?? env.TEAMSPEAK_NO_RECONNECT === "1",
    verbose: cli.get("verbose") ?? false,
    help: cli.get("help") ?? false,
  };

  if (typeof raw.addr !== "string" || raw.addr.trim() === "") {
    throw new Error("--addr must be a non-empty host name or IP address");
  }
  if (typeof raw.nickname !== "string" || raw.nickname.trim() === "") {
    throw new Error("--nickname must be non-empty");
  }
  if (typeof raw.identityFile !== "string" || raw.identityFile.trim() === "") {
    throw new Error("--identity-file must be a non-empty path");
  }

  const voiceRequested = raw.voice || raw.noMic || raw.noPlayback;
  if (voiceRequested && raw.noMic && raw.noPlayback) {
    throw new Error("语音模式至少保留麦克风或播放之一");
  }
  if (voiceRequested && raw.echoVoice) {
    throw new Error("--echo-voice cannot be combined with --voice / --no-mic / --no-playback");
  }
  const quality = String(raw.voiceQuality).toLowerCase();
  if (!Object.hasOwn(VOICE_QUALITY_PRESETS, quality)) {
    throw new Error(`--quality expects one of: ${Object.keys(VOICE_QUALITY_PRESETS).join(", ")}`);
  }
  if (raw.inputDevice !== undefined && (typeof raw.inputDevice !== "string" || raw.inputDevice.trim() === "")) {
    throw new Error("--input-device must be non-empty");
  }
  if (raw.inputFormat !== undefined) {
    if (typeof raw.inputFormat !== "string" || !/^[a-z0-9_]+$/i.test(raw.inputFormat)) {
      throw new Error("--input-format must be a simple ffmpeg format name");
    }
  }

  return {
    ...raw,
    addr: raw.addr.trim(),
    nickname: raw.nickname.trim(),
    defaultChannel: raw.defaultChannel === "" ? undefined : raw.defaultChannel,
    identityFile: path.resolve(raw.identityFile),
    inputDevice: raw.inputDevice === undefined ? undefined : raw.inputDevice.trim(),
    inputFormat: raw.inputFormat === undefined ? undefined : raw.inputFormat.trim(),
    voiceQuality: raw.bitrateKbps === null ? quality : "custom",
    bitrateKbps: raw.bitrateKbps ?? VOICE_QUALITY_PRESETS[quality].bitrateKbps ?? DEFAULT_BITRATE_KBPS,
    voice: voiceRequested,
    mic: voiceRequested && !raw.noMic,
    playback: voiceRequested && !raw.noPlayback,
  };
}
