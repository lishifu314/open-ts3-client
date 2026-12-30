// Browser audio bridge for the GUI (Electron, or the same page in a browser /
// Android WebView). The renderer owns the microphone and speaker through
// getUserMedia + AudioWorklet, which brings Chromium's WebRTC audio processing
// (echo cancellation, noise suppression, auto gain) and output-device choice.
// PCM crosses a loopback WebSocket as 20 ms frames of 48 kHz s16le, one a message:
//
//   renderer mic -> worklet -> ws binary (1920 B, or 3840 B stereo) -> capture.onFrame -> VoiceSession
//   VoiceSession mixer -> playback.enqueue -> ws binary (3840 B stereo, or 1920 B mono)
//                      -> worklet -> speaker
//
// Control messages are JSON text frames. Only one renderer is attached at a
// time; a reload replaces the old socket and receives the current config.

import { WebSocketServer } from "ws";
import { AUDIO_FRAME_BYTES, PcmFramer } from "../audio.mjs";

export const AUDIO_WS_PATH = "/api/audio";
const START_TIMEOUT_MS = 12_000;

export const DEFAULT_BROWSER_PROCESSING = Object.freeze({
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
});

export function normalizeBrowserProcessing(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_BROWSER_PROCESSING)) {
    out[key] = typeof raw[key] === "boolean" ? raw[key] : DEFAULT_BROWSER_PROCESSING[key];
  }
  return out;
}

export class BrowserAudioBridge {
  constructor({ startTimeoutMs = START_TIMEOUT_MS, onStatus = () => {} } = {}) {
    this.startTimeoutMs = startTimeoutMs;
    this.onStatus = onStatus;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.socket = null;
    this.capture = null; // active BridgeCapture
    this.playback = null; // active BridgePlayback
    this.config = {
      capture: false,
      playback: false,
      processing: { ...DEFAULT_BROWSER_PROCESSING },
      inputDeviceId: "",
      captureChannels: 1,
      outputDeviceId: "",
      volume: 100,
    };
    this.renderer = {
      connected: false,
      captureActive: false,
      captureLabel: null,
      captureError: null,
      playbackActive: false,
      playbackError: null,
      playbackBufferedMs: 0,
      playbackUnderruns: 0,
      playbackOverflowDrops: 0,
      captureFrames: 0,
      sinkSupported: null,
      outputLatencyMs: null,
      appliedProcessing: null,
    };
    this.waiters = new Set();
  }

  /** Attach to an http.Server: upgrades requests to AUDIO_WS_PATH from loopback. */
  attach(server, { allowOrigin } = {}) {
    server.on("upgrade", (req, socket, head) => {
      let pathname = "";
      try { pathname = new URL(req.url ?? "/", "http://localhost").pathname; } catch { /* bad url */ }
      if (pathname !== AUDIO_WS_PATH) return; // other upgrade handlers may own it
      const remote = req.socket.remoteAddress ?? "";
      const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const origin = req.headers.origin ?? "";
      if (!loopback || (allowOrigin && origin && !allowOrigin(origin))) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.#adopt(ws));
    });
  }

  #status() {
    try { this.onStatus(this.getStatus()); } catch { /* UI listener */ }
  }

  #adopt(ws) {
    if (this.socket && this.socket !== ws) {
      try { this.socket.close(4000, "replaced"); } catch { /* already closed */ }
    }
    this.socket = ws;
    this.renderer.connected = true;
    ws.binaryType = "nodebuffer";
    ws.on("message", (data, isBinary) => {
      if (ws !== this.socket) return;
      if (isBinary) this.capture?.feed(data);
      else this.#control(String(data));
    });
    ws.on("close", () => {
      if (ws !== this.socket) return;
      this.socket = null;
      this.renderer.connected = false;
      this.renderer.captureActive = false;
      this.renderer.playbackActive = false;
      this.#status();
    });
    ws.on("error", () => { /* close follows */ });
    this.#sendConfig();
    this.#status();
  }

  #control(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    const r = this.renderer;
    switch (msg.type) {
      case "capture-state":
        r.captureActive = Boolean(msg.active);
        r.captureLabel = msg.label ? String(msg.label).slice(0, 200) : null;
        r.captureError = msg.error ? String(msg.error).slice(0, 400) : null;
        if (msg.applied && typeof msg.applied === "object") r.appliedProcessing = msg.applied;
        // During start() the waiter reports the error; afterwards it is a runtime failure.
        if (r.captureError && this.capture?.started) this.capture.fail(new Error(`界面麦克风错误: ${r.captureError}`));
        break;
      case "playback-state":
        r.playbackActive = Boolean(msg.active);
        r.playbackError = msg.error ? String(msg.error).slice(0, 400) : null;
        if (typeof msg.sinkSupported === "boolean") r.sinkSupported = msg.sinkSupported;
        if (r.playbackError && this.playback?.started) this.playback.fail(new Error(`界面扬声器错误: ${r.playbackError}`));
        break;
      case "stats":
        for (const key of ["playbackBufferedMs", "playbackUnderruns", "playbackOverflowDrops", "captureFrames", "outputLatencyMs"]) {
          if (Number.isFinite(msg[key])) r[key] = Number(msg[key]);
        }
        break;
      default:
        return;
    }
    for (const waiter of [...this.waiters]) waiter();
    this.#status();
  }

  #send(obj) {
    const ws = this.socket;
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
  }

  #sendConfig() {
    this.#send({ type: "config", ...this.config });
  }

  /** Update device/processing/volume; pushed to the renderer immediately. */
  configure(patch = {}) {
    const next = { ...this.config };
    if (patch.processing) next.processing = normalizeBrowserProcessing(patch.processing);
    if (typeof patch.inputDeviceId === "string") next.inputDeviceId = patch.inputDeviceId.slice(0, 300);
    if (patch.captureChannels) next.captureChannels = patch.captureChannels === 2 ? 2 : 1;
    if (typeof patch.outputDeviceId === "string") next.outputDeviceId = patch.outputDeviceId.slice(0, 300);
    if (Number.isFinite(patch.volume)) next.volume = Math.max(0, Math.min(100, Math.round(patch.volume)));
    this.config = next;
    this.#sendConfig();
  }

  #waitFor(predicate, label) {
    return new Promise((resolve, reject) => {
      if (predicate()) { resolve(); return; }
      let timer = null;
      const check = () => {
        let result;
        try { result = predicate(); } catch (error) { done(error); return; }
        if (result) done();
      };
      const done = (error) => {
        this.waiters.delete(check);
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      timer = setTimeout(() => done(new Error(`${label}超时：界面没有响应（请保持客户端窗口打开，并允许使用麦克风）`)), this.startTimeoutMs);
      timer.unref?.();
      this.waiters.add(check);
    });
  }

  /** Factory with the same contract as createMicrophoneSource (VoiceSession.createCapture). */
  createCapture = async (options) => new BridgeCapture(this, options);

  /** Factory with the same contract as PcmPlayback (VoiceSession.createPlayback). */
  createPlayback = (options) => new BridgePlayback(this, options);

  async _startCapture(capture) {
    this.capture = capture;
    this.renderer.captureError = null;
    this.config = { ...this.config, capture: true };
    this.#sendConfig();
    try {
      await this.#waitFor(() => {
        if (this.renderer.captureError) throw new Error(`界面麦克风启动失败: ${this.renderer.captureError}`);
        if (this.capture !== capture) throw new Error("麦克风已被新的会话接管");
        return this.renderer.captureActive;
      }, "启动界面麦克风");
    } catch (error) {
      this._stopCapture(capture);
      throw error;
    }
  }

  _stopCapture(capture) {
    if (this.capture !== capture) return;
    this.capture = null;
    this.config = { ...this.config, capture: false };
    this.#sendConfig();
  }

  async _startPlayback(playback) {
    this.playback = playback;
    this.renderer.playbackError = null;
    this.config = { ...this.config, playback: true };
    this.#sendConfig();
    try {
      await this.#waitFor(() => {
        if (this.renderer.playbackError) throw new Error(`界面扬声器启动失败: ${this.renderer.playbackError}`);
        if (this.playback !== playback) throw new Error("扬声器已被新的会话接管");
        return this.renderer.playbackActive;
      }, "启动界面扬声器");
    } catch (error) {
      this._stopPlayback(playback);
      throw error;
    }
  }

  _stopPlayback(playback) {
    if (this.playback !== playback) return;
    this.playback = null;
    this.config = { ...this.config, playback: false };
    this.#sendConfig();
  }

  _sendPcm(pcm) {
    const ws = this.socket;
    if (!ws || ws.readyState !== 1) return false;
    // Backpressure: a stalled renderer must not grow memory without bound.
    if (ws.bufferedAmount > pcm.length * 25) return false;
    try { ws.send(pcm, { binary: true }); return true; } catch { return false; }
  }

  _flushPlayback() {
    this.#send({ type: "flush" });
  }

  getStatus() {
    return { ...this.renderer, config: { ...this.config, processing: { ...this.config.processing } } };
  }

  async close() {
    for (const waiter of [...this.waiters]) waiter();
    this.waiters.clear();
    try { this.socket?.close(1001, "shutdown"); } catch { /* already closed */ }
    this.socket = null;
    await new Promise((resolve) => this.wss.close(() => resolve()));
  }
}

class BridgeCapture {
  constructor(bridge, { onFrame = () => {}, onError = () => {} } = {}) {
    this.bridge = bridge;
    this.onFrame = onFrame;
    this.onError = onError;
    this.framer = new PcmFramer(AUDIO_FRAME_BYTES);
    this.started = false;
    this.stopped = false;
    this.failed = false;
    this.processingLatencyMs = 0; // WebRTC APM runs inside the browser's capture path
  }

  get description() {
    return `界面麦克风：${this.bridge.renderer.captureLabel || "默认设备"}`;
  }

  async start() {
    await this.bridge._startCapture(this);
    this.started = true;
  }

  feed(data) {
    if (!this.started || this.stopped) return;
    try {
      if (data.length === AUDIO_FRAME_BYTES * 2) this.onFrame(data); // one frame in stereo
      else for (const frame of this.framer.push(data)) this.onFrame(frame);
    } catch (error) {
      this.fail(new Error(`处理界面麦克风帧失败: ${error?.message ?? error}`));
    }
  }

  fail(error) {
    if (this.failed || this.stopped) return;
    this.failed = true;
    try { this.onError(error); } catch { /* consumer callback */ }
    this.stop().catch(() => {});
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.framer.reset();
    this.bridge._stopCapture(this);
  }
}

class BridgePlayback {
  constructor(bridge, { volume = 100, onError = () => {} } = {}) {
    this.bridge = bridge;
    this.onError = onError;
    this.volume = volume;
    this.started = false;
    this.stopped = false;
    this.failed = false;
    this.sentFrames = 0;
    this.skippedFrames = 0;
    this.skippedBytes = 0;
  }

  async start() {
    this.bridge.configure({ volume: this.volume });
    await this.bridge._startPlayback(this);
    this.started = true;
  }

  enqueue(pcm) {
    if (!this.started || this.stopped || !pcm || pcm.length === 0) return;
    if (this.bridge._sendPcm(pcm)) this.sentFrames += 1;
    else {
      this.skippedFrames += 1;
      this.skippedBytes += pcm.length;
    }
  }

  clear() {
    this.bridge._flushPlayback();
  }

  get queuedBytes() {
    return Math.round((this.bridge.renderer.playbackBufferedMs / 20) * AUDIO_FRAME_BYTES);
  }

  get droppedChunks() {
    return this.skippedFrames + this.bridge.renderer.playbackOverflowDrops;
  }

  get droppedBytes() {
    return this.skippedBytes + this.bridge.renderer.playbackOverflowDrops * AUDIO_FRAME_BYTES;
  }

  fail(error) {
    if (this.failed || this.stopped) return;
    this.failed = true;
    try { this.onError(error); } catch { /* consumer callback */ }
    this.stop().catch(() => {});
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.bridge._stopPlayback(this);
  }
}
