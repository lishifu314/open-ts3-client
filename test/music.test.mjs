import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore, DEFAULT_MUSIC_URL, normalizeAppSettings, normalizeMusicUrl } from "../src/gui/store.mjs";

test("song-request address: https only, bare host names allowed, empty turns it off", () => {
  assert.equal(normalizeMusicUrl("https://music.example/"), "https://music.example/");
  assert.equal(normalizeMusicUrl(" music.example/room "), "https://music.example/room");
  assert.equal(normalizeMusicUrl("music.example:8443"), "https://music.example:8443/");
  assert.equal(normalizeMusicUrl(""), "");
  for (const bad of ["http://music.example", "javascript:alert(1)", "file:///c:/x", "https://user:pw@music.example"]) {
    assert.throws(() => normalizeMusicUrl(bad), /点歌站网址/, bad);
  }
});

test("saved settings: old configs get the default, a bad value does not break startup", () => {
  assert.equal(normalizeAppSettings({}).musicUrl, DEFAULT_MUSIC_URL);
  assert.equal(normalizeAppSettings({ musicUrl: "" }).musicUrl, "");
  assert.equal(normalizeAppSettings({ musicUrl: "javascript:alert(1)" }).musicUrl, DEFAULT_MUSIC_URL);
});

test("POST /api/music-url saves the address and keeps the other settings", async () => {
  const file = path.join(os.tmpdir(), `ots3-music-${process.pid}.json`);
  const controller = new GuiController({ store: new AppStore(file), loadAudio: false });
  const server = await createGuiServer({ controller, port: 0 });
  const post = async (url) => {
    const res = await fetch(`${server.url}/api/music-url`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await controller.setVoice({ volume: 55 });
    const saved = await post("https://music.example/");
    assert.equal(saved.body.state.settings.musicUrl, "https://music.example/");
    assert.equal(saved.body.state.settings.volume, 55);
    assert.equal(new AppStore(file).load().settings.musicUrl, "https://music.example/");
    const bad = await post("http://music.example/");
    assert.equal(bad.status, 400);
    assert.equal(controller.settings.musicUrl, "https://music.example/");
  } finally {
    await server.close();
    await controller.close();
    fs.rmSync(file, { force: true });
  }
});
