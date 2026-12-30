import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AppStore, normalizeAppSettings } from "../src/gui/store.mjs";
import { GuiController } from "../src/gui/controller.mjs";
import { SoundBox, describe, fileName, levelled, makeSound } from "../src/gui/sounds.mjs";
import { decodeOgg, encodeOgg } from "../src/opus/ogg.mjs";
import { OpusDecoder } from "../src/opus/opus.mjs";
import { VoiceSession } from "../src/voice-client.mjs";
import { StandIn, connectTo } from "../scripts/stand-in.mjs";
import { SOUNDS } from "../gui/ui/sound-names.js";

const tone = (seconds, { channels = 2, f = 440, level = 0.3 } = {}) => {
  const n = Math.round(seconds * 48_000);
  const pcm = Buffer.alloc(n * 2 * channels);
  for (let i = 0; i < n; i += 1) for (let c = 0; c < channels; c += 1) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * f * i) / 48_000) * level * 32767), (i * channels + c) * 2);
  return pcm;
};
const rms = (pcm) => { let sum = 0; for (let i = 0; i < pcm.length; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2; return Math.sqrt(sum / (pcm.length / 2)); };
/** How much of the sound is at this frequency, 0 to about 0.7. */
const at = (pcm, f, channels = 1) => { let [a, b] = [0, 0]; const n = pcm.length / 2 / channels; for (let i = 0; i < n; i += 1) { const v = pcm.readInt16LE(i * channels * 2) / 32768; a += v * Math.cos((2 * Math.PI * f * i) / 48_000); b += v * Math.sin((2 * Math.PI * f * i) / 48_000); } return (Math.hypot(a, b) / n) * Math.SQRT2; };

test("a sound goes into an Ogg file and comes out as long and as loud", () => {
  for (const channels of [1, 2]) {
    const pcm = tone(1.234, { channels });
    const file = encodeOgg(pcm, channels);
    assert.equal(file.toString("latin1", 0, 4), "OggS");
    assert.ok(file.length < 40_000);
    const back = decodeOgg(file);
    assert.equal(back.length / 4, pcm.length / 2 / channels);
    assert.ok(Math.abs(rms(back) - rms(pcm)) < 0.02);
  }
  assert.throws(() => decodeOgg(Buffer.from("RIFF, and not what we want at all")), /不是/);
  assert.throws(() => decodeOgg(encodeOgg(tone(2), 2).subarray(0, 900)), /不完整|不是/);
  assert.throws(() => decodeOgg(encodeOgg(tone(3), 2), { maxSeconds: 2 }), /太长/);
});

test("the name of a file tells its name, sign and length", () => {
  const file = fileName({ hash: "0123456789abcdef", ms: 2345.6, sign: "❄️", name: " 笑/死:我了  " });
  assert.equal(file, "sound-0123456789abcdef-2346-2744_fe0f-笑 死 我了.opus");
  assert.deepEqual(describe(file), { file, hash: "0123456789abcdef", ms: 2346, sign: "❄️", name: "笑 死 我了" });
  assert.equal(describe(fileName({ hash: "0123456789abcdef", ms: 5, sign: "", name: "" })).name, "没名字");
  for (const bad of ["x.opus", "sound-1-2-3.opus", "sound-0123456789abcdef-10--../../a.opus", "sound-0123456789abcdef-10--a.mp3"]) assert.equal(describe(bad), null, bad);
  assert.equal(describe("sound-0123456789abcdef-10-41_110000-a.opus").sign, "", "only signs, no letters and nothing impossible");
});

test("quiet and loud sounds come out alike, and silence is refused", () => {
  const [a, b] = [0.02, 0.9].map((level) => rms(levelled(tone(1, { level }), 2)));
  assert.ok(Math.abs(a - b) < 0.02, `${a} ${b}`);
  assert.throws(() => levelled(Buffer.alloc(96_000), 2), /没有声音/);
  assert.throws(() => makeSound(tone(0.01), 2, { name: "x" }), /太短/);
  assert.throws(() => makeSound(tone(16), 2, { name: "x" }), /太长/);
});

test("the sounds that come with the program are there and play", () => {
  for (const [name] of SOUNDS) {
    const pcm = decodeOgg(fs.readFileSync(new URL(`../gui/sounds/${name}.opus`, import.meta.url)), { maxSeconds: 5 });
    assert.ok(pcm.length > 48_000 * 4 * 0.5 && rms(pcm) > 0.03, name);
  }
});

/** A session that records what it sends and plays. */
async function session(t, options = {}) {
  const sent = [];
  const played = [];
  const presence = [];
  let mic = null;
  let tick = null;
  const client = {
    status: "connected", clientID: 1, on: () => () => {},
    sendVoice: (packet) => sent.push(packet), sendWhisper: (packet) => sent.push(packet),
    send: async ({ params }) => { presence.push(params.find(([name]) => name === "client_input_muted")?.[1]); return []; },
  };
  const s = new VoiceSession(client, {
    transmitMode: "ptt", playbackChannels: 2,
    createCapture: options.mic === false ? async () => ({ start: async () => {}, stop: async () => {} }) : async ({ onFrame }) => { mic = onFrame; return { start: async () => {}, stop: async () => {} }; },
    createPlayback: () => ({ start: async () => {}, stop: async () => {}, enqueue: (pcm) => played.push(pcm), clear() {} }),
    playoutClock: { start: (fn) => { tick = fn; }, stop() {} },
    ...options.session,
  });
  t.after(() => s.stop());
  await s.start().catch((error) => { throw error; });
  return { s, sent, played, presence, mic: (pcm) => mic(pcm), tick: () => tick(), hear: () => { const d = new OpusDecoder(1); const out = Buffer.concat(sent.filter((p) => p.length).map((p) => d.decode(p))); d.delete(); return out; } };
}

const silence = Buffer.alloc(1920);

test("a sound goes out while we are silent, we hear it too, and the stream ends", async (t) => {
  const x = await session(t);
  let ended = 0;
  await x.s.playClip(tone(0.5, { f: 1000 }), { onEnd: () => { ended += 1; } });
  for (let i = 0; i < 30; i += 1) { x.mic(silence); x.tick(); }
  assert.equal(x.sent.filter((p) => p.length).length, 25);
  assert.equal(x.sent.at(-1).length, 0, "tells that it is over");
  assert.ok(at(x.hear().subarray(9600), 1000) > 0.15);
  assert.equal(ended, 1);
  assert.ok(x.played.length >= 25 && at(Buffer.concat(x.played), 1000, 2) > 0.15);
});

test("our voice goes along with it", async (t) => {
  const x = await session(t, { session: { transmitMode: "always" } });
  await x.s.playClip(tone(0.6, { f: 1000, level: 0.2 }));
  const voice = tone(0.6, { f: 300, channels: 1, level: 0.2 });
  for (let i = 0; i < 30; i += 1) x.mic(voice.subarray(i * 1920, (i + 1) * 1920));
  const heard = x.hear().subarray(9600);
  assert.ok(at(heard, 1000) > 0.08 && at(heard, 300) > 0.08, `${at(heard, 1000)} ${at(heard, 300)}`);
});

test("muted: the sound goes out, the microphone does not", async (t) => {
  const x = await session(t, { session: { transmitMode: "always" } });
  await x.s.setInputMuted(true);
  await x.s.playClip(tone(0.6, { f: 1000, level: 0.2 }));
  const voice = tone(1, { f: 300, channels: 1, level: 0.3 });
  for (let i = 0; i < 40; i += 1) x.mic(voice.subarray(i * 1920, (i + 1) * 1920));
  assert.equal(x.sent.filter((p) => p.length).length, 30);
  const heard = x.hear().subarray(9600);
  assert.ok(at(heard, 1000) > 0.08 && at(heard, 300) < 0.01);
  assert.deepEqual(x.presence.slice(-3), [true, false, true], "the others are told for as long as it takes");
  assert.equal(x.sent.at(-1).length, 0);
});

test("another sound takes its place, and it can be stopped", async (t) => {
  const x = await session(t);
  const ended = [];
  await x.s.playClip(tone(1, { f: 500 }), { onEnd: () => ended.push("a") });
  for (let i = 0; i < 5; i += 1) x.mic(silence);
  await x.s.playClip(tone(1, { f: 900 }), { onEnd: () => ended.push("b") });
  assert.deepEqual(ended, ["a"]);
  for (let i = 0; i < 5; i += 1) x.mic(silence);
  x.s.stopClip();
  const count = x.sent.filter((p) => p.length).length;
  for (let i = 0; i < 5; i += 1) x.mic(silence);
  assert.equal(count, 10);
  assert.equal(x.sent.filter((p) => p.length).length, 10);
  assert.deepEqual(ended, ["a", "b"]);
});

test("the box on this device", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-sounds-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new SoundBox(path.join(dir, "sounds"));
  assert.deepEqual(box.list(), []);
  const { file, data } = makeSound(tone(0.3), 2, { sign: "🎉", name: "耶" });
  assert.deepEqual(box.add(file, data), { already: false });
  assert.deepEqual(box.add(file, data), { already: true });
  assert.equal(box.list()[0].name, "耶");
  assert.ok(box.read(file).equals(data));
  const to = fileName({ ...describe(file), name: "好耶" });
  box.rename(file, to);
  assert.equal(box.list()[0].name, "好耶");
  for (const bad of ["../config.json", "x", "sound-0123456789abcdef-10--a/../../b.opus"]) { assert.throws(() => box.read(bad)); assert.throws(() => box.remove(bad)); }
  box.remove(to);
  assert.deepEqual(box.list(), []);
});

for (const ts6 of [true, false]) test(`the collection of a TeamSpeak ${ts6 ? 6 : 3} server`, async (t) => {
  const server = new StandIn({ ts6, admin: true });
  await server.listen();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-shared-sounds-"));
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).startsWith("http://127.0.0.1") ? real(url, init) : server.fetch(url, init));
  t.after(async () => { globalThis.fetch = real; await server.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  const join = async (nickname) => {
    const c = new GuiController({ store: new AppStore(path.join(dir, nickname, "config.json")), loadAudio: false, appVersion: "test", platform: "test" });
    t.after(() => c.close());
    c._songSiteUrl = () => "";
    await connectTo(server).call(c, { nickname, address: "stand.in" });
    return c;
  };
  const a = await join("甲");
  const b = await join("乙");
  assert.deepEqual((await a.action("server-sounds")).sounds, []);
  const { file, data } = makeSound(tone(0.4), 2, { sign: "🐔", name: "咯咯哒" });
  a.sounds.add(file, data);
  assert.equal((await a.action("sound-share", { file })).already, false);
  assert.equal((await b.action("sound-share", { file }).catch(() => ({ already: "not his" }))).already, "not his");
  const [there] = (await b.action("server-sounds")).sounds;
  assert.deepEqual([there.name, there.sign, there.ms], ["咯咯哒", "🐔", 400]);
  await b.action("sound-keep", { file: there.file });
  assert.ok(b.sounds.read(there.file).equals(data));
  assert.equal((await b.action("sound-share", { file: there.file })).already, true);
  const renamed = await b.action("sound-rename", { from: "server", file: there.file, name: "打鸣" });
  assert.equal((await a.action("server-sounds")).sounds[0].name, "打鸣");
  await assert.rejects(a.action("sound-play", { from: "server", file: renamed.file }), /先打开语音/);
  await a.action("sound-remove", { from: "server", file: renamed.file });
  assert.deepEqual((await b.action("server-sounds")).sounds, []);
  await assert.rejects(a.action("sound-remove", { from: "server", file: "../x" }), /没有这个音效/);
});

test("keys of sounds: only sounds have them", () => {
  const { soundKeys } = normalizeAppSettings({ soundKeys: { "mine/a.opus": "Ctrl+1", "server/b": "F7", "other/c": "F8", "mine/../x": "F9", "built-in/drum": "" } });
  assert.deepEqual(soundKeys, { "mine/a.opus": "Ctrl+1", "server/b": "F7" });
  assert.deepEqual(normalizeAppSettings({ soundKeys: [1] }).soundKeys, {});
});
