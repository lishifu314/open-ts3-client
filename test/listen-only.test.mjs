import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GuiController } from "../src/gui/controller.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { StandIn, connectTo, tidy } from "../scripts/stand-in.mjs";

test("without a microphone one still hears the others, and talks as soon as there is one", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-listen-"));
  const server = new StandIn();
  await server.listen();
  const c = new GuiController({ store: new AppStore(path.join(dir, "c.json")), loadAudio: false, appVersion: "test", platform: "test" });
  t.after(async () => { await c.close(); await server.close(); await tidy(dir); });
  let there = false;
  c.audioBridge.createCapture = async () => ({ start: async () => { if (!there) throw new Error("界面麦克风启动失败: 没有找到麦克风"); }, stop: async () => {} });
  c.audioBridge.createPlayback = () => ({ start: async () => {}, enqueue() {}, stop: async () => {}, setVolume() {}, bufferedBytes: 0 });
  await connectTo(server).call(c, { nickname: "a", address: "stand.in" });
  c.generation = 1;

  await c.setVoice({ enabled: true });
  assert.equal(c.voice?.mode, "playback-only");
  assert.equal(c.inputMuted, true, "the others see that we cannot talk");
  assert.equal(c.voiceError, "麦克风打不开，现在只能听（没有找到麦克风）");

  await c.setMute({ input: false }); // still none
  assert.equal(c.voice?.mode, "playback-only");
  assert.equal(c.inputMuted, true);

  there = true;
  await c.setMute({ input: false });
  assert.equal(c.voice?.mode, "full-duplex");
  assert.equal(c.inputMuted, false);
  assert.equal(c.voiceError, null);

  // Muted by hand, it stays muted whatever happens to the microphone.
  await c.setMute({ input: true });
  there = false;
  await c._startVoice();
  there = true;
  await c._startVoice();
  assert.equal(c.voice?.mode, "full-duplex");
  assert.equal(c.inputMuted, true);
});

test("headphones come off: no sound from the loudspeaker, and on again when they are back", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-phones-"));
  const server = new StandIn();
  await server.listen();
  const nativePlayback = { connected: true, configure() {}, getStatus: () => ({}), close: async () => {}, onEvent: null, createPlayback: () => ({ start: async () => {}, enqueue() {}, clear() {}, stop: async () => {} }) };
  const store = new AppStore(path.join(dir, "c.json"));
  const c = new GuiController({ store, nativePlayback, loadAudio: false, appVersion: "test", platform: "android" });
  t.after(async () => { await c.close(); await server.close(); await tidy(dir); });
  c.audioBridge.createCapture = async () => ({ start: async () => {}, stop: async () => {} });
  await connectTo(server).call(c, { nickname: "a", address: "stand.in" });
  c.generation = 1;
  await c.setVoice({ enabled: true });
  const event = async (name) => { nativePlayback.onEvent(name); await new Promise((resolve) => setTimeout(resolve, 60)); };

  await event("unplugged");
  assert.deepEqual([c.outputMuted, c.headphonesOut], [true, true]);
  assert.notEqual(store.data?.last?.deaf, true, "the next start is not silent because of them");
  await event("plugged");
  assert.deepEqual([c.outputMuted, c.headphonesOut], [false, false]);

  await event("unplugged");
  await c.setMute({ output: false }); // "through the loudspeaker, please"
  assert.equal(c.headphonesOut, false);

  await c.setMute({ output: true }); // by hand: headphones change nothing about it
  await event("unplugged");
  await event("plugged");
  assert.equal(c.outputMuted, true);
  await c.setMute({ output: false });

  await c.setVoice({ headsetMute: false });
  await event("unplugged");
  assert.equal(c.outputMuted, false, "switched off");
});
