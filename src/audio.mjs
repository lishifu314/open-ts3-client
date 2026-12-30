import { spawn } from "node:child_process";

/** TeamSpeak Opus voice is carried as 48 kHz mono 16-bit PCM before encoding. */
export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 1;
export const AUDIO_FRAME_MS = 20;
export const AUDIO_FRAME_SAMPLES = 960;
export const AUDIO_FRAME_BYTES = AUDIO_FRAME_SAMPLES * 2;
export const DEFAULT_VAD_THRESHOLD = 0.005;
/**
 * Default Opus bitrate. 48 kbps is the measured sweet spot for 20 ms mono
 * voice (PESQ-WB 3.99 -> 4.28 over 32 kbps, for
 * ~14 kbps more) and close to the official client's best Opus Voice quality
 * (q=10 -> (10*512+512)*8 = 45 kbps).
 */
export const DEFAULT_BITRATE_KBPS = 48;
export const DEFAULT_VOLUME = 100;
export const MIN_BITRATE_KBPS = 6;
/**
 * TeamSpeak drops voice frames over 484 bytes. At 20 ms, 128 kbps already
 * produced oversized VBR frames in testing, so the ceiling is 96 kbps.
 */
export const MAX_BITRATE_KBPS = 96;

/** Named quality presets; "custom" keeps the user's own bitrate. */
export const VOICE_QUALITY_PRESETS = Object.freeze({
  economy: Object.freeze({ bitrateKbps: 24, label: "省流量" }),
  standard: Object.freeze({ bitrateKbps: 48, label: "标准" }),
  clear: Object.freeze({ bitrateKbps: 64, label: "清晰" }),
});
export const DEFAULT_VOICE_QUALITY = "standard";

export function normalizeVoiceQuality(value, fallback = DEFAULT_VOICE_QUALITY) {
  const name = String(value ?? "").trim().toLowerCase();
  if (name === "custom" || Object.hasOwn(VOICE_QUALITY_PRESETS, name)) return name;
  return fallback;
}

/** Bitrate for a preset; "custom" (or unknown) returns the given custom bitrate. */
export function bitrateForQuality(quality, customKbps = DEFAULT_BITRATE_KBPS) {
  const name = normalizeVoiceQuality(quality, "custom");
  if (name !== "custom") return VOICE_QUALITY_PRESETS[name].bitrateKbps;
  return normalizeBitrate(customKbps);
}

/**
 * Optional ffmpeg capture processing for the CLI path, with the latency each
 * filter added in a real-time pipe test (FFmpeg 6.1, 20 ms chunks):
 *   highpass  ~0 ms   removes rumble/handling noise below 80 Hz
 *   denoise   ~20 ms  afftdn FFT noise reduction
 *   agc       ~20 ms  speechnorm speech level normalizer
 * dynaudnorm was rejected: ~2.3 s of buffering in a live pipe.
 */
export const DEFAULT_CAPTURE_PROCESSING = Object.freeze({
  highpass: true,
  denoise: true,
  agc: false,
});
export const CAPTURE_FILTER_LATENCY_MS = Object.freeze({ highpass: 0, denoise: 20, agc: 20 });

export function normalizeCaptureProcessing(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_CAPTURE_PROCESSING)) {
    out[key] = typeof raw[key] === "boolean" ? raw[key] : DEFAULT_CAPTURE_PROCESSING[key];
  }
  return out;
}

/** ffmpeg -af chain for the enabled processing steps, or "" when all are off. */
export function buildCaptureFilter(processing = DEFAULT_CAPTURE_PROCESSING) {
  const p = normalizeCaptureProcessing(processing);
  const filters = [];
  if (p.highpass) filters.push("highpass=f=80");
  if (p.denoise) filters.push("afftdn=nr=12:nf=-40");
  if (p.agc) filters.push("speechnorm=e=6:r=0.0005:l=1");
  return filters.join(",");
}

export function captureFilterLatencyMs(processing = DEFAULT_CAPTURE_PROCESSING) {
  const p = normalizeCaptureProcessing(processing);
  return Object.keys(CAPTURE_FILTER_LATENCY_MS).reduce((sum, key) => sum + (p[key] ? CAPTURE_FILTER_LATENCY_MS[key] : 0), 0);
}

/** dshow capture buffer in ms; ffmpeg's device default can hand out ~0.5 s chunks. */
export const DSHOW_AUDIO_BUFFER_MS = 40;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeVolume(value, fallback = DEFAULT_VOLUME) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return clamp(Math.round(number), 0, 100);
}

/** VAD threshold as normalized RMS in [0, 1]; 0 disables VAD. */
export function normalizeVadThreshold(value, fallback = DEFAULT_VAD_THRESHOLD) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return clamp(number, 0, 1);
}

export function normalizeBitrate(value, fallback = DEFAULT_BITRATE_KBPS) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return clamp(Math.round(number), MIN_BITRATE_KBPS, MAX_BITRATE_KBPS);
}

/** Root-mean-square amplitude of signed 16-bit little-endian mono PCM, in sample units. */
export function pcmRms(pcm) {
  const samples = Math.floor(pcm.length / 2);
  if (samples <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples; i += 1) {
    const sample = pcm.readInt16LE(i * 2);
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
}

/** Voice activity decision on a normalized 0..1 RMS threshold. Threshold <= 0 disables VAD. */
export function isVoiced(pcm, threshold = DEFAULT_VAD_THRESHOLD) {
  if (!pcm || pcm.length === 0) return false;
  if (!(Number(threshold) > 0)) return true;
  return pcmRms(pcm) / 32768 >= threshold;
}

/** Re-frame an arbitrary byte stream into fixed-size PCM frames. */
export class PcmFramer {
  constructor(frameBytes = AUDIO_FRAME_BYTES) {
    if (!Number.isInteger(frameBytes) || frameBytes <= 0) {
      throw new Error("frameBytes must be a positive integer");
    }
    this.frameBytes = frameBytes;
    this.pending = null;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return [];
    let data = chunk;
    if (this.pending) {
      data = Buffer.concat([this.pending, chunk]);
      this.pending = null;
    }
    const frames = [];
    let offset = 0;
    while (data.length - offset >= this.frameBytes) {
      frames.push(data.subarray(offset, offset + this.frameBytes));
      offset += this.frameBytes;
    }
    if (offset < data.length) this.pending = Buffer.from(data.subarray(offset));
    return frames;
  }

  reset() {
    this.pending = null;
  }
}

/** Extract `"name" (audio)` entries from ffmpeg's dshow device listing. */
export function parseDshowAudioDevices(text) {
  const devices = [];
  const seen = new Set();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (line.includes("Alternative name")) continue;
    const match = line.match(/"([^"]+)"\s*\(audio\)\s*$/);
    if (match && !seen.has(match[1])) {
      seen.add(match[1]);
      devices.push(match[1]);
    }
  }
  return devices;
}

function runToEnd(command, args, { timeoutMs = 8_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolve({ ok: false, code: null, error, stdout: "", stderr: "" });
      return;
    }
    const stdout = [];
    const stderr = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ ok: false, code: null, stdout: Buffer.concat(stdout).toString("utf8"), stderr: "timeout" });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => finish({ ok: false, code: null, error, stdout: "", stderr: "" }));
    child.on("close", (code) => finish({
      ok: code === 0,
      code,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    }));
  });
}

export function ffmpegPath(env = process.env) {
  return env.FFMPEG_PATH || "ffmpeg";
}

export function ffplayPath(env = process.env) {
  return env.FFPLAY_PATH || "ffplay";
}

/**
 * Enumerate microphone devices. Only Windows dshow exposes a portable list
 * through ffmpeg; other platforms use their default and optional overrides.
 *
 * @returns {Promise<{ platform: string, devices: string[], note: string }>}
 */
export async function listAudioInputs({ platform = process.platform, ffmpeg = ffmpegPath() } = {}) {
  if (platform !== "win32") {
    const note = platform === "linux"
      ? "Linux 默认使用 ffmpeg 的 pulse 输入（default）；可用 --input-device/--input-format 指定。"
      : platform === "darwin"
        ? "macOS 默认使用 ffmpeg 的 avfoundation 输入（:0）；可用 --input-device/--input-format 指定。"
        : "当前平台不提供设备枚举；可用 --input-device/--input-format 传入 ffmpeg 参数。";
    return { platform, devices: [], note };
  }
  const result = await runToEnd(ffmpeg, [
    "-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy",
  ]);
  if (result.error) {
    const reason = result.error?.code === "ENOENT"
      ? "未找到 ffmpeg，请安装并加入 PATH，或设置 FFMPEG_PATH。"
      : result.error.message;
    throw new Error(`无法运行 ffmpeg 枚举录音设备: ${reason}`);
  }
  // ffmpeg intentionally exits with an error after listing dshow devices.
  const devices = parseDshowAudioDevices(result.stderr);
  return {
    platform,
    devices,
    note: devices.length ? "来自 ffmpeg dshow 的 audio 输入设备。" : "未发现 dshow 录音设备。",
  };
}

function defaultInputConfig(platform) {
  if (platform === "win32") return { format: "dshow", device: null, autoDetect: true };
  if (platform === "linux") return { format: "pulse", device: "default", autoDetect: false };
  if (platform === "darwin") return { format: "avfoundation", device: ":0", autoDetect: false };
  throw new Error("当前平台没有默认音频输入；请用 --input-format 与 --input-device 指定 ffmpeg 输入。");
}

export function buildCaptureArgs({ platform = process.platform, format, device, processing = null }) {
  const config = defaultInputConfig(platform);
  const inputFormat = format || config.format;
  let inputDevice = device || config.device;
  if (inputFormat === "avfoundation" && inputDevice && !inputDevice.includes(":")) {
    inputDevice = `:${inputDevice}`;
  }
  if (!inputDevice) throw new Error("ffmpeg 录音需要非空的设备名");
  const inputArgs = inputFormat === "dshow"
    ? ["-f", "dshow", "-audio_buffer_size", String(DSHOW_AUDIO_BUFFER_MS), "-i", `audio=${inputDevice}`]
    : ["-f", inputFormat, "-i", inputDevice];
  const filter = processing ? buildCaptureFilter(processing) : "";
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    ...inputArgs,
    "-vn",
    ...(filter ? ["-af", filter] : []),
    "-ac", "1", "-ar", String(AUDIO_SAMPLE_RATE), "-acodec", "pcm_s16le",
    "-flush_packets", "1",
    "-f", "s16le", "pipe:1",
  ];
}

/** Resolve a microphone source. Custom onFrame/onError callbacks receive framed PCM/errors. */
export async function createMicrophoneSource({
  platform = process.platform,
  ffmpeg = ffmpegPath(),
  inputFormat,
  inputDevice,
  processing = null,
  frameBytes = AUDIO_FRAME_BYTES,
  onFrame = () => {},
  onError = () => {},
} = {}) {
  const config = defaultInputConfig(platform);
  const format = inputFormat || config.format;
  let device = inputDevice || config.device;
  if (!device && config.autoDetect && format === "dshow") {
    const listed = await listAudioInputs({ platform, ffmpeg });
    device = listed.devices[0];
    if (!device) {
      throw new Error("未发现录音设备（ffmpeg dshow audio 列表为空）；可用 --list-audio 检查，或用 --input-device 指定。");
    }
  }
  if (!device) throw new Error("未指定录音设备；请用 --input-device 指定。");
  const capture = new AudioCapture({ ffmpeg, platform, format, device, processing, frameBytes, onFrame, onError });
  capture.inputDevice = device;
  capture.inputFormat = format;
  return capture;
}

/**
 * Microphone capture: ffmpeg -> 48 kHz mono s16le -> 20 ms PCM frames.
 * Emits PCM through the onFrame callback. Errors after start() go to onError().
 */
export class AudioCapture {
  constructor({
    ffmpeg = ffmpegPath(),
    platform = process.platform,
    format,
    device,
    processing = null,
    frameBytes = AUDIO_FRAME_BYTES,
    onFrame = () => {},
    onError = () => {},
  }) {
    const config = defaultInputConfig(platform);
    this.processing = processing ? normalizeCaptureProcessing(processing) : null;
    this.processingLatencyMs = this.processing ? captureFilterLatencyMs(this.processing) : 0;
    this.ffmpeg = ffmpeg;
    this.platform = platform;
    this.format = format || config.format;
    this.device = device || config.device;
    if (!this.device) throw new Error("AudioCapture 需要一个录音设备");
    this.frameBytes = frameBytes;
    this.framer = new PcmFramer(frameBytes);
    this.onFrame = onFrame;
    this.onError = onError;
    this.started = false;
    this.stopping = false;
    this.failed = false;
    this.proc = null;
    this.stderrTail = "";
    this.description = `${this.format}:${this.device}`;
  }

  async start() {
    if (this.started) return;
    this.stopping = false;
    this.failed = false;
    const proc = spawn(this.ffmpeg, buildCaptureArgs({
      platform: this.platform,
      format: this.format,
      device: this.device,
      processing: this.processing,
    }), {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc = proc;
    await new Promise((resolve, reject) => {
      proc.once("spawn", resolve);
      proc.once("error", (error) => {
        const reason = error?.code === "ENOENT"
          ? "未找到 ffmpeg，请安装并加入 PATH，或设置 FFMPEG_PATH。"
          : error.message;
        reject(new Error(`启动 ffmpeg 麦克风采集失败: ${reason}`));
      });
    });
    this.started = true;

    proc.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-2000);
    });
    proc.stdout.on("data", (chunk) => {
      if (this.stopping) return;
      try {
        for (const frame of this.framer.push(chunk)) this.onFrame(frame);
      } catch (error) {
        this.#fail(new Error(`处理麦克风音频帧失败: ${error?.message ?? error}`));
      }
    });
    proc.on("error", (error) => {
      if (!this.stopping) this.#fail(new Error(`ffmpeg 麦克风采集错误: ${error?.message ?? error}`));
    });
    proc.on("exit", (code, signal) => {
      this.proc = null;
      if (!this.stopping) {
        const detail = this.stderrTail.trim();
        this.#fail(new Error(`ffmpeg 麦克风采集进程退出（code=${code}, signal=${signal}）${detail ? `: ${detail}` : ""}`));
      }
    });
  }

  #fail(error) {
    if (this.failed || this.stopping) return;
    this.failed = true;
    try { this.onError(error); } catch { /* consumer callback error */ }
    this.stop().catch(() => {});
  }

  async stop() {
    this.stopping = true;
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    if (proc.exitCode === null) {
      try { proc.kill(); } catch { /* already gone */ }
    }
    await new Promise((resolve) => {
      if (proc.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        if (proc.exitCode === null) {
          try { proc.kill("SIGKILL"); } catch { /* already gone */ }
        }
        resolve();
      }, 1_000);
      timer.unref?.();
      proc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.framer.reset();
  }
}

/**
 * Speaker playback: a jitter-buffered PCM FIFO feeding one persistent ffplay
 * process. 20 ms ticks continuously write PCM (silence on underrun), matching
 * real time and letting the OS audio device absorb small scheduling jitter.
 */
export class PcmPlayback {
  constructor({
    ffplay = ffplayPath(),
    volume = DEFAULT_VOLUME,
    frameBytes = AUDIO_FRAME_BYTES,
    maxBufferedMs = 500,
    onError = () => {},
  } = {}) {
    this.ffplay = ffplay;
    this.volume = normalizeVolume(volume);
    this.frameBytes = frameBytes;
    this.maxBufferedBytes = Math.max(frameBytes, Math.round(frameBytes * 50 * maxBufferedMs / 1000));
    this.onError = onError;
    this.proc = null;
    this.timer = null;
    this.started = false;
    this.stopping = false;
    this.failed = false;
    this.paused = false;
    this.queue = [];
    this.queuedBytes = 0;
    this.droppedChunks = 0;
    this.droppedBytes = 0;
    this.nextTickAt = 0;
  }

  get args() {
    return [
      "-hide_banner", "-loglevel", "quiet", "-nodisp", "-autoexit",
      "-volume", String(this.volume),
      "-f", "s16le", "-ar", String(AUDIO_SAMPLE_RATE), "-ch_layout", "mono", "-i", "pipe:0",
    ];
  }

  async start() {
    if (this.started) return;
    this.stopping = false;
    this.failed = false;
    const proc = spawn(this.ffplay, this.args, {
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    this.proc = proc;
    try {
      await new Promise((resolve, reject) => {
        proc.once("spawn", resolve);
        proc.once("error", (error) => {
          const reason = error?.code === "ENOENT"
            ? "未找到 ffplay，请安装 FFmpeg 并加入 PATH，或设置 FFPLAY_PATH。"
            : error.message;
          reject(new Error(`启动 ffplay 扬声器失败: ${reason}`));
        });
      });
    } catch (error) {
      this.proc = null;
      throw error;
    }
    this.started = true;
    proc.stdin.on("error", () => { /* handled via exit */ });
    proc.on("error", (error) => {
      if (!this.stopping) this.#fail(new Error(`ffplay 播放错误: ${error?.message ?? error}`));
    });
    proc.on("exit", (code, signal) => {
      this.proc = null;
      if (!this.stopping) this.#fail(new Error(`ffplay 播放进程退出（code=${code}, signal=${signal}）`));
    });
    proc.stdin.on("drain", () => {
      this.paused = false;
      this.nextTickAt = performance.now();
    });
    this.nextTickAt = performance.now();
    this.timer = setInterval(() => this.#pump(), AUDIO_FRAME_MS);
  }

  enqueue(pcm) {
    if (this.failed || this.stopping || !pcm || pcm.length === 0) return;
    if (pcm.length > this.maxBufferedBytes) {
      this.droppedChunks += 1;
      this.droppedBytes += pcm.length;
      return;
    }
    while (this.queue.length > 0 && this.queuedBytes + pcm.length > this.maxBufferedBytes) {
      const head = this.queue.shift();
      const remaining = head.data.length - head.offset;
      this.queuedBytes -= remaining;
      this.droppedChunks += 1;
      this.droppedBytes += remaining;
    }
    this.queue.push({ data: Buffer.from(pcm), offset: 0 });
    this.queuedBytes += pcm.length;
  }

  clear() {
    let remaining = 0;
    for (const entry of this.queue) remaining += entry.data.length - entry.offset;
    if (remaining > 0) {
      this.droppedChunks += 1;
      this.droppedBytes += remaining;
    }
    this.queue = [];
    this.queuedBytes = 0;
  }

  #takeFrame() {
    const out = Buffer.alloc(this.frameBytes);
    let filled = 0;
    while (filled < this.frameBytes && this.queue.length > 0) {
      const head = this.queue[0];
      const available = head.data.length - head.offset;
      const take = Math.min(available, this.frameBytes - filled);
      head.data.copy(out, filled, head.offset, head.offset + take);
      head.offset += take;
      filled += take;
      this.queuedBytes -= take;
      if (head.offset >= head.data.length) this.queue.shift();
    }
    return out;
  }

  #pump() {
    if (this.stopping || this.failed || this.paused || !this.proc || !this.proc.stdin.writable) return;
    const now = performance.now();
    if (now + 1 < this.nextTickAt) return;
    let wrote = 0;
    while (wrote < 4 && this.nextTickAt <= now + 1 && !this.paused) {
      const frame = this.#takeFrame();
      const ok = this.proc.stdin.write(frame);
      this.nextTickAt += AUDIO_FRAME_MS;
      wrote += 1;
      if (!ok) {
        this.paused = true;
        break;
      }
    }
    if (now - this.nextTickAt > 100) this.nextTickAt = now + AUDIO_FRAME_MS;
    if (this.proc.stdin.writableLength > this.maxBufferedBytes * 4) this.clear();
  }

  #fail(error) {
    if (this.failed || this.stopping) return;
    this.failed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try { this.onError(error); } catch { /* consumer callback error */ }
  }

  async stop() {
    if (this.stopping && !this.proc) return;
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.clear();
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    try { proc.stdin.end(); } catch { /* already closed */ }
    const exited = new Promise((resolve) => {
      if (proc.exitCode !== null) {
        resolve();
        return;
      }
      proc.once("exit", resolve);
      const timer = setTimeout(() => {
        if (proc.exitCode === null) {
          try { proc.kill("SIGKILL"); } catch { /* already gone */ }
        }
        resolve();
      }, 1_000);
      timer.unref?.();
    });
    await exited;
  }
}
