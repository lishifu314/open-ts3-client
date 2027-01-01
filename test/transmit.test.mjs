// Who hears the microphone, and when: whisper, push-to-talk, own volumes.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { AUDIO_FRAME_SAMPLES, startVoiceSession } from "../src/index.mjs";
import { VoiceMixer, createManualClock } from "../src/jitter.mjs";

const loud = () => {
  const pcm = Buffer.alloc(AUDIO_FRAME_SAMPLES * 2);
  for (let i = 0; i < AUDIO_FRAME_SAMPLES; i += 1) pcm.writeInt16LE(Math.round(Math.sin(i / 17) * 8000), i * 2);
  return pcm;
};
const silent = () => Buffer.alloc(AUDIO_FRAME_SAMPLES * 2);

class FakeClient extends EventEmitter {
  status = "connected";
  clientID = 1;
  out = [];
  on(event, listener) { super.on(event, listener); return () => this.off(event, listener); }
  async send() { return []; }
  sendVoice(data) { this.out.push(["channel", data.length]); }
  sendWhisper(data, targets) { this.out.push(["whisper", data.length, targets]); }
}

async function session(options = {}) {
  const client = new FakeClient();
  let mic;
  const activity = [];
  const s = await startVoiceSession(client, {
    playback: false,
    onActivity: (a) => activity.push(a),
    createCapture: async ({ onFrame }) => { mic = onFrame; return { description: "fake", async start() {}, async stop() {} }; },
    ...options,
  });
  return { client, s, mic: (pcm) => mic(pcm), activity };
}

test("whisper goes to its targets only, and both streams get an end marker", async () => {
  const { client, s, mic, activity } = await session();
  mic(loud());
  s.setWhisper({ clientIDs: [7], channelIDs: [9] });
  mic(silent()); // the button is held: also quiet frames are sent
  s.setWhisper(null);
  mic(loud());
  assert.deepEqual(client.out.map(([to, bytes]) => [to, bytes > 0]), [
    ["channel", true], ["channel", false], ["whisper", true], ["whisper", false], ["channel", true],
  ]);
  assert.deepEqual(client.out[2][2], { clients: [7], channels: [9n] });
  assert.equal(activity.filter((a) => a.direction === "tx").length, 2, "whispering is not shown as talking in the channel");
  await s.stop();
});

test("push-to-talk sends only while held, whatever the level", async () => {
  const { client, s, mic } = await session({ transmitMode: "ptt" });
  mic(loud());
  assert.equal(client.out.length, 0);
  s.setPushToTalk(true);
  mic(silent());
  s.setPushToTalk(false);
  mic(loud());
  mic(loud());
  assert.deepEqual(client.out.map(([, bytes]) => bytes > 0), [true, false]);
  s.setTransmitMode("always");
  mic(silent());
  assert.equal(client.out.at(-1)[1] > 0, true);
  await s.stop();
});

test("muting ends a whisper", async () => {
  const { client, s, mic } = await session();
  s.setWhisper({ clientIDs: [7] });
  mic(loud());
  await s.setInputMuted(true);
  await s.setInputMuted(false);
  mic(loud());
  assert.equal(client.out.at(-1)[0], "channel");
  await s.stop();
});

test("mixer: one person's volume changes, the others keep theirs, no wrap-around", () => {
  const decoder = (value) => ({ decode: () => { const b = Buffer.alloc(1920); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(value, i); return b; }, delete() {} });
  const values = [10000, 10000];
  const mixer = new VoiceMixer({ createDecoder: () => decoder(values.shift()), options: { channels: 1 } });
  mixer.setGains(new Map([[5, 0.5]]));
  for (let seq = 0; seq < 6; seq += 1) {
    mixer.push("a", { seq, clientID: 5, receivedAt: seq * 20, data: Buffer.from([1]) });
    mixer.push("b", { seq, clientID: 6, receivedAt: seq * 20, whisper: true, data: Buffer.from([1]) });
  }
  const both = () => { for (let i = 0; i < 10; i += 1) { const out = mixer.tick(); if (out.real === 2) return out; } return null; };
  const first = both();
  assert.equal(first.pcm.readInt16LE(960), 15000);
  assert.deepEqual(first.whispers, [6]);
  mixer.setGains(new Map([[5, 2], [6, 2]]));
  const loud = both().pcm.readInt16LE(960);
  assert.ok(loud > 31_000 && loud <= 32_000, `turned down as a whole, not cut off: ${loud}`);
  mixer.close();
});
