import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { WebSocket } from "ws";

import { AUDIO_FRAME_BYTES } from "../src/audio.mjs";
import { AUDIO_WS_PATH, BrowserAudioBridge, normalizeBrowserProcessing } from "../src/gui/audio-bridge.mjs";

async function setup(t) {
  const server = http.createServer((_req, res) => res.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const bridge = new BrowserAudioBridge({ startTimeoutMs: 2000 });
  bridge.attach(server, { allowOrigin: (o) => o === origin });
  // Always release sockets, even when an assertion fails mid-test.
  t?.after(async () => {
    await bridge.close().catch(() => {});
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  });
  return { server, bridge, origin, wsUrl: `ws://127.0.0.1:${server.address().port}${AUDIO_WS_PATH}` };
}

/** A scripted stand-in for the renderer's browser-audio.js. */
function fakeRenderer(wsUrl, origin) {
  const ws = new WebSocket(wsUrl, { origin });
  const configs = [];
  const pcm = [];
  const texts = [];
  ws.on("message", (data, isBinary) => {
    if (isBinary) pcm.push(Buffer.from(data));
    else {
      const msg = JSON.parse(String(data));
      texts.push(msg);
      if (msg.type === "config") configs.push(msg);
    }
  });
  const opened = new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  return { ws, configs, pcm, texts, opened, send: (obj) => ws.send(JSON.stringify(obj)) };
}

const until = async (predicate, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("browser processing settings normalize with safe defaults", () => {
  assert.deepEqual(normalizeBrowserProcessing(), { echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  assert.deepEqual(normalizeBrowserProcessing({ echoCancellation: false, autoGainControl: "x" }), { echoCancellation: false, noiseSuppression: true, autoGainControl: true });
});

test("the audio socket rejects pages from another origin", async (t) => {
  const { server, bridge, wsUrl } = await setup(t);
  const ws = new WebSocket(wsUrl, { origin: "http://evil.example" });
  const result = await new Promise((resolve) => {
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode));
    ws.once("error", () => resolve("error"));
  });
  assert.equal(result, 403);
  assert.equal(bridge.getStatus().connected, false);
});

test("capture and playback round-trip PCM frames through the renderer socket", async (t) => {
  const { server, bridge, origin, wsUrl } = await setup(t);
  const r = fakeRenderer(wsUrl, origin);
  await r.opened;
  await until(() => r.configs.length >= 1);
  assert.equal(r.configs[0].capture, false, "a new renderer gets the current config");

  // Capture: VoiceSession-style factory; start waits for the renderer.
  const frames = [];
  const errors = [];
  const capture = await bridge.createCapture({ onFrame: (f) => frames.push(f), onError: (e) => errors.push(e) });
  const started = capture.start();
  await until(() => r.configs.at(-1).capture === true);
  r.send({ type: "capture-state", active: true, label: "Fake Mic", applied: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
  await started;
  assert.match(capture.description, /Fake Mic/);
  // Renderer sends 1.5 frames then the rest: the framer re-assembles exact 20 ms frames.
  const tone = Buffer.alloc(AUDIO_FRAME_BYTES * 2, 7);
  r.ws.send(tone.subarray(0, 2880));
  r.ws.send(tone.subarray(2880));
  await until(() => frames.length === 2);
  assert.ok(frames.every((f) => f.length === AUDIO_FRAME_BYTES));
  r.ws.send(tone); // in stereo, one frame a message
  await until(() => frames.length === 3);
  assert.equal(frames[2].length, AUDIO_FRAME_BYTES * 2);
  assert.deepEqual(bridge.getStatus().appliedProcessing, { echoCancellation: true, noiseSuppression: true, autoGainControl: false });

  // Playback: frames are pushed to the renderer; flush on clear().
  const playback = bridge.createPlayback({ volume: 70 });
  const pStarted = playback.start();
  await until(() => r.configs.at(-1).playback === true);
  assert.equal(r.configs.at(-1).volume, 70);
  r.send({ type: "playback-state", active: true, sinkSupported: true });
  await pStarted;
  playback.enqueue(Buffer.alloc(AUDIO_FRAME_BYTES, 3));
  playback.enqueue(Buffer.alloc(AUDIO_FRAME_BYTES, 4));
  await until(() => r.pcm.length === 2);
  assert.equal(r.pcm[1][0], 4);
  playback.clear();
  await until(() => r.texts.some((m) => m.type === "flush"));
  r.send({ type: "stats", playbackBufferedMs: 60, playbackOverflowDrops: 2, captureFrames: 10, outputLatencyMs: 25 });
  await until(() => bridge.getStatus().playbackBufferedMs === 60);
  assert.equal(playback.queuedBytes, AUDIO_FRAME_BYTES * 3);
  assert.equal(playback.droppedChunks, 2);

  // Live device/processing changes are pushed without restarting anything.
  bridge.configure({ inputDeviceId: "mic-2", outputDeviceId: "spk-9", processing: { echoCancellation: false } });
  await until(() => r.configs.at(-1).outputDeviceId === "spk-9");
  assert.equal(r.configs.at(-1).inputDeviceId, "mic-2");
  assert.equal(r.configs.at(-1).processing.echoCancellation, false);

  // A renderer-side microphone failure surfaces as a capture error.
  r.send({ type: "capture-state", active: false, error: "麦克风已断开" });
  await until(() => errors.length === 1);
  assert.match(errors[0].message, /麦克风已断开/);

  await capture.stop();
  await playback.stop();
  await until(() => r.configs.at(-1).capture === false && r.configs.at(-1).playback === false);
  r.ws.terminate();
});

test("starting capture without a renderer times out with a clear message", async (t) => {
  const { server, bridge } = await setup(t);
  bridge.startTimeoutMs = 150;
  const capture = await bridge.createCapture({});
  await assert.rejects(() => capture.start(), /界面没有响应/);
});

test("a renderer that reports permission denial fails the start immediately", async (t) => {
  const { server, bridge, origin, wsUrl } = await setup(t);
  const r = fakeRenderer(wsUrl, origin);
  await r.opened;
  const capture = await bridge.createCapture({});
  const started = capture.start();
  await until(() => r.configs.at(-1)?.capture === true);
  r.send({ type: "capture-state", active: false, error: "麦克风权限被拒绝" });
  await assert.rejects(() => started, /权限被拒绝/);
  r.ws.terminate();
});
