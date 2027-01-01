import { Codec, updateClient } from "@honeybbq/teamspeak";
import {
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_MS,
  AUDIO_FRAME_SAMPLES,
  DEFAULT_BITRATE_KBPS,
  DEFAULT_VAD_THRESHOLD,
  DEFAULT_VOLUME,
  PcmPlayback,
  createMicrophoneSource,
  ffmpegPath,
  ffplayPath,
  isVoiced,
  normalizeBitrate,
  normalizeVadThreshold,
  normalizeVolume,
} from "./audio.mjs";
import { safeDisplay } from "./ts3-client.mjs";
import { VoiceMixer, createIntervalClock } from "./jitter.mjs";
import { Meter } from "./meter.mjs";
import { Mixdown } from "./mixdown.mjs";
import { Application, Ctl, MAX_PACKET_BYTES, OpusDecoder, OpusEncoder, Signal } from "./opus/opus.mjs";

/** A TS3 voice datagram is at most 500 bytes; the SDK leaves 484 bytes for Opus. */
export const MAX_TS3_VOICE_FRAME_BYTES = 484;
export const MAX_OPUS_PACKET_BYTES = MAX_PACKET_BYTES;
/**
 * The loss that the encoder prepares for. Speech then carries a copy of the
 * frame before in each packet, within the same bitrate; the official client
 * sends it as well. Music has no such copy.
 */
const EXPECTED_LOSS_PERCENT = 10;
const MAX_DECODERS = 64;
const DECODER_IDLE_MS = 600_000; // a music bot is still known as one after a pause
/** Keep sending this long after the level drops below the VAD threshold. */
export const DEFAULT_VAD_HANGOVER_MS = 400;
/** Frames from just before speech started that are sent first (soft onsets). */
const VAD_PREROLL_FRAMES = 2;

/** One 20 ms frame as mono or as stereo, whichever the encoder takes. */
export function withChannels(pcm, channels) {
  if (pcm.length === AUDIO_FRAME_BYTES * channels) return pcm;
  const out = Buffer.alloc(AUDIO_FRAME_BYTES * channels);
  for (let i = 0; i < AUDIO_FRAME_SAMPLES; i += 1) {
    if (channels === 2) {
      const v = pcm.readInt16LE(i * 2);
      out.writeInt16LE(v, i * 4);
      out.writeInt16LE(v, i * 4 + 2);
    } else {
      out.writeInt16LE((pcm.readInt16LE(i * 4) + pcm.readInt16LE(i * 4 + 2)) >> 1, i * 2);
    }
  }
  return out;
}

const CLIP_FRAME_BYTES = AUDIO_FRAME_BYTES * 2; // clips are in stereo

/** Nothing said for so long: we only listen, and a deeper buffer does no harm. */
const LISTENING_AFTER_MS = 30_000;

/**
 * Opus 48 kHz codec for TeamSpeak voice: Opus Voice is mono, Opus Music is
 * stereo. Each decoder instance is stateful; create one per remote speaker
 * stream and close it when done.
 */
export class OpusVoiceCodec {
  /** `bitsPerSecond` goes before `bitrateKbps`. */
  constructor({ bitrateKbps = DEFAULT_BITRATE_KBPS, bitsPerSecond = null, music = false } = {}) {
    this.music = Boolean(music);
    this.channels = this.music ? 2 : 1;
    this.bitsPerSecond = bitsPerSecond ?? normalizeBitrate(bitrateKbps) * 1000;
    this.closed = false;
    this.encoder = new OpusEncoder(this.channels, this.music ? Application.AUDIO : Application.VOIP);
    this.encoder.set(Ctl.BITRATE, this.bitsPerSecond);
    // Voice signal hint (in music channels Opus tells speech and music apart
    // by itself), full complexity (well under 1 ms per 20 ms frame), and
    // constrained VBR so peaks stay under the 484-byte limit (64 kbps peak
    // frame 253 -> 203 bytes in testing, 96 kbps music 410).
    this.encoder.set(Ctl.SIGNAL, this.music ? Signal.AUTO : Signal.VOICE);
    this.encoder.set(Ctl.COMPLEXITY, 10);
    this.encoder.set(Ctl.VBR_CONSTRAINT, 1);
    // 2: only where the frame is speech anyway; 1 would code music as speech.
    this.encoder.set(Ctl.INBAND_FEC, this.music ? 2 : 1);
    this.encoder.set(Ctl.PACKET_LOSS, EXPECTED_LOSS_PERCENT);
  }

  setBitsPerSecond(value) {
    this.bitsPerSecond = value;
    this.encoder.set(Ctl.BITRATE, value);
  }

  /** Sounds from the sound board are no speech: coded as such they would lose their highs. */
  setSignal(music) {
    this.encoder.set(Ctl.SIGNAL, music ? Signal.MUSIC : this.music ? Signal.AUTO : Signal.VOICE);
  }

  /** Encode exactly one 20 ms PCM frame, mono or stereo, into a TS3-safe Opus packet. */
  encode(pcm) {
    if (this.closed) throw new Error("OpusVoiceCodec 已关闭");
    if (!pcm || (pcm.length !== AUDIO_FRAME_BYTES && pcm.length !== AUDIO_FRAME_BYTES * 2)) {
      throw new RangeError(`Opus 编码需要 ${AUDIO_FRAME_SAMPLES} 个采样的 16-bit PCM（${AUDIO_FRAME_BYTES} 字节，立体声 ${AUDIO_FRAME_BYTES * 2} 字节）`);
    }
    return this.encoder.encode(withChannels(pcm, this.channels), MAX_TS3_VOICE_FRAME_BYTES);
  }

  /** Create an independent decoder for one remote speaker stream. */
  createDecoder(channels = 1) {
    if (this.closed) throw new Error("OpusVoiceCodec 已关闭");
    return new OpusDecoder(channels, { complexity: 10 }); // with the speech model for gaps
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.encoder.delete();
  }
}

export function formatFullVoiceStats(stats) {
  const mode = stats.mode === "full-duplex" ? "全双工" : stats.mode === "mic-only" ? "仅麦克风" : stats.mode === "playback-only" ? "仅播放" : "无音频";
  const tx = `麦克风帧 ${stats.micFrames}，发送 ${stats.txFrames} 帧/${stats.txBytes} 字节（${stats.codec ?? "Opus"} ${stats.bitrateKbps ?? "?"} kbps，实际 ${stats.txKbps ?? 0} kbps），VAD跳过 ${stats.vadSkipped}，结束标记 ${stats.txEndOfSpeech}，发送错误 ${stats.txErrors}`;
  const rx = `接收 ${stats.rxFrames} 帧，解码 ${stats.rxDecoded}（PCM ${stats.rxPcmBytes} 字节），语音结束 ${stats.rxSpeechEnds}，跳过编解码 ${stats.rxUnsupportedCodec}，解码错误 ${stats.rxErrors}`;
  const net = `丢失 ${stats.rxLost ?? 0}（恢复 ${stats.rxRecovered ?? 0}，补偿 ${stats.rxConcealed ?? 0}），迟到 ${stats.rxLate ?? 0}，重复 ${stats.rxDuplicate ?? 0}，乱序 ${stats.rxReordered ?? 0}，溢出丢弃 ${stats.rxOverflowDropped ?? 0}，抖动 ${stats.jitterMs ?? 0} ms，缓冲 ${stats.bufferMs ?? 0} ms`;
  return `语音模式=${mode}；${tx}；${rx}；${net}；播放丢弃 ${stats.playbackDroppedChunks} 块/${stats.playbackDroppedBytes} 字节`;
}

/**
 * Full-duplex TeamSpeak voice session: ffmpeg microphone -> Opus -> TS3 and
 * TS3 Opus -> per-speaker decoders -> jitter-buffered ffplay. Owns all audio
 * resources and unsubscribes on stop().
 */
export class VoiceSession {
  constructor(client, {
    mic = true,
    playback = true,
    platform = process.platform,
    ffmpeg = ffmpegPath(),
    ffplay = ffplayPath(),
    inputFormat,
    inputDevice,
    vadThreshold = DEFAULT_VAD_THRESHOLD,
    vadHangoverMs = DEFAULT_VAD_HANGOVER_MS,
    transmitMode = "voice",
    playbackChannels = 1,
    bitrateKbps = DEFAULT_BITRATE_KBPS,
    sending = null, // { music, bitsPerSecond }: from the channel, see setSending()
    volume = DEFAULT_VOLUME,
    processing = null,
    jitter = {},
    playoutClock = null,
    onLog = () => {},
    onError = () => {},
    onActivity = null,
    createCodec = null,
    createCapture = null,
    createPlayback = null,
  } = {}) {
    if (!client) throw new Error("VoiceSession 需要一个已连接的 TS3 Client");
    this.micEnabled = Boolean(mic);
    this.playbackEnabled = Boolean(playback);
    if (!this.micEnabled && !this.playbackEnabled) {
      throw new Error("语音会话至少需要启用麦克风或扬声器之一");
    }
    this.client = client;
    this.platform = platform;
    this.ffmpeg = ffmpeg;
    this.ffplay = ffplay;
    this.inputFormat = inputFormat;
    this.inputDevice = inputDevice;
    this.vadThreshold = normalizeVadThreshold(vadThreshold);
    this.vadHangoverFrames = Math.max(0, Math.round(Number(vadHangoverMs) / AUDIO_FRAME_MS) || 0);
    this.vadHangover = 0;
    this.vadPreroll = [];
    this.transmitMode = transmitMode; // "voice" | "always" | "ptt"
    this.pushToTalk = false;
    this.whisper = null; // { clients, channels } while whispering
    this.playbackChannels = playbackChannels === 2 ? 2 : 1;
    this.sending = { music: Boolean(sending?.music), bitsPerSecond: sending?.bitsPerSecond ?? normalizeBitrate(bitrateKbps) * 1000 };
    this.volume = normalizeVolume(volume);
    this.processing = processing;
    this.jitterOptions = jitter && typeof jitter === "object" ? jitter : {};
    this.playoutClock = playoutClock ?? createIntervalClock();
    this.mixer = null;
    this.clockRunning = false;
    this.txWindow = [];
    this.clip = null; // a sound for everybody: { pcm, frames, sent, heard, onEnd }
    this.clipClock = null; // sends it while there is no microphone
    this.sendMix = new Mixdown(); // of the two
    this.duck = false; // songs step back while somebody talks
    this.sounding = false; // the last tick had something to play
    this.saidAt = performance.now(); // the last time that anything of ours went out
    this.places = new Map(); // where the app was at each break: see #breaks()
    this.encoding = new Meter();
    this.decoding = new Meter();
    this.onLog = onLog;
    this.onError = onError;
    this.onActivity = typeof onActivity === "function" ? onActivity : null;
    this.createCodec = createCodec;
    this.createCapture = createCapture;
    this.createPlayback = createPlayback;

    this.encoder = null;
    this.capture = null;
    this.playback = null;
    this.unsubscribeVoice = null;
    this.unsubscribeConnected = null;
    this.started = false;
    this.stopping = false;
    this.inSpeech = false;
    this.inputMuted = false;
    this.outputMuted = false;
    this.reconnectTask = null;
    this.lastLogAt = new Map();
    this.stats = {
      micFrames: 0,
      txFrames: 0,
      txBytes: 0,
      vadSkipped: 0,
      txEndOfSpeech: 0,
      txErrors: 0,
      rxFrames: 0,
      rxDecoded: 0,
      rxPcmBytes: 0,
      rxSpeechEnds: 0,
      rxSelfSkipped: 0,
      rxUnsupportedCodec: 0,
      rxTooLarge: 0,
      rxNoOutput: 0,
      rxErrors: 0,
      backendErrors: 0,
      playoutTicks: 0,
      mixedFrames: 0,
    };
  }

  get mode() {
    if (this.micEnabled && this.playbackEnabled) return "full-duplex";
    return this.micEnabled ? "mic-only" : "playback-only";
  }

  #logThrottled(key, intervalMs, message) {
    const now = performance.now();
    const last = this.lastLogAt.get(key) ?? -Infinity;
    if (now - last < intervalMs) return;
    this.lastLogAt.set(key, now);
    try { this.onLog(message); } catch { /* consumer callback error */ }
  }

  #emitError(error) {
    try { this.onError(error); } catch { /* consumer callback error */ }
  }

  #presence() {
    return {
      hasInputHardware: this.capture !== null && !this.stopping,
      hasOutputHardware: this.playback !== null && !this.stopping,
      isInputMuted: this.inputMuted && !this.clip, // a sound is sent all the same
      isOutputMuted: this.outputMuted,
    };
  }

  async #syncPresence() {
    if (this.client.status !== "connected") return;
    await updateClient(this.client, this.#presence());
  }

  async start() {
    if (this.started) return this;
    if (this.stopping) throw new Error("VoiceSession 已停止，不能再次启动");
    let openingMic = false;
    try {
      this.encoder = this.#newCodec();

      if (this.playbackEnabled) {
        const playbackOptions = {
          ffplay: this.ffplay,
          volume: this.volume,
          onError: (error) => this.#handleBackendError("playback", new Error(`扬声器播放失败: ${safeDisplay(error?.message ?? error, 400)}`)),
        };
        this.playback = this.createPlayback
          ? this.createPlayback(playbackOptions)
          : new PcmPlayback(playbackOptions);
        await this.playback.start();
        this.mixer = new VoiceMixer({
          createDecoder: () => this.#timedDecoder(),
          options: { ...this.jitterOptions, channels: this.playbackChannels },
          maxStreams: MAX_DECODERS,
          idleMs: DECODER_IDLE_MS,
        });
        this.mixer.setGains(this.clientVolumes ?? new Map());
        this.mixer.duck = this.duck;
      }

      if (this.micEnabled) {
        openingMic = true;
        const captureOptions = {
          platform: this.platform,
          ffmpeg: this.ffmpeg,
          inputFormat: this.inputFormat,
          inputDevice: this.inputDevice,
          processing: this.processing,
          onFrame: (pcm) => this.#onPcmFrame(pcm),
          onError: (error) => this.#handleBackendError("mic", new Error(`麦克风采集失败: ${safeDisplay(error?.message ?? error, 400)}`)),
        };
        this.capture = this.createCapture
          ? await this.createCapture(captureOptions)
          : await createMicrophoneSource(captureOptions);
        await this.capture.start();
      }
      openingMic = false;

      this.unsubscribeVoice = this.client.on("voiceData", (voice) => this.#onVoiceData(voice));
      this.unsubscribeConnected = this.client.on("connected", (event) => {
        if (!event?.reconnected || this.stopping) return;
        this.reconnectTask = this.#handleReconnect().catch((error) => {
          if (!this.stopping) this.#emitError(new Error(`重连后恢复语音状态失败: ${safeDisplay(error?.message ?? error, 400)}`));
        });
      });

      await this.#syncPresence();
      if (this.mixer) {
        this.playoutClock.start(() => this.#playoutTick());
        this.clockRunning = true;
      }
      this.started = true;
      return this;
    } catch (error) {
      this.unsubscribeVoice?.();
      this.unsubscribeConnected?.();
      this.unsubscribeVoice = null;
      this.unsubscribeConnected = null;
      this.#stopClock();
      await this.#closeAudio();
      if (openingMic) error.noMicrophone = true; // listening alone may still work
      throw error;
    }
  }

  #newCodec() {
    const options = { ...this.sending, bitrateKbps: this.sending.bitsPerSecond / 1000 };
    return this.createCodec ? this.createCodec(options) : new OpusVoiceCodec(options);
  }

  /** Codec and bitrate of what we send, as after changing the channel. Takes effect with the next frame. */
  setSending({ music, bitsPerSecond }) {
    const next = { music: Boolean(music), bitsPerSecond };
    const before = this.sending;
    if (before.music === next.music && before.bitsPerSecond === next.bitsPerSecond) return false;
    if (!this.encoder) {
      this.sending = next;
    } else if (before.music === next.music && this.encoder.setBitsPerSecond) {
      this.encoder.setBitsPerSecond(next.bitsPerSecond);
      this.sending = next;
    } else {
      // The other codec has its own encoder; what was being said ends in the old one.
      this.#sendEndOfSpeech("codec");
      this.sending = next;
      const old = this.encoder;
      this.encoder = this.#newCodec();
      if (this.clip) this.encoder.setSignal?.(true);
      try { old.close(); } catch { /* already released */ }
    }
    return true;
  }

  #timedDecoder() {
    const decoder = this.encoder.createDecoder(this.playbackChannels);
    const decode = decoder.decode.bind(decoder);
    decoder.decode = (packet) => this.decoding.time(() => decode(packet));
    return decoder;
  }

  #stopClock() {
    if (!this.clockRunning) return;
    try { this.playoutClock.stop(); } catch { /* already stopped */ }
    this.clockRunning = false;
  }

  /** One 20 ms playout slot: mix every speaker's next frame into the speaker. */
  #playoutTick() {
    if (this.stopping || !this.mixer) return;
    this.stats.playoutTicks += 1;
    if (this.outputMuted || !this.playback) return;
    this.mixer.mood.listening = performance.now() - this.saidAt > LISTENING_AFTER_MS;
    const own = this.#clipFrame("heard"); // we hear our own sounds too
    let result;
    try {
      result = this.mixer.tick(own && withChannels(own, this.playbackChannels));
    } catch (error) {
      this.stats.rxErrors += 1;
      this.#logThrottled("mix-error", 2_000, `混音失败: ${safeDisplay(error?.message ?? error, 300)}`);
      return;
    }
    this.playoutClock.setRate?.(this.playback.rate ?? 1);
    const { pcm } = result;
    if (!pcm) {
      if (this.sounding) this.playback.pause?.(); // nothing is missing, it is just over
      this.sounding = false;
      return;
    }
    this.sounding = true;
    try {
      this.playback.enqueue(pcm);
      this.stats.mixedFrames += 1;
    } catch (error) {
      this.stats.rxErrors += 1;
      this.#logThrottled("play-error", 2_000, `写入播放失败: ${safeDisplay(error?.message ?? error, 300)}`);
      return;
    }
    const at = Date.now();
    for (const speaker of result.speakers) {
      try {
        const whisper = result.whispers?.includes(speaker) ?? false;
        this.onActivity?.({ direction: "rx", clientID: speaker, at, ...(whisper ? { whisper } : {}) });
      } catch { /* consumer callback error */ }
    }
  }

  async #handleReconnect() {
    if (this.stopping) return;
    this.#clearDecoders();
    this.playback?.clear();
    this.inSpeech = false;
    await this.#syncPresence();
    this.onLog("重连后已恢复麦克风/扬声器状态");
  }

  #handleBackendError(kind, error) {
    if (this.stopping) return;
    this.stats.backendErrors += 1;
    if (kind === "mic") this.capture = null;
    if (kind === "playback") {
      this.playback = null;
      this.#clearDecoders();
      this.#stopClock();
    }
    if (kind === "mic") this.inSpeech = false;
    if (kind === "mic" && this.clip) this.#startClipClock();
    this.#emitError(error);
    if (this.client.status === "connected") {
      this.#syncPresence().catch(() => {});
    }
  }

  #sendEndOfSpeech(reason) {
    if (!this.inSpeech) return;
    this.inSpeech = false;
    if (this.client.status !== "connected") return;
    try {
      this.#transmit(Buffer.alloc(0));
      this.stats.txEndOfSpeech += 1;
      if (reason === "stop") this.#logThrottled("stop-eos", 1_000, "已发送语音结束标记");
    } catch (error) {
      this.stats.txErrors += 1;
      this.#logThrottled("tx-eos-error", 2_000, `发送语音结束标记失败: ${safeDisplay(error?.message ?? error, 300)}`);
    }
  }

  /** To the channel, or to the whisper targets while whispering. */
  #transmit(packet) {
    const codec = this.sending.music ? Codec.OpusMusic : Codec.OpusVoice;
    if (this.whisper) this.client.sendWhisper(packet, this.whisper, codec);
    else this.client.sendVoice(packet, codec);
  }

  /** One frame from the microphone, and of a sound that runs, to the channel. */
  #onPcmFrame(pcm) {
    if (this.stopping) return;
    this.stats.micFrames += 1;
    const ours = this.#spoken(pcm);
    if (!this.#sendClip(ours.at(-1) ?? null)) for (const frame of ours) this.#sendFrame(frame);
  }

  /** The frames of ours that go out now: none while we are silent or muted. */
  #spoken(pcm) {
    let voiced;
    try {
      // Holding the whisper or talk button sends everything; push-to-talk
      // without the button sends nothing, whatever the level.
      if (this.whisper || this.pushToTalk || this.transmitMode === "always") voiced = true;
      else voiced = this.transmitMode === "ptt" ? false : isVoiced(pcm, this.vadThreshold);
    } catch (error) {
      this.stats.txErrors += 1;
      this.#logThrottled("vad-error", 2_000, `麦克风 VAD 失败: ${safeDisplay(error?.message ?? error, 300)}`);
      return [];
    }
    if (this.inputMuted || this.client.status !== "connected") {
      this.vadPreroll = [];
      this.vadHangover = 0;
      if (!voiced) {
        this.stats.vadSkipped += 1;
        if (!this.clip) this.#sendEndOfSpeech("vad");
      }
      return [];
    }
    if (voiced) {
      this.vadHangover = this.transmitMode === "ptt" || this.whisper ? 0 : this.vadHangoverFrames;
    } else if (this.inSpeech && this.vadHangover > 0) {
      // Word endings and short gaps are quieter than the threshold: cutting on
      // the first quiet frame would chop them off.
      this.vadHangover -= 1;
    } else {
      this.stats.vadSkipped += 1;
      if (!this.clip) this.#sendEndOfSpeech("vad");
      if (this.vadHangoverFrames > 0 && this.transmitMode !== "ptt") {
        this.vadPreroll.push(Buffer.from(pcm));
        if (this.vadPreroll.length > VAD_PREROLL_FRAMES) this.vadPreroll.shift();
      }
      return [];
    }
    const preroll = this.vadPreroll;
    this.vadPreroll = [];
    return [...preroll, pcm];
  }

  /* ---------------- sounds for everybody ---------------- */

  /**
   * Play a sound (16-bit stereo at 48 kHz) to the channel, mixed with our voice.
   * It also goes out while we are muted or silent; the microphone stays off then.
   * One at a time: another one takes its place.
   */
  async playClip(pcm, { onEnd = () => {} } = {}) {
    if (!this.started || this.stopping || this.client.status !== "connected") throw new Error("语音没开");
    this.stopClip();
    const clip = { pcm, frames: Math.ceil(pcm.length / CLIP_FRAME_BYTES), sent: 0, heard: 0, onEnd, ready: false };
    this.clip = clip;
    // The others' clients must know first that we are not muted, or they drop it.
    if (this.inputMuted) await this.#syncPresence().catch(() => {});
    if (this.clip !== clip) return;
    clip.ready = true;
    this.encoder?.setSignal?.(true);
    if (!this.capture) this.#startClipClock();
  }

  stopClip() {
    const { clip } = this;
    if (!clip) return;
    this.clip = null;
    this.clipClock?.stop();
    this.clipClock = null;
    this.encoder?.setSignal?.(false);
    if (this.inputMuted || !this.capture) this.#sendEndOfSpeech("clip"); // else the voice detection ends it
    if (this.inputMuted && !this.stopping) this.#syncPresence().catch(() => {});
    try { clip.onEnd(); } catch { /* consumer callback error */ }
  }

  #startClipClock() {
    if (this.clipClock) return;
    this.clipClock = createIntervalClock();
    this.clipClock.start(() => { if (!this.stopping) this.#sendClip(null); });
  }

  /** The next frame of the sound for the channel ("sent") or for ourselves ("heard"), or null. */
  #clipFrame(way) {
    const { clip } = this;
    if (!clip?.ready || clip[way] >= clip.frames) return null;
    const at = clip[way] * CLIP_FRAME_BYTES;
    clip[way] += 1;
    const frame = clip.pcm.subarray(at, at + CLIP_FRAME_BYTES);
    return frame.length === CLIP_FRAME_BYTES ? frame : Buffer.concat([frame, Buffer.alloc(CLIP_FRAME_BYTES - frame.length)]);
  }

  /** Sends one frame of the sound together with ours. False when there is none. */
  #sendClip(ours) {
    if (!this.clip?.ready) return false;
    const frame = this.client.status === "connected" ? this.#clipFrame("sent") : null;
    if (!frame) {
      this.stopClip();
      return false;
    }
    const channels = this.sending.music ? 2 : 1;
    const sound = withChannels(frame, channels);
    this.#sendFrame(ours ? this.sendMix.mix([{ pcm: withChannels(ours, channels) }, { pcm: sound }], channels) : sound);
    return true;
  }

  #sendFrame(pcm) {
    let packet;
    try {
      packet = this.encoding.time(() => this.encoder.encode(pcm));
    } catch (error) {
      this.stats.txErrors += 1;
      this.#logThrottled("tx-encode-error", 2_000, `Opus 编码/发送准备失败: ${safeDisplay(error?.message ?? error, 300)}`);
      return;
    }
    try {
      this.#transmit(packet);
      this.inSpeech = true;
      this.stats.txFrames += 1;
      this.stats.txBytes += packet.length;
      this.#noteTx(packet.length);
      try {
        if (!this.whisper) this.onActivity?.({ direction: "tx", clientID: this.client.clientID, at: Date.now() });
      } catch { /* consumer callback error */ }
      if (this.stats.txFrames === 1 || this.stats.txFrames % 100 === 0) {
        this.onLog(`已发送 ${this.stats.txFrames} 个语音帧（累计 ${this.stats.txBytes} 字节，最近编码 ${packet.length} 字节）`);
      }
    } catch (error) {
      this.stats.txErrors += 1;
      this.#logThrottled("tx-send-error", 2_000, `发送语音帧失败: ${safeDisplay(error?.message ?? error, 300)}`);
    }
  }

  #noteTx(bytes) {
    this.saidAt = performance.now();
    const now = performance.now();
    this.txWindow.push([now, bytes]);
    while (this.txWindow.length > 0 && now - this.txWindow[0][0] > 2_000) this.txWindow.shift();
  }

  /** Bitrate while talking over the last 2 s; 0 once speech stopped for 1 s. */
  #txKbps() {
    const w = this.txWindow;
    if (w.length < 2 || performance.now() - w[w.length - 1][0] > 1_000) return 0;
    const span = w[w.length - 1][0] - w[0][0] + 20;
    let bytes = 0;
    for (const [, b] of w) bytes += b;
    return Math.round(((bytes * 8) / span) * 10) / 10;
  }

  #clearDecoders() {
    this.mixer?.reset();
  }

  #onVoiceData(voice) {
    if (this.stopping) return;
    try {
      this.stats.rxFrames += 1;
      if (voice.clientID === this.client.clientID) {
        this.stats.rxSelfSkipped += 1;
        return;
      }
      const key = `${voice.session}:${voice.clientID}:${voice.whisper ? 1 : 0}`;
      if (!voice.data || voice.data.length === 0) {
        this.stats.rxSpeechEnds += 1;
        if (this.mixer && !this.outputMuted) this.mixer.push(key, voice);
        return;
      }
      if (voice.codec !== Codec.OpusVoice && voice.codec !== Codec.OpusMusic) {
        this.stats.rxUnsupportedCodec += 1;
        this.#logThrottled("rx-codec", 10_000, `忽略不支持的语音编解码器 codec=${voice.codec}`);
        return;
      }
      if (voice.data.length > MAX_OPUS_PACKET_BYTES) {
        this.stats.rxTooLarge += 1;
        this.#logThrottled("rx-too-large", 10_000, `忽略过大的 Opus 包（${voice.data.length} 字节）`);
        return;
      }
      if (this.outputMuted || !this.playback || !this.mixer) {
        this.stats.rxNoOutput += 1;
        return;
      }
      // Copy: the SDK reuses nothing here, but the jitter buffer keeps frames
      // for up to a few hundred ms.
      this.mixer.push(key, {
        seq: voice.seq,
        clientID: voice.clientID,
        whisper: Boolean(voice.whisper),
        receivedAt: voice.receivedAt,
        data: Buffer.from(voice.data),
      });
    } catch (error) {
      this.stats.rxErrors += 1;
      this.#logThrottled("rx-error", 2_000, `接收语音帧失败: ${safeDisplay(error?.message ?? error, 300)}`);
    }
  }

  setTransmitMode(mode) {
    if (mode === this.transmitMode) return;
    this.transmitMode = mode;
    this.pushToTalk = false;
    this.vadHangover = 0;
    this.vadPreroll = [];
  }

  /** While true, everything the microphone picks up is sent. */
  setPushToTalk(active) {
    this.pushToTalk = Boolean(active);
  }

  /** Send to these people or channels instead of our channel; null ends it. */
  setWhisper(targets) {
    this.#sendEndOfSpeech("whisper"); // closes the stream that was open so far
    this.vadHangover = 0;
    this.vadPreroll = [];
    this.whisper = targets
      ? { clients: targets.clientIDs ?? [], channels: (targets.channelIDs ?? []).map((id) => BigInt(id)) }
      : null;
  }

  /** Map of client id -> gain (1 is unchanged) for what we hear. */
  /** Whether songs are turned down while somebody talks. */
  setDuck(on) {
    this.duck = Boolean(on);
    if (this.mixer) this.mixer.duck = this.duck;
  }

  setClientVolumes(gains) {
    this.clientVolumes = gains;
    this.mixer?.setGains(gains);
  }

  /** Mute or unmute the microphone locally and tell the server. */
  async setInputMuted(muted) {
    this.inputMuted = Boolean(muted);
    if (this.inputMuted) {
      this.#sendEndOfSpeech("mute");
      this.whisper = null;
      this.pushToTalk = false;
    }
    await this.#syncPresence();
  }

  /** Mute or unmute incoming playback locally and tell the server. */
  async setOutputMuted(muted) {
    this.outputMuted = Boolean(muted);
    if (this.outputMuted) {
      this.playback?.clear();
      this.mixer?.reset();
    }
    await this.#syncPresence();
  }

  /** The last breaks that could be heard, the newest first: { at, ms, why: "net" | "app", where }. */
  #breaks() {
    const all = [
      ...(this.mixer?.stats.breaks ?? []).map((b) => ({ ...b, why: "net" })),
      ...(this.playoutClock.stalls?.list ?? []).map((b) => ({ ...b, why: "app" })),
    ].sort((a, b) => b.at - a.at).slice(0, 12);
    // Looked at once a second, so it is still the place where it happened.
    const keys = new Set(all.map((b) => `${b.why}${b.at}`));
    for (const key of keys) if (!this.places.has(key)) this.places.set(key, this.playback?.where ?? "");
    for (const key of this.places.keys()) if (!keys.has(key)) this.places.delete(key);
    return all.map((b) => ({ ...b, where: this.places.get(`${b.why}${b.at}`) }));
  }

  getStats() {
    const j = this.mixer?.stats;
    const live = this.mixer ? this.mixer.snapshot() : { activeSpeakers: 0, jitterMs: 0, bufferMs: 0, targetMs: 0 };
    return {
      ...this.stats,
      // Decoded counts now come from the playout side (after reordering).
      rxDecoded: j ? j.decoded : 0,
      rxPcmBytes: j ? j.decodedBytes : 0,
      rxErrors: this.stats.rxErrors + (j ? j.decodeErrors : 0),
      rxLost: j ? j.lost : 0,
      rxRecovered: j ? j.recovered : 0,
      rxConcealed: j ? j.concealed : 0,
      rxStretched: j ? j.stretched : 0,
      rxLate: j ? j.late : 0,
      rxDuplicate: j ? j.duplicate : 0,
      rxReordered: j ? j.reordered : 0,
      rxOverflowDropped: j ? j.overflowDropped : 0,
      rxSkipped: j ? j.skipped : 0,
      rxHeld: j ? j.held : 0,
      rxEnded: j ? j.ended : 0,
      breaks: this.#breaks(),
      rxTurnedDown: this.mixer ? this.mixer.mixdown.held : 0,
      encodeMs: this.encoding.summary,
      decodeMs: this.decoding.summary,
      appStalls: this.playoutClock.stalls?.count ?? 0,
      appLongestStallMs: this.playoutClock.stalls?.longestMs ?? 0,
      rxResyncs: j ? j.resyncs : 0,
      rxUnderruns: j ? j.underruns : 0,
      rxAccelerated: j ? j.accelerated : 0,
      rxLastDecodeError: j?.lastDecodeError ? safeDisplay(j.lastDecodeError, 200) : null,
      rxStreams: j ? j.streamsStarted : 0,
      activeSpeakers: live.activeSpeakers,
      jitterMs: live.jitterMs,
      bufferMs: live.bufferMs,
      targetBufferMs: live.targetMs,
      codec: this.sending.music ? "Opus Music" : "Opus Voice",
      bitrateKbps: Math.round(this.sending.bitsPerSecond / 100) / 10,
      txKbps: this.#txKbps(),
      captureProcessingMs: this.capture?.processingLatencyMs ?? 0,
      mode: this.mode,
      captureDevice: this.capture?.description ?? null,
      playbackBufferedBytes: this.playback?.queuedBytes ?? 0,
      playbackDroppedChunks: this.playback?.droppedChunks ?? 0,
      playbackDroppedBytes: this.playback?.droppedBytes ?? 0,
      decoders: this.mixer?.size ?? 0,
    };
  }

  async #closeAudio() {
    const tasks = [];
    if (this.capture) {
      tasks.push(this.capture.stop().catch(() => {}));
      this.capture = null;
    }
    if (this.playback) {
      tasks.push(this.playback.stop().catch(() => {}));
      this.playback = null;
    }
    await Promise.allSettled(tasks);
    this.#stopClock();
    this.mixer?.close();
    if (this.encoder) {
      try { this.encoder.close(); } catch { /* already released */ }
      this.encoder = null;
    }
  }

  async stop() {
    if (this.stopping) {
      await this.reconnectTask?.catch(() => {});
      return;
    }
    this.stopClip();
    this.#sendEndOfSpeech("stop");
    this.stopping = true;
    this.unsubscribeVoice?.();
    this.unsubscribeConnected?.();
    this.unsubscribeVoice = null;
    this.unsubscribeConnected = null;
    await this.reconnectTask?.catch(() => {});
    this.reconnectTask = null;
    await this.#closeAudio();
    if (this.client.status === "connected") {
      try {
        await updateClient(this.client, { hasInputHardware: false, hasOutputHardware: false });
      } catch { /* best effort while shutting down */ }
    }
  }
}

export async function startVoiceSession(client, options = {}) {
  const session = new VoiceSession(client, options);
  await session.start();
  return session;
}
