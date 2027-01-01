import test from "node:test";
import assert from "node:assert/strict";

import { AUDIO_FRAME_BYTES } from "../src/audio.mjs";
import { VoiceMixer } from "../src/jitter.mjs";
import { Mixdown } from "../src/mixdown.mjs";

/** A stereo frame: frame number `k` of a tone. */
function tone(k, hz, loud, right = loud) {
  const b = Buffer.alloc(AUDIO_FRAME_BYTES * 2);
  for (let i = 0; i < 960; i += 1) {
    const v = Math.sin((2 * Math.PI * hz * (k * 960 + i)) / 48000);
    b.writeInt16LE(Math.round(v * loud), i * 4);
    b.writeInt16LE(Math.round(v * right), i * 4 + 2);
  }
  return b;
}
const values = (pcm) => new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
const peak = (pcm) => values(pcm).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test("one voice alone passes unchanged, nobody is null", () => {
  const m = new Mixdown();
  const a = tone(0, 440, 32_767);
  assert.deepEqual(m.mix([{ pcm: a }], 2), a);
  assert.equal(m.mix([], 2), null);
  assert.equal(m.held, 0);
});

test("two that fit are simply added", () => {
  const a = tone(0, 440, 9000); const b = tone(0, 300, 9000);
  const out = values(new Mixdown().mix([{ pcm: a }, { pcm: b }], 2));
  const x = values(a); const y = values(b);
  for (let i = 0; i < out.length; i += 1) assert.ok(Math.abs(out[i] - x[i] - y[i]) <= 1);
});

test("too loud together: turned down, never cut off, and the shape stays", () => {
  const m = new Mixdown();
  let cut = 0;
  for (let k = 0; k < 100; k += 1) {
    const a = tone(k, 220, 30_000); const b = tone(k, 331, 12_000);
    const out = values(m.mix([{ pcm: a }, { pcm: b }], 2));
    for (let i = 0; i < out.length; i += 1) if (Math.abs(out[i]) >= 32_700) cut += 1;
    if (k > 20) {
      // Within a frame the volume hardly moves: what comes out is the sum at one volume.
      const sum = Float64Array.from(values(a), (v, i) => v + values(b)[i]);
      let xy = 0; let xx = 0; let yy = 0;
      for (let i = 0; i < out.length; i += 1) { xy += sum[i] * out[i]; xx += sum[i] ** 2; yy += out[i] ** 2; }
      assert.ok(xy / Math.sqrt(xx * yy) > 0.998, `frame ${k}`);
    }
  }
  assert.equal(cut, 0);
  assert.ok(m.held > 50);
  // And alone again it is as loud as before, soon.
  let last = null;
  for (let k = 0; k < 60; k += 1) last = m.mix([{ pcm: tone(k, 220, 30_000) }], 2);
  assert.ok(peak(last) > 29_500);
});

test("no jumps where the volume changes", () => {
  const m = new Mixdown();
  let before = 0; let most = 0;
  for (let k = 0; k < 40; k += 1) {
    const parts = [{ pcm: tone(k, 200, 20_000) }];
    if (k % 8 > 3) parts.push({ pcm: tone(k, 200, 20_000) });
    const out = values(m.mix(parts, 2));
    for (let i = 0; i < out.length; i += 2) { if (i || k % 4) most = Math.max(most, Math.abs(out[i] - before)); before = out[i]; }
  }
  assert.ok(most < 2600, `steepest step ${most}; the tone itself has ${Math.round((40_000 * 2 * Math.PI * 200) / 48_000)}`);
});

/** One song and one person; the decoders give what they are told. */
function room(duck) {
  const loud = { song: 8000, voice: 0 };
  const names = ["song", "voice"];
  const mixer = new VoiceMixer({ options: { channels: 2, minTargetFrames: 1 }, createDecoder: () => {
    const name = names.shift(); let k = 0;
    return { decode: () => tone(k++, name === "song" ? 440 : 150, name === "song" ? loud.song : loud.voice, name === "song" ? loud.song : 0), conceal: () => tone(0, 440, 0), delete() {} };
  } });
  mixer.duck = duck;
  let seq = 0;
  /** `frames` ticks; the peak of the right channel, where only the song is. */
  const run = (frames, voice) => {
    loud.voice = voice ?? 0;
    let right = 0;
    for (let i = 0; i < frames; i += 1, seq += 1) {
      mixer.push("song", { seq, clientID: 1, receivedAt: seq * 20, data: Buffer.from([1]) });
      if (voice !== undefined) mixer.push("voice", { seq, clientID: 2, receivedAt: seq * 20, data: Buffer.from([1]) });
      const { pcm } = mixer.tick();
      if (pcm && i === frames - 1) right = values(pcm).reduce((m, v, n) => (n % 2 ? Math.max(m, Math.abs(v)) : m), 0);
    }
    return right;
  };
  return { run, mixer };
}

test("with the setting on a song steps back while somebody talks, and comes back", () => {
  const { run } = room(true);
  assert.ok(run(400) > 7900, "alone it is as loud as ever");
  const under = run(12, 6000);
  assert.ok(under < 2800 && under > 2300, `under the words: ${under}`);
  assert.ok(run(25, 0) < 2800, "a breath between the words does not bring it back");
  assert.ok(run(80, 0) > 7900, "after the last word it is back");
});

test("with the setting off a song stays as it is", () => {
  const { run } = room(false);
  run(400);
  assert.ok(run(12, 6000) > 7900);
});
