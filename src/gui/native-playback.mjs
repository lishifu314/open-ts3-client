// Speaker output through the Android app instead of the WebView.
//
// WebAudio in a WebView renders on a thread without real-time priority, so a
// busy phone produces small dropouts that sound grainy. NativePlayback.java
// plays through AudioTrack on an audio-priority thread and connects to this
// Unix socket in the app's private directory (no other app can reach it).
//
// Node -> app: [type u8][length u32be][payload]
//   1 PCM (48 kHz interleaved stereo s16le)   2 flush
//   3 start (payload: 1 = call audio, for echo cancellation)   4 stop
//   5 volume (payload: 0-100)   6 pause: what was sent is all there is for now
// App -> Node: one JSON object per line, with playback statistics or with
// { event: "unplugged" | "plugged" } for headphones.
//
// The loudspeaker's clock and ours are never quite the same. The app says how
// full its buffer is on average (levelMs) and how full it should be (wantedMs);
// `rate` tells the mixer's clock how to stay with it. What that changes is made
// up for where a few milliseconds more or less are not heard: src/jitter.mjs.

import fs from "node:fs";
import net from "node:net";

import { AUDIO_FRAME_BYTES } from "../audio.mjs";

const TYPE = { pcm: 1, flush: 2, start: 3, stop: 4, volume: 5, pause: 6 };
const PER_MS = 0.0001; // 20 ms too many: 0.2 % slower, back in about 10 s
const MOST = 0.004;
const MAX_QUEUED_BYTES = AUDIO_FRAME_BYTES * 2 * 25; // 0.5 s: the app has stalled

export class NativePlaybackServer {
  constructor({ file, onStatus = () => {}, onEvent = () => {} } = {}) {
    this.file = file;
    this.onStatus = onStatus;
    this.onEvent = onEvent;
    this.rate = 1;
    this.socket = null;
    this.playback = null;
    this.volume = 100;
    this.callAudio = false;
    this.stats = { bufferedMs: 0, underruns: 0, overflowDrops: 0, deviceUnderruns: 0, latencyMs: null, levelMs: -1, wantedMs: 0, front: -1, screen: -1 };
    this.server = net.createServer((socket) => this.#adopt(socket));
  }

  async listen() {
    fs.rmSync(this.file, { force: true });
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.file, resolve);
    });
    return this;
  }

  get connected() { return this.socket !== null; }

  #adopt(socket) {
    this.socket?.destroy();
    this.socket = socket;
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      text += chunk;
      const lines = text.split("\n");
      text = lines.pop().slice(-4096);
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (typeof msg.event === "string") { this.onEvent(msg.event); continue; }
          for (const key of Object.keys(this.stats)) if (Number.isFinite(msg[key])) this.stats[key] = msg[key];
          this.#follow();
        } catch { /* not a stats line */ }
      }
      this.onStatus();
    });
    socket.on("error", () => { /* close follows */ });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.playback?.fail(new Error("安卓原生播放已断开"));
      this.onStatus();
    });
    if (this.playback) this.#begin();
    this.onStatus();
  }

  #follow() {
    const { levelMs, wantedMs } = this.stats;
    const off = levelMs >= 0 && wantedMs > 0 ? (levelMs - wantedMs) * PER_MS : 0; // -1: nothing was played
    this.rate = 1 - Math.max(-MOST, Math.min(MOST, off));
  }

  #send(type, payload = null) {
    const socket = this.socket;
    if (!socket || socket.destroyed) return false;
    if (type === TYPE.pcm && socket.writableLength > MAX_QUEUED_BYTES) return false;
    const head = Buffer.alloc(5);
    head[0] = type;
    head.writeUInt32BE(payload ? payload.length : 0, 1);
    socket.write(payload ? Buffer.concat([head, payload]) : head);
    return true;
  }

  #begin() {
    this.#send(TYPE.volume, Buffer.from([this.volume]));
    this.#send(TYPE.start, Buffer.from([this.callAudio ? 1 : 0]));
  }

  configure({ volume, callAudio } = {}) {
    if (Number.isFinite(volume)) this.volume = Math.max(0, Math.min(100, Math.round(volume)));
    const changed = typeof callAudio === "boolean" && callAudio !== this.callAudio;
    if (changed) this.callAudio = callAudio;
    if (changed && this.playback) this.#begin();
    else this.#send(TYPE.volume, Buffer.from([this.volume]));
  }

  /** Factory with the same contract as PcmPlayback (VoiceSession.createPlayback). */
  createPlayback = ({ volume = 100, onError = () => {} } = {}) => {
    const server = this;
    const playback = {
      stopped: false,
      skipped: 0,
      async start() {
        if (!server.connected) throw new Error("安卓原生播放没有连接");
        server.volume = volume;
        server.playback = playback;
        server.#begin();
      },
      enqueue(pcm) {
        if (this.stopped || !pcm?.length) return;
        if (!server.#send(TYPE.pcm, pcm)) this.skipped += 1;
      },
      clear() { server.#send(TYPE.flush); },
      pause() { server.#send(TYPE.pause); },
      get rate() { return server.rate; },
      /** Where the app is: in front, behind others, or with the screen off. */
      get where() { const { front, screen } = server.stats; return screen === 0 ? "dark" : front === 0 ? "back" : front === 1 ? "front" : ""; },
      get queuedBytes() { return Math.round((server.stats.bufferedMs / 20) * AUDIO_FRAME_BYTES * 2); },
      get droppedChunks() { return this.skipped + server.stats.overflowDrops; },
      get droppedBytes() { return this.droppedChunks * AUDIO_FRAME_BYTES * 2; },
      fail(error) {
        if (this.stopped) return;
        this.stop();
        try { onError(error); } catch { /* consumer callback */ }
      },
      async stop() {
        if (this.stopped) return;
        this.stopped = true;
        if (server.playback === playback) {
          server.playback = null;
          server.#send(TYPE.stop);
        }
      },
    };
    return playback;
  };

  getStatus() {
    return { connected: this.connected, playing: this.playback !== null, ...this.stats };
  }

  async close() {
    this.socket?.destroy();
    this.socket = null;
    await new Promise((resolve) => this.server.close(() => resolve()));
  }
}
