// Renderer side of the browser audio bridge (see src/gui/audio-bridge.mjs).
// The backend decides when capture/playback run and with which devices and
// processing; this module carries that out with getUserMedia + AudioWorklet
// and streams 20 ms PCM frames over a loopback WebSocket.

const MONO_FRAME_BYTES = 1920;
const STEREO_FRAME_BYTES = 3840;
// Phones deliver audio messages less evenly than desktops: larger output
// buffers and a deeper prebuffer there, instead of audible gaps.
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const LATENCY_HINT = IS_ANDROID ? "balanced" : "interactive";
const PREBUFFER_MS = IS_ANDROID ? 80 : 40;

export class BrowserAudio {
  constructor({ onDevices = () => {}, onState = () => {} } = {}) {
    this.onDevices = onDevices;
    this.onState = onState;
    this.ws = null;
    this.retryMs = 500;
    this.closed = false;
    this.ctx = null;
    this.ctxReady = null;
    this.config = null;
    this.capture = null; // { stream, source, node, sink, key }
    this.playback = null; // { node, gain }
    this.sinkId = null;
    this.sinkSupported = typeof window.AudioContext?.prototype?.setSinkId === "function";
    this.state = { socket: "connecting", capture: "off", playback: "off", error: null };
    this.statsTimer = null;
    this.lastPlaybackStats = { bufferedMs: 0, overflowDrops: 0 };
    this.captureFrames = 0;
  }

  start() {
    this.#open();
    navigator.mediaDevices?.addEventListener?.("devicechange", () => this.refreshDevices());
    // Some browsers keep an AudioContext suspended until a user gesture.
    const resume = () => { this.ctx?.resume?.().catch(() => {}); };
    document.addEventListener("click", resume, { capture: true });
    document.addEventListener("keydown", resume, { capture: true });
    this.refreshDevices();
  }

  #setState(patch) {
    this.state = { ...this.state, ...patch };
    try { this.onState(this.state); } catch { /* UI */ }
  }

  #open() {
    if (this.closed) return;
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/audio`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (error) {
      this.#setState({ socket: "error", error: String(error?.message ?? error) });
      this.#retry();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.retryMs = 500;
      this.#setState({ socket: "open" });
      this.#reportAll();
    };
    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const bytes = event.data.byteLength;
        if (this.playback && (bytes === MONO_FRAME_BYTES || bytes === STEREO_FRAME_BYTES)) {
          this.playback.node.port.postMessage(event.data, [event.data]);
        }
        return;
      }
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === "config") this.#apply(msg).catch((error) => this.#setState({ error: String(error?.message ?? error) }));
      else if (msg.type === "flush") this.playback?.node.port.postMessage({ type: "flush" });
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.#setState({ socket: "closed" });
      this.#retry();
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  #retry() {
    if (this.closed) return;
    setTimeout(() => this.#open(), this.retryMs);
    this.retryMs = Math.min(5000, this.retryMs * 2);
  }

  #send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  #reportAll() {
    this.#send({
      type: "capture-state",
      active: Boolean(this.capture),
      label: this.capture?.label ?? null,
      applied: this.capture?.applied ?? null,
    });
    this.#send({ type: "playback-state", active: Boolean(this.playback), sinkSupported: this.sinkSupported });
  }

  async #ensureContext() {
    if (this.ctxReady) return this.ctxReady;
    this.ctxReady = (async () => {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error("此环境不支持 Web Audio");
      let ctx;
      try {
        ctx = new Ctx({ sampleRate: 48000, latencyHint: LATENCY_HINT });
      } catch {
        ctx = new Ctx({ latencyHint: LATENCY_HINT });
      }
      await ctx.audioWorklet.addModule("audio-worklet.js");
      this.sinkSupported = typeof ctx.setSinkId === "function";
      this.ctx = ctx;
      ctx.resume().catch(() => {});
      return ctx;
    })();
    try {
      return await this.ctxReady;
    } catch (error) {
      this.ctxReady = null;
      throw error;
    }
  }

  async #apply(config) {
    const prev = this.config;
    this.config = config;
    // Stereo only for channels with Opus Music, and only where a device can have it.
    const channels = config.captureChannels === 2 && !IS_ANDROID ? 2 : 1;
    const captureKey = JSON.stringify([config.inputDeviceId, config.processing, channels]);

    // Playback first so the first received frames have somewhere to go.
    if (config.playback && !this.playback) await this.#startPlayback();
    if (!config.playback && this.playback) this.#stopPlayback();
    if (this.playback) {
      this.playback.gain.gain.setTargetAtTime((config.volume ?? 100) / 100, this.ctx.currentTime, 0.02);
      if ((config.outputDeviceId ?? "") !== (this.sinkId ?? "")) await this.#setSink(config.outputDeviceId ?? "");
    }

    if (config.capture && this.capture && this.capture.key !== captureKey) this.#stopCapture();
    if (config.capture && !this.capture) await this.#startCapture(captureKey, channels);
    if (!config.capture && this.capture) this.#stopCapture();

    if (!prev) this.refreshDevices();
  }

  async #startPlayback() {
    try {
      const ctx = await this.#ensureContext();
      const node = new AudioWorkletNode(ctx, "ots3-playback", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { prebufferMs: PREBUFFER_MS } });
      const gain = ctx.createGain();
      node.connect(gain).connect(ctx.destination);
      node.port.onmessage = (event) => {
        if (event.data?.type === "stats") this.lastPlaybackStats = event.data;
      };
      this.playback = { node, gain };
      this.sinkId = "";
      if (!this.statsTimer) this.statsTimer = setInterval(() => this.#sendStats(), 1000);
      this.#setState({ playback: "on" });
      this.#send({ type: "playback-state", active: true, sinkSupported: this.sinkSupported });
    } catch (error) {
      this.#setState({ playback: "error", error: String(error?.message ?? error) });
      this.#send({ type: "playback-state", active: false, error: String(error?.message ?? error) });
    }
  }

  #stopPlayback() {
    try { this.playback.node.disconnect(); this.playback.gain.disconnect(); } catch { /* gone */ }
    this.playback = null;
    this.#setState({ playback: "off" });
    this.#send({ type: "playback-state", active: false });
  }

  async #setSink(deviceId) {
    if (!this.sinkSupported) return;
    try {
      await this.ctx.setSinkId(deviceId || "");
      this.sinkId = deviceId || "";
    } catch (error) {
      // Unknown/removed device: fall back to the default output.
      try { await this.ctx.setSinkId(""); } catch { /* keep current */ }
      this.sinkId = "";
      this.#setState({ error: `无法切换到所选扬声器，已使用默认设备：${error?.message ?? error}` });
    }
  }

  async #startCapture(key, channels) {
    const cfg = this.config;
    const p = cfg.processing ?? {};
    const base = {
      echoCancellation: Boolean(p.echoCancellation),
      noiseSuppression: Boolean(p.noiseSuppression),
      autoGainControl: Boolean(p.autoGainControl),
      channelCount: channels,
      sampleRate: 48000,
    };
    let stream;
    try {
      const ctx = await this.#ensureContext();
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: cfg.inputDeviceId ? { ...base, deviceId: { exact: cfg.inputDeviceId } } : base,
        });
      } catch (error) {
        if (!cfg.inputDeviceId || error?.name === "NotAllowedError") throw error;
        // The saved device is gone: use the default microphone instead.
        stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      }
      const track = stream.getAudioTracks()[0];
      const settings = track?.getSettings?.() ?? {};
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "ots3-capture", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: channels, channelCountMode: "explicit", processorOptions: { channels } });
      // The node must reach the destination to be processed; keep it silent.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(node).connect(sink).connect(ctx.destination);
      node.port.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer && this.ws?.readyState === WebSocket.OPEN) {
          this.captureFrames += 1;
          this.ws.send(event.data);
        }
      };
      this.capture = {
        key,
        stream,
        source,
        node,
        sink,
        label: track?.label || "默认麦克风",
        applied: {
          echoCancellation: settings.echoCancellation ?? null,
          noiseSuppression: settings.noiseSuppression ?? null,
          autoGainControl: settings.autoGainControl ?? null,
          sampleRate: settings.sampleRate ?? ctx.sampleRate,
          channels: Math.min(channels, settings.channelCount ?? channels),
        },
      };
      track?.addEventListener?.("ended", () => {
        if (this.capture?.stream === stream) {
          this.#stopCapture();
          this.#send({ type: "capture-state", active: false, error: "麦克风已断开" });
        }
      });
      this.#setState({ capture: "on" });
      this.#send({ type: "capture-state", active: true, label: this.capture.label, applied: this.capture.applied });
      this.refreshDevices(); // labels become visible after permission
    } catch (error) {
      stream?.getTracks().forEach((t) => t.stop());
      const message = error?.name === "NotAllowedError" ? "麦克风权限被拒绝" : error?.name === "NotFoundError" ? "没有找到麦克风" : String(error?.message ?? error);
      this.#setState({ capture: "error", error: message });
      this.#send({ type: "capture-state", active: false, error: message });
    }
  }

  #stopCapture() {
    const c = this.capture;
    this.capture = null;
    if (!c) return;
    try { c.source.disconnect(); c.node.disconnect(); c.sink.disconnect(); } catch { /* gone */ }
    c.stream.getTracks().forEach((t) => t.stop());
    this.#setState({ capture: "off" });
    this.#send({ type: "capture-state", active: false });
  }

  #sendStats() {
    const s = this.lastPlaybackStats;
    const outputLatencyMs = this.ctx ? Math.round(((this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0)) * 1000) : null;
    this.#send({
      type: "stats",
      playbackBufferedMs: s.bufferedMs ?? 0,
      playbackUnderruns: s.underruns ?? 0,
      playbackOverflowDrops: s.overflowDrops ?? 0,
      captureFrames: this.captureFrames,
      outputLatencyMs,
    });
  }

  async refreshDevices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const pick = (kind) => list
        .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${kind === "audioinput" ? "麦克风" : "扬声器"} ${i + 1}` }));
      this.onDevices({ inputs: pick("audioinput"), outputs: pick("audiooutput"), sinkSupported: this.sinkSupported });
    } catch {
      this.onDevices({ inputs: [], outputs: [], sinkSupported: false });
    }
  }
}
