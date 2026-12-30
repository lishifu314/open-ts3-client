// The codec of a channel: its bitrates, and that our voice follows it.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { Codec } from "@honeybbq/teamspeak";
import { channelCodec, sendingFor } from "../src/channel-codec.mjs";
import { GuiController } from "../src/gui/controller.mjs";
import { OpusDecoder } from "../src/opus/opus.mjs";
import { AppStore, normalizeAppSettings } from "../src/gui/store.mjs";
import { MAX_TS3_VOICE_FRAME_BYTES, OpusVoiceCodec, startVoiceSession } from "../src/voice-client.mjs";
import { StandIn, connectTo } from "../scripts/stand-in.mjs";
import { bandwidth, bitsOf } from "../gui/ui/codec.js";

const RATE = 48_000;

/** 20 ms: `left` and `right` are frequencies, 0 is silence. */
function frame(left, right = null, at = 0) {
  const sides = right === null ? [left] : [left, right];
  const pcm = Buffer.alloc(960 * 2 * sides.length);
  for (let i = 0; i < 960; i += 1) {
    sides.forEach((f, c) => pcm.writeInt16LE(f ? Math.round(9000 * Math.sin((2 * Math.PI * f * (at * 960 + i)) / RATE)) : 0, (i * sides.length + c) * 2));
  }
  return pcm;
}

const level = (pcm, side) => {
  let sum = 0;
  for (let i = side * 2; i < pcm.length; i += 4) sum += pcm.readInt16LE(i) ** 2;
  return Math.sqrt(sum / (pcm.length / 4));
};

test("bitrates and bandwidths are the official ones, in the backend and on the page", () => {
  for (let quality = 0; quality <= 10; quality += 1) {
    for (const music of [false, true]) {
      const got = channelCodec({ codec: music ? Codec.OpusMusic : Codec.OpusVoice, codecQuality: quality });
      assert.deepEqual(got, { music, quality, bitsPerSecond: bitsOf(music, quality) });
    }
  }
  assert.equal(bitsOf(false, 10), 45_056);
  assert.equal(bitsOf(true, 10), 79_200);
  // What the official client shows next to its slider.
  assert.deepEqual([bandwidth(false, 0), bandwidth(false, 10), bandwidth(true, 0), bandwidth(true, 10)], ["2.73", "7.71", "3.08", "11.87"]);
  assert.deepEqual(channelCodec({ codec: Codec.CELTMono, codecQuality: 99 }), { music: false, quality: 10, bitsPerSecond: 45_056 });
  assert.equal(channelCodec(undefined).quality, 6);
});

test("following the channel is never worse than the fixed standard quality", () => {
  const follow = { voiceQuality: "channel", bitrateKbps: 30 };
  assert.deepEqual(sendingFor({ codec: Codec.OpusMusic, codecQuality: 10 }, follow), { music: true, bitsPerSecond: 79_200 });
  assert.deepEqual(sendingFor({ codec: Codec.OpusVoice, codecQuality: 2 }, follow), { music: false, bitsPerSecond: 48_000 });
  assert.deepEqual(sendingFor({ codec: Codec.OpusMusic, codecQuality: 10 }, { voiceQuality: "custom", bitrateKbps: 30 }), { music: true, bitsPerSecond: 30_000 });
});

test("the old default quality becomes the one that follows the channel, once", () => {
  assert.equal(normalizeAppSettings({ voiceQuality: "standard", bitrateKbps: 48 }).voiceQuality, "channel");
  assert.equal(normalizeAppSettings({ voiceQuality: "clear", bitrateKbps: 64 }).voiceQuality, "clear");
  const custom = normalizeAppSettings({ voiceQuality: "custom", bitrateKbps: 30 });
  assert.deepEqual([custom.voiceQuality, custom.bitrateKbps], ["custom", 30]);
  assert.equal(normalizeAppSettings({ ...custom, voiceQuality: "standard" }).voiceQuality, "standard", "chosen after that");
});

test("Opus Music is sent in stereo and fits into a voice packet", () => {
  const codec = new OpusVoiceCodec({ music: true, bitsPerSecond: 96_000 });
  const decoder = new OpusDecoder(2);
  let out;
  let biggest = 0;
  for (let i = 0; i < 25; i += 1) {
    const packet = codec.encode(frame(440, 0, i));
    biggest = Math.max(biggest, packet.length);
    out = Buffer.from(decoder.decode(packet));
  }
  assert.ok(level(out, 0) > 5000 && level(out, 1) < 300, `left ${level(out, 0)}, right ${level(out, 1)}`);
  for (let i = 0; i < 25; i += 1) out = Buffer.from(decoder.decode(codec.encode(frame(440, null, i))));
  assert.ok(Math.abs(level(out, 0) - level(out, 1)) < 60, "a mono microphone is heard on both sides");
  let seed = 1;
  const noise = Buffer.alloc(3840);
  for (let k = 0; k < 40; k += 1) {
    for (let i = 0; i < noise.length; i += 2) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; noise.writeInt16LE((seed % 60000) - 30000, i); }
    biggest = Math.max(biggest, codec.encode(noise).length);
  }
  assert.ok(biggest <= MAX_TS3_VOICE_FRAME_BYTES, `${biggest} bytes`);
  decoder.delete();
  codec.close();
});

test("another codec takes over while somebody talks, and a bitrate without a break", async () => {
  const client = Object.assign(new EventEmitter(), { status: "connected", clientID: 1, sent: [], send: async () => [], sendVoice(data, codec) { this.sent.push([codec, data.length]); return true; } });
  client.on = (event, listener) => { client.addListener(event, listener); return () => client.off(event, listener); };
  let onFrame;
  const session = await startVoiceSession(client, {
    playback: false, transmitMode: "always",
    createCapture: async (options) => { onFrame = options.onFrame; return { start: async () => {}, stop: async () => {}, description: "test" }; },
  });
  onFrame(frame(440));
  assert.equal(session.setSending({ music: false, bitsPerSecond: 28_672 }), true);
  onFrame(frame(440, null, 1));
  assert.deepEqual(client.sent.map(([codec]) => codec), [Codec.OpusVoice, Codec.OpusVoice]);
  assert.equal(session.setSending({ music: true, bitsPerSecond: 79_200 }), true);
  assert.equal(session.setSending({ music: true, bitsPerSecond: 79_200 }), false);
  onFrame(frame(440, 660, 2));
  assert.deepEqual(client.sent.slice(2).map(([codec, size]) => [codec, size > 0]), [[Codec.OpusVoice, false], [Codec.OpusMusic, true]], "the old stream is closed first");
  assert.deepEqual([session.getStats().codec, session.getStats().bitrateKbps], ["Opus Music", 79.2]);
  await session.stop();
});

test("the controller follows the channel: moving, and somebody changing it", async (t) => {
  const server = new StandIn({ admin: true });
  await server.listen();
  server.channels.set(2n, { id: 2n, parentID: 0n, order: 1n, name: "听歌", codec: Codec.OpusMusic, codecQuality: 10 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-codec-"));
  const c = new GuiController({ store: new AppStore(path.join(dir, "a.json")), loadAudio: false, appVersion: "test", platform: "test" });
  t.after(async () => { await c.close(); await server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  c.connect = connectTo(server);
  await c.connect({ nickname: "a", address: "stand.in" });
  const set = [];
  c.voice = { setSending: (s) => { set.push(s); return true; }, getStats: () => ({}), stop: async () => {}, setTransmitMode() {} };
  await c._refreshSnapshot();
  assert.deepEqual(set.at(-1), { music: false, bitsPerSecond: 48_000 });
  assert.equal(c.getState().browserAudio.config.captureChannels, 1);

  await c.joinChannel(2);
  await c._refreshSnapshot();
  assert.deepEqual(set.at(-1), { music: true, bitsPerSecond: 79_200 });
  assert.equal(c.getState().browserAudio.config.captureChannels, 2, "the microphone opens in stereo");
  assert.deepEqual(c.getState().channels.map((ch) => [ch.music, ch.quality]), [[false, 6], [true, 10]]);

  await c.action("channel-edit", { channelID: 2, quality: 7 });
  await c._refreshSnapshot();
  assert.deepEqual(set.at(-1), { music: true, bitsPerSecond: 57_600 });
  await c.setVoice({ voiceQuality: "economy" });
  assert.deepEqual(set.at(-1), { music: true, bitsPerSecond: 24_000 }, "a fixed bitrate, still in the channel's codec");
});

test("the capture worklet keeps left and right apart when it is asked to", () => {
  const classes = {};
  const posted = [];
  const scope = vm.createContext({
    sampleRate: 48000, currentTime: 0, ArrayBuffer, Int16Array, Float32Array, Math, Number,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (m) => posted.push(new Int16Array(m)) }; } },
    registerProcessor: (name, cls) => { classes[name] = cls; },
  });
  vm.runInContext(fs.readFileSync(new URL("../gui/audio-worklet.js", import.meta.url), "utf8"), scope);
  const input = [new Float32Array(960).fill(0.5), new Float32Array(960).fill(-0.25)];
  new classes["ots3-capture"]({ processorOptions: { channels: 2 } }).process([input]);
  new classes["ots3-capture"]({}).process([input]);
  assert.deepEqual([posted[0].length, posted[0][0], posted[0][1]], [1920, 16384, -8192]);
  assert.deepEqual([posted[1].length, posted[1][0]], [960, 4096]);
});
