import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GuiController } from "../src/gui/controller.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { StandIn, connectTo } from "../scripts/stand-in.mjs";

test("without a microphone one still hears the others, and talks as soon as there is one", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-listen-"));
  const server = new StandIn();
  await server.listen();
  const c = new GuiController({ store: new AppStore(path.join(dir, "c.json")), loadAudio: false, appVersion: "test", platform: "test" });
  t.after(async () => { await c.close(); server.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });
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
