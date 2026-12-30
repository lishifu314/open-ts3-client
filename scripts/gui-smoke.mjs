// Headless regression for the desktop GUI backend: boots the GuiController and
// the loopback HTTP + SSE server with a stub audio lister (no ffmpeg, no TS3
// server, no audio hardware) and exercises the routes and static files the
// Electron renderer depends on. This does NOT prove the Electron window or a
// real voice/text session — those need a desktop and the local TS3 server
// (see README "本地复现").

import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore } from "../src/gui/store.mjs";

const tmpConfig = path.join(os.tmpdir(), `ots3-gui-smoke-${process.pid}.json`);
const stubAudio = async () => ({ platform: process.platform, devices: ["Stub Mic A", "Stub Mic B"], note: "stub" });

let pass = 0;
const ok = (label) => { pass += 1; console.log(`[gui-smoke] PASS ${label}`); };

async function getJson(base, route, init) {
  const res = await fetch(base + route, init);
  const body = await res.json();
  return { status: res.status, body };
}

const controller = new GuiController({
  store: new AppStore(tmpConfig),
  loadAudio: false,
  audioLister: stubAudio,
  connectTimeoutMs: 1500,
});
const server = await createGuiServer({ controller, host: "127.0.0.1", port: 0 });
const base = server.url;

try {
  // 1. health + bootstrap
  const health = await getJson(base, "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  ok("GET /api/health");

  const boot = await getJson(base, "/api/bootstrap");
  assert.equal(boot.body.ok, true);
  assert.equal(boot.body.state.phase, "disconnected");
  assert.ok(Array.isArray(boot.body.state.channels));
  assert.ok(boot.body.state.settings && typeof boot.body.state.settings === "object");
  ok("GET /api/bootstrap returns a disconnected state snapshot");

  // 2. static frontend the renderer loads
  for (const [file, type] of [["/", "text/html"], ["/app.js", "text/javascript"], ["/styles.css", "text/css"]]) {
    const res = await fetch(base + file);
    assert.equal(res.status, 200, `static ${file} status`);
    assert.ok((res.headers.get("content-type") || "").includes(type), `static ${file} content-type`);
    const text = await res.text();
    assert.ok(text.length > 0, `static ${file} non-empty`);
  }
  ok("static files served: index.html, app.js, styles.css");

  // 2b. connected-state serialization: the SDK exposes several IDs as BigInt
  // (channel.id/parentID/order, client.channelID/databaseID/serverGroups/...).
  // JSON.stringify must not throw on a real connected state.
  const priorState = {
    phase: controller.phase,
    client: controller.client,
    snapshot: controller.snapshot,
    activeProfile: controller.activeProfile,
  };
  controller.phase = "connected";
  controller.activeProfile = { address: "127.0.0.1:9987", nickname: "stub" };
  controller.client = {
    clientID: 2n, channelID: 1n, session: 1, roundTrip: null,
    view: { server: { name: "Stub Server", maxClients: 32 } },
  };
  controller.snapshot = {
    channels: [{ id: 1n, parentID: 0n, name: "Default Channel", topic: "", order: 0n, hasPassword: false, isDefault: true, maxClients: -1, neededTalkPower: 0, codec: 4 }],
    clients: [{ id: 2n, nickname: "stub", type: 0, channelID: 1n, databaseID: 21n, serverGroups: [8n], channelGroupID: 8n }],
    source: "view", limitations: [],
  };
  const connectedState = await getJson(base, "/api/state");
  assert.equal(connectedState.status, 200);
  assert.equal(connectedState.body.ok, true);
  assert.equal(connectedState.body.state.self.channelID, 1);
  assert.equal(connectedState.body.state.channels[0].id, 1);
  assert.equal(connectedState.body.state.channels[0].parentID, 0);
  assert.equal(connectedState.body.state.channels[0].order, 0);
  assert.equal(connectedState.body.state.clients[0].channelID, 1);
  assert.equal(connectedState.body.state.clients[0].databaseID, 21);
  assert.deepEqual(connectedState.body.state.clients[0].serverGroups, [8]);
  assert.equal(connectedState.body.state.clients[0].channelGroupID, 8);
  controller.phase = priorState.phase;
  controller.client = priorState.client;
  controller.snapshot = priorState.snapshot;
  controller.activeProfile = priorState.activeProfile;
  ok("GET /api/state serializes connected BigInt SDK IDs as JSON numbers");

  // 3. audio refresh via stub
  const audio = await getJson(base, "/api/audio/refresh", { method: "POST" });
  assert.equal(audio.body.ok, true);
  assert.deepEqual(audio.body.audio.devices, ["Stub Mic A", "Stub Mic B"]);
  ok("POST /api/audio/refresh uses the audio lister");

  // 4. validation / not-connected error paths (no network, no server)
  const badConnect = await getJson(base, "/api/connect", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: "", nickname: "" }),
  });
  assert.equal(badConnect.body.ok, false);
  assert.match(badConnect.body.error, /地址/);
  ok("POST /api/connect rejects an empty address");

  const noMsg = await getJson(base, "/api/message", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "hi" }),
  });
  assert.equal(noMsg.body.ok, false);
  assert.match(noMsg.body.error, /尚未连接/);
  ok("POST /api/message refuses when not connected");

  // 4b. audio quality / backend / processing settings (persisted, no voice running)
  const post = (route, body) => getJson(base, route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const st0 = (await getJson(base, "/api/state")).body.state;
  assert.equal(st0.settings.voiceQuality, "channel");
  assert.equal(st0.settings.bitrateKbps, 48);
  assert.equal(st0.settings.audioBackend, "browser");
  assert.deepEqual(st0.qualityPresets.map((p) => [p.id, p.bitrateKbps]), [["economy", 24], ["standard", 48], ["clear", 64]]);
  assert.equal(st0.browserAudio.connected, false);
  const clearQ = await post("/api/voice", { voiceQuality: "clear" });
  assert.equal(clearQ.body.state.settings.bitrateKbps, 64);
  const customQ = await post("/api/voice", { bitrateKbps: 40 });
  assert.equal(customQ.body.state.settings.voiceQuality, "custom");
  assert.equal(customQ.body.state.settings.bitrateKbps, 40);
  const follow = await post("/api/voice", { voiceQuality: "channel" });
  assert.equal(follow.body.state.settings.voiceQuality, "channel");
  assert.equal(follow.body.state.settings.bitrateKbps, 40, "the custom bitrate is kept for later");
  const proc = await post("/api/voice", { browserProcessing: { echoCancellation: false }, captureProcessing: { agc: true } });
  assert.deepEqual(proc.body.state.settings.browserProcessing, { echoCancellation: false, noiseSuppression: true, autoGainControl: true });
  assert.deepEqual(proc.body.state.settings.captureProcessing, { highpass: true, denoise: true, agc: true });
  assert.equal(proc.body.state.browserAudio.config.processing.echoCancellation, false, "bridge receives processing live");
  const backend = await post("/api/voice", { audioBackend: "ffmpeg" });
  assert.equal(backend.body.state.settings.audioBackend, "ffmpeg");
  const badBackend = await post("/api/voice", { audioBackend: "alsa" });
  assert.equal(badBackend.body.ok, false);
  assert.equal(controller.store.data.settings.bitrateKbps, 40, "settings persisted to the store");
  await post("/api/voice", { voiceQuality: "standard", audioBackend: "browser", browserProcessing: { echoCancellation: true }, captureProcessing: { agc: false } });
  ok("POST /api/voice handles quality presets, backend and processing settings");

  // 4c. browser audio assets and CSP that allows only this server's audio socket
  for (const file of ["/browser-audio.js", "/audio-worklet.js"]) {
    const res = await fetch(base + file);
    assert.equal(res.status, 200, `static ${file}`);
    assert.ok((res.headers.get("content-type") || "").includes("text/javascript"));
  }
  const csp = (await fetch(base + "/")).headers.get("content-security-policy") || "";
  const wsOrigin = base.replace("http://", "ws://");
  assert.ok(csp.includes(`connect-src 'self' ${wsOrigin}`), `CSP allows ${wsOrigin}: ${csp}`);
  assert.ok(!/connect-src[^;]*\sws:(\s|;|$)/.test(csp), "no blanket ws: scheme");
  ok("browser audio assets served; CSP allows only this server's audio WebSocket");

  // 5. profile save path (settings persisted via store) + clears
  const settingsSaved = controller.store.data.settings;
  assert.ok(settingsSaved);
  const clear = await getJson(base, "/api/chat/clear", { method: "POST" });
  assert.equal(clear.body.ok, true);
  ok("POST /api/chat/clear ok");

  // 6. SSE stream delivers an initial state event
  const ac = new AbortController();
  const sse = await fetch(base + "/api/events", { headers: { Accept: "text/event-stream" }, signal: ac.signal });
  assert.ok((sse.headers.get("content-type") || "").includes("text/event-stream"));
  const reader = sse.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let gotState = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    if (buf.includes("event: state")) { gotState = true; break; }
  }
  ac.abort();
  assert.ok(gotState, "SSE emitted a state event");
  ok("GET /api/events streams a state event");

  console.log(`[gui-smoke] RESULT: PASS (${pass} checks) — GUI backend, routes, static files and SSE OK`);
} finally {
  await controller.close().catch(() => {});
  await server.close().catch(() => {});
  try { fs.rmSync(tmpConfig, { force: true }); } catch { /* ignore */ }
}
