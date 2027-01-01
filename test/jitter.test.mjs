import assert from "node:assert/strict";
import dgram from "node:dgram";
import test from "node:test";

import { AUDIO_FRAME_BYTES, AUDIO_FRAME_SAMPLES } from "../src/audio.mjs";
import { hasFec } from "../src/opus/opus.mjs";
import { OpusVoiceCodec } from "../src/voice-client.mjs";
import {
  SpeakerStream,
  VoiceMixer,
  createManualClock,
  createIntervalClock,
  emptyJitterStats,
  lateness,
  seqDiff,
} from "../src/jitter.mjs";

/**
 * Deterministic stand-in for an Opus decoder: a "packet" is a TOC byte and a
 * frame id; decoding fills a PCM frame with that id, concealing one with -1.
 */
function fakeDecoder() {
  return {
    deleted: false,
    plcCalls: 0,
    fill(value) {
      const out = Buffer.alloc(AUDIO_FRAME_BYTES);
      for (let i = 0; i < out.length; i += 2) out.writeInt16LE(value, i);
      return out;
    },
    decode(buf) { return this.fill(buf[1]); },
    conceal(frame) { assert.equal(frame, AUDIO_FRAME_SAMPLES); this.plcCalls += 1; return this.fill(-1); },
    delete() { this.deleted = true; },
  };
}

const pkt = (id) => Buffer.from([0x78, id]);
// Read the end of the frame: its first 5 ms may be cross-faded from concealment.
const idOf = (pcm) => pcm.readInt16LE(pcm.length - 2);

function stream(options = {}) {
  const stats = emptyJitterStats();
  const s = new SpeakerStream({ clientID: 9, decoder: fakeDecoder(), stats, options: { minTargetFrames: 2, ...options } });
  return { s, stats };
}

/** Pull n slots and describe each: frame id, "plc", or null. */
function drain(s, n) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const r = s.pull();
    out.push(r === null ? null : r.real ? idOf(r.pcm) : "plc");
  }
  return out;
}

test("seqDiff handles u16 wraparound", () => {
  assert.equal(seqDiff(5, 3), 2);
  assert.equal(seqDiff(3, 5), -2);
  assert.equal(seqDiff(0, 65535), 1);
  assert.equal(seqDiff(65535, 0), -1);
  assert.equal(seqDiff(10, 65530), 16);
});

test("in-order frames prebuffer to the target, then play once each, and end on the marker", () => {
  const { s, stats } = stream();
  for (let i = 0; i < 4; i += 1) s.push({ seq: 100 + i, data: pkt(i + 1), receivedAt: i * 20 });
  s.push({ seq: 104, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 7), [1, 2, 3, 4, null, null, null]);
  assert.equal(s.state, "idle");
  assert.equal(stats.decoded, 4);
  assert.equal(stats.lost, 0);
  assert.equal(stats.concealed, 0);
});

test("prebuffering waits for target depth before the first frame", () => {
  const { s } = stream({ minTargetFrames: 3 });
  s.push({ seq: 1, data: pkt(1), receivedAt: 0 });
  assert.equal(s.pull(), null, "one frame of three buffered: keep waiting");
  s.push({ seq: 2, data: pkt(2), receivedAt: 20 });
  s.push({ seq: 3, data: pkt(3), receivedAt: 40 });
  assert.deepEqual(drain(s, 3), [1, 2, 3]);
});

test("reordered frames are put back in sequence order", () => {
  const { s, stats } = stream();
  s.push({ seq: 1, data: pkt(1), receivedAt: 0 });
  s.push({ seq: 3, data: pkt(3), receivedAt: 20 });
  s.push({ seq: 2, data: pkt(2), receivedAt: 25 });
  s.push({ seq: 4, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 4), [1, 2, 3, null]);
  assert.equal(stats.reordered, 1);
  assert.equal(stats.lost, 0);
});

test("with a shallow buffer a gap waits one slot, so a reordered frame still plays", () => {
  const { s, stats } = stream({ minTargetFrames: 2 });
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 2, data: pkt(2) });
  assert.deepEqual(drain(s, 2), [1, 2]);
  s.push({ seq: 4, data: pkt(4) }); // 4 overtakes 3 in the network
  assert.deepEqual(drain(s, 1), ["plc"], "depth 1 < target 2: wait instead of skipping 3");
  assert.equal(s.push({ seq: 3, data: pkt(3) }), "ok");
  s.push({ seq: 5, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 3), [3, 4, null]);
  assert.equal(stats.reordered, 1);
  assert.equal(stats.lost, 0);
});

test("a gap that stays empty for the extra slot is declared lost", () => {
  const { s, stats } = stream({ minTargetFrames: 2 });
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 2, data: pkt(2) });
  drain(s, 2);
  s.push({ seq: 4, data: pkt(4) });
  assert.deepEqual(drain(s, 3), ["plc", "plc", 4], "one wait slot, then frame 3 is concealed as lost");
  assert.equal(stats.lost, 1);
  assert.equal(s.push({ seq: 3, data: pkt(3) }), "late");
});

test("duplicates are dropped and counted", () => {
  const { s, stats } = stream();
  s.push({ seq: 1, data: pkt(1) });
  assert.equal(s.push({ seq: 1, data: pkt(1) }), "duplicate");
  s.push({ seq: 2, data: pkt(2) });
  assert.equal(s.push({ seq: 2, data: pkt(9) }), "duplicate");
  s.push({ seq: 3, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 3), [1, 2, null]);
  assert.equal(stats.duplicate, 2);
});

test("a missing frame is concealed with Opus PLC and a late arrival is discarded", () => {
  const { s, stats } = stream();
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 3, data: pkt(3) });
  s.push({ seq: 4, data: pkt(4) });
  assert.deepEqual(drain(s, 2), [1, "plc"]);
  assert.equal(s.push({ seq: 2, data: pkt(2) }), "late");
  assert.deepEqual(drain(s, 2), [3, 4]);
  assert.equal(stats.lost, 1);
  assert.equal(stats.concealed, 1);
  assert.equal(stats.late, 1);
});

test("a delay spike stretches with PLC and still plays the late frames", () => {
  const { s, stats } = stream();
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 2, data: pkt(2) });
  assert.deepEqual(drain(s, 2), [1, 2]);
  // Frames 3 and 4 are held up in the network for 40 ms...
  assert.deepEqual(drain(s, 2), ["plc", "plc"]);
  // ...then arrive together: nothing is thrown away.
  assert.equal(s.push({ seq: 3, data: pkt(3) }), "ok");
  assert.equal(s.push({ seq: 4, data: pkt(4) }), "ok");
  s.push({ seq: 5, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 3), [3, 4, null]);
  assert.equal(stats.stretched, 2);
  assert.equal(stats.lost, 0);
  assert.equal(stats.late, 0);
});

test("consecutive lost frames are each concealed for exactly one frame", () => {
  const { s, stats } = stream();
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 5, data: pkt(5) });
  assert.deepEqual(drain(s, 5), [1, "plc", "plc", "plc", 5]);
  assert.equal(s.decoder.plcCalls + stats.stretched, 3);
  assert.equal(stats.concealed, 3);
});

test("a long pause without an end marker conceals briefly, then closes the stream", () => {
  const { s, stats } = stream({ maxConcealFrames: 2 });
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 2, data: pkt(2) });
  assert.deepEqual(drain(s, 6), [1, 2, "plc", "plc", null, null]);
  assert.equal(stats.underruns, 1);
  assert.equal(s.state, "idle");
  // The speaker resumes later: a fresh talk spurt starts at the new sequence.
  s.push({ seq: 40, data: pkt(40) });
  s.push({ seq: 41, data: pkt(41) });
  assert.deepEqual(drain(s, 2), [40, 41]);
});

test("a big sequence jump is skipped after a short fade instead of being filled in", () => {
  const { s, stats } = stream();
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 2, data: pkt(2) });
  assert.equal(s.push({ seq: 20, data: pkt(7) }), "ok", "a jump within the 50-frame window is a gap, not a new spurt");
  const { s: s2, stats: st2 } = stream();
  s2.push({ seq: 1, data: pkt(1) });
  assert.equal(s2.push({ seq: 1000, data: pkt(8) }), "resync");
  assert.equal(st2.resyncs, 1);
  assert.equal(st2.lost, 0);
  assert.ok(stats.lost === 0);
  s2.push({ seq: 1001, data: pkt(9) });
  assert.deepEqual(drain(s2, 8), [1, "plc", "plc", "plc", "plc", "plc", 8, 9], "what was there is played first");
  assert.equal(st2.lost, 998);
});

test("latency is bounded: of a burst of more than 2 s the oldest frames are dropped", () => {
  const { s, stats } = stream({ minTargetFrames: 2 });
  for (let i = 0; i < 105; i += 1) s.push({ seq: i, data: pkt(i), receivedAt: i * 20 });
  assert.equal(s.depth, 102);
  assert.equal(stats.overflowDropped, 3);
  assert.equal(drain(s, 1)[0], 3, "playback resumes from the oldest kept frame");
});

test("a buffer left deep by a burst shrinks by merging frames, without dropping any", () => {
  const { s, stats } = stream({ minTargetFrames: 2 });
  let seq = 0;
  for (; seq < 12; seq += 1) s.push({ seq, data: pkt(5), receivedAt: seq * 20 });
  for (let i = 0; i < 200; i += 1) {
    s.pull();
    s.push({ seq, data: pkt(5), receivedAt: seq * 20 });
    seq += 1;
  }
  assert.ok(s.depth <= s.target + 2, `depth ${s.depth}, target ${s.target}`);
  assert.ok(stats.accelerated >= 7);
  assert.equal(stats.overflowDropped, 0);
  assert.equal(stats.lost, 0);
});

test("a network stall longer than the concealment raises the target for what follows", () => {
  const { s, stats } = stream({ minTargetFrames: 2 });
  // 100 frames at 20 ms, where every 25th packet and the four after it come 160 ms late together.
  const arrive = (i) => (i % 25 < 8 && i >= 25 ? Math.max(i * 20, (i - (i % 25)) * 20 + 160) : i * 20);
  let k = 0;
  for (let t = 0; t < 4000; t += 20) {
    while (k < 200 && arrive(k) <= t) { s.push({ seq: k, data: pkt(1), receivedAt: arrive(k) }, t); k += 1; }
    s.pull();
  }
  assert.ok(s.target >= 7, `target ${s.target}`);
  const before = stats.concealed;
  for (let t = 4000; t < 8000; t += 20) {
    while (k < 400 && arrive(k) <= t) { s.push({ seq: k, data: pkt(1), receivedAt: arrive(k) }, t); k += 1; }
    s.pull();
  }
  assert.equal(stats.concealed, before, "once learned, the same stalls are inaudible");
});

test("sequence numbers wrap from 65535 to 0 without loss", () => {
  const { s, stats } = stream();
  s.push({ seq: 65534, data: pkt(1) });
  s.push({ seq: 65535, data: pkt(2) });
  s.push({ seq: 0, data: pkt(3) });
  s.push({ seq: 1, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 4), [1, 2, 3, null]);
  assert.equal(stats.lost, 0);
});

test("high arrival jitter raises the next talk spurt's buffer target", () => {
  const { s } = stream({ minTargetFrames: 2, maxTargetFrames: 10 });
  // Frames arrive in bursts: 3 at once every 60 ms.
  let seq = 0;
  for (let burst = 0; burst < 30; burst += 1) {
    for (let k = 0; k < 3; k += 1) s.push({ seq: seq++, data: pkt(1), receivedAt: burst * 60 });
    drain(s, 3);
  }
  s.push({ seq, data: Buffer.alloc(0) });
  drain(s, 12);
  assert.equal(s.state, "idle");
  assert.ok(s.jitterMs > 10, `jitter estimate ${s.jitterMs.toFixed(1)} ms reflects the bursts`);
  s.push({ seq: seq + 5, data: pkt(1), receivedAt: 2000 });
  assert.ok(s.target > 2, `target ${s.target} frames grew above the 2-frame minimum`);
});

test("VoiceMixer keeps speakers independent and releases decoders", () => {
  const decoders = [];
  const mixer = new VoiceMixer({ createDecoder: () => { const d = fakeDecoder(); decoders.push(d); return d; }, options: { minTargetFrames: 1 } });
  mixer.push("1:2:0", { seq: 7, clientID: 2, data: pkt(10) });
  mixer.push("1:3:0", { seq: 500, clientID: 3, data: pkt(20) });
  mixer.push("1:2:0", { seq: 8, clientID: 2, data: pkt(11) });
  const first = mixer.tick();
  assert.equal(idOf(first.pcm), 30, "10 + 20 mixed");
  assert.deepEqual(first.speakers.sort(), [2, 3]);
  const second = mixer.tick();
  assert.deepEqual(second.speakers, [2], "speaker 3 has no frame for this slot; speaker 2 still plays");
  assert.equal(mixer.size, 2);
  assert.equal(mixer.push("1:4:0", { seq: 1, clientID: 4, data: Buffer.alloc(0) }), "eos-idle", "an end marker alone creates no decoder");
  assert.equal(mixer.size, 2);
  mixer.reset();
  assert.equal(mixer.size, 0);
  assert.ok(decoders.every((d) => d.deleted));
});

test("VoiceMixer evicts the least recently active stream at the cap", () => {
  let now = 0;
  const mixer = new VoiceMixer({ createDecoder: fakeDecoder, maxStreams: 2, now: () => now });
  mixer.push("a", { seq: 1, clientID: 1, data: pkt(1) }); now += 10;
  mixer.push("b", { seq: 1, clientID: 2, data: pkt(1) }); now += 10;
  mixer.push("c", { seq: 1, clientID: 3, data: pkt(1) });
  assert.equal(mixer.size, 2);
  assert.ok(!mixer.streams.has("a"));
});

test("manual clock drives ticks only while started", () => {
  const clock = createManualClock();
  let n = 0;
  clock.tick(3);
  clock.start(() => { n += 1; });
  clock.tick(3);
  clock.stop();
  clock.tick(3);
  assert.equal(n, 3);
});

/** A voice-like buzz with a moving pitch, one 20 ms frame. */
function buzz(k, phase = { at: 0 }) {
  const pcm = Buffer.alloc(AUDIO_FRAME_BYTES);
  for (let i = 0; i < AUDIO_FRAME_SAMPLES; i += 1) {
    phase.at += (140 + 30 * Math.sin((k * AUDIO_FRAME_SAMPLES + i) / 9000)) / 48000;
    let v = 0;
    for (let n = 1; n < 20; n += 1) v += Math.sin(2 * Math.PI * n * phase.at) / n;
    pcm.writeInt16LE(Math.round(5000 * v), i * 2);
  }
  return pcm;
}
const rms = (pcm) => Math.sqrt(pcm.reduce((sum, _, i) => (i % 2 ? sum : sum + pcm.readInt16LE(i) ** 2), 0) / (pcm.length / 2));

test("real Opus: a lost frame comes back from the packet after it, a longer gap is filled in", () => {
  const codec = new OpusVoiceCodec();
  const phase = { at: 0 };
  const packets = Array.from({ length: 24 }, (_, i) => codec.encode(buzz(i, phase)));
  assert.ok(packets.slice(3).every(hasFec), "speech carries copies");
  const play = (missing) => {
    const stats = emptyJitterStats();
    const s = new SpeakerStream({ clientID: 5, decoder: codec.createDecoder(), stats, options: { minTargetFrames: 4 } });
    const out = [];
    for (let i = 0; i < 32; i += 1) {
      if (i < 24 && !missing.includes(i)) s.push({ seq: i, data: packets[i], receivedAt: i * 20 });
      if (i === 24) s.push({ seq: 24, data: Buffer.alloc(0) });
      const got = s.pull();
      if (got) out.push(got);
    }
    s.decoder.delete();
    return { out, stats };
  };
  const whole = play([]);
  const one = play([12]);
  assert.deepEqual([one.stats.lost, one.stats.recovered, one.stats.concealed], [1, 1, 0]);
  const error = Buffer.alloc(AUDIO_FRAME_BYTES);
  for (let i = 0; i < AUDIO_FRAME_BYTES; i += 2) error.writeInt16LE(Math.max(-32768, Math.min(32767, one.out[12].pcm.readInt16LE(i) - whole.out[12].pcm.readInt16LE(i))), i);
  assert.ok(rms(error) < rms(whole.out[12].pcm) * 0.6, `off by ${rms(error).toFixed(0)} of ${rms(whole.out[12].pcm).toFixed(0)}`);
  const three = play([12, 13, 14]);
  assert.deepEqual([three.stats.lost, three.stats.recovered, three.stats.concealed - three.stats.stretched], [3, 1, 2]);
  for (const r of three.out) assert.equal(r.pcm.length, AUDIO_FRAME_BYTES);
  assert.ok(rms(three.out[12].pcm) > 500, "no hole");
  codec.close();
});

test("somebody who keeps going, like a music bot, gets a deeper buffer; talking does not", () => {
  // Packets come in time, but the network stands still for 0.5 s every 4 s.
  const run = (steady) => {
    const stats = emptyJitterStats();
    const s = new SpeakerStream({ clientID: 5, decoder: fakeDecoder(), stats, options: { minTargetFrames: 3 } });
    s.decoder.decode = () => tonePcm(); // something that is heard
    let sent = 0;
    let holes = 0;
    const queue = [];
    for (let tick = 0; tick < 50 * 90; tick += 1) {
      const now = tick * 20;
      const pause = !steady && tick % 150 >= 120; // talks 2.4 s, listens 0.6 s
      if (!pause) queue.push({ seq: sent++, data: pkt(1), receivedAt: 0 });
      else if (tick % 150 === 120) queue.push({ seq: sent, data: Buffer.alloc(0) });
      if (now % 4000 >= 500) while (queue.length) { const p = queue.shift(); s.push({ ...p, receivedAt: now }, now); }
      const got = s.pull();
      if (tick > 50 * 40 && !got && !pause) holes += 1;
    }
    return { holes, target: s.target, steady: s.steady };
  };
  const song = run(true);
  assert.equal(song.steady, true);
  assert.ok(song.target >= 24 && song.target <= 50, `target ${song.target}`);
  assert.equal(song.holes, 0, "the song goes on through the stalls");
  const talk = run(false);
  assert.equal(talk.steady, false);
  assert.ok(talk.target <= 12, "an answer still comes quickly");
});

/** A song of `seconds`, its packets held back during `stalls`: [from, to] in seconds. What is heard of it. */
function song({ seconds, stalls = [], mood, turns = null, gapAt = null }) {
  const stats = emptyJitterStats();
  const s = new SpeakerStream({ clientID: 5, decoder: { decode: () => tonePcm(), conceal: () => tonePcm(), delete() {} }, stats, mood, options: { minTargetFrames: 3 } });
  const packets = [];
  let seq = 0;
  for (let i = 0; i < seconds * 50; i += 1) {
    const at = i / 50;
    if (gapAt && at >= gapAt[0] && at < gapAt[1]) continue; // the sender itself says nothing
    let t = at;
    for (const [from, to] of stalls) if (t >= from && t < to) t = to;
    packets.push({ t: t * 1000, seq: seq++, data: pkt(1) });
    if (turns && i % turns === turns - 1) packets.push({ t: t * 1000, seq: seq++, data: Buffer.alloc(0) });
  }
  let k = 0;
  const silent = [];
  for (let now = 0; now < seconds * 1000; now += 20) {
    for (; k < packets.length && packets[k].t <= now; k += 1) s.push({ ...packets[k], receivedAt: packets[k].t }, now);
    if (!s.pull(now)) silent.push(now / 1000);
  }
  return { s, stats, silent };
}

test("what one stall needed is still there for the next one, minutes later", () => {
  const { stats, silent, s } = song({ seconds: 420, stalls: [[30, 31.1], [200, 201.1], [330, 331.1]] });
  assert.equal(stats.underruns, 1, "only the first one is heard");
  assert.ok(silent.every((t) => t < 32), `silent at ${silent.at(-1)} s`);
  assert.ok(s.target >= 50);
});

test("the depth is given up again when nothing has happened for long", () => {
  const { s } = song({ seconds: 1100, stalls: [[30, 31.1]] });
  assert.equal(s.target, 25);
});

test("who has sung begins the next song with a deep buffer", () => {
  const mood = { listening: false, singers: new Set() };
  song({ seconds: 20, mood });
  assert.ok(mood.singers.has(5));
  const { stats, silent } = song({ seconds: 20, stalls: [[2, 2.45]], mood });
  assert.equal(stats.underruns, 0);
  assert.ok(silent.every((t) => t < 0.6));
  song({ seconds: 20, turns: 60, mood });
  assert.equal(mood.singers.has(5), false, "short turns: somebody talks");
});

test("while we only listen, talk is buffered deeper as well; once we talk, answers are quick again", () => {
  const stalls = Array.from({ length: 12 }, (_, i) => [10 + i * 20, 10.6 + i * 20]);
  const talk = { seconds: 250, stalls, turns: 170 };
  const quick = song({ ...talk, mood: { listening: false, singers: new Set() } });
  const patient = song({ ...talk, mood: { listening: true, singers: new Set() } });
  assert.ok(quick.s.target <= 12);
  assert.ok(quick.stats.underruns >= 9);
  assert.ok(patient.stats.underruns <= 2, `${patient.stats.underruns} breaks`);
  assert.ok(patient.s.target <= 40);
});

test("a break tells its cause: held back on the way, or the sender had stopped", () => {
  const held = song({ seconds: 40, stalls: [[20, 22.5]] });
  assert.deepEqual([held.stats.held, held.stats.ended], [1, 0]);
  assert.equal(held.stats.breaks.length, 1);
  assert.ok(held.stats.breaks[0].ms > 1200 && held.stats.breaks[0].ms < 2500, `${held.stats.breaks[0].ms} ms`);
  const ended = song({ seconds: 40, gapAt: [20, 23] });
  assert.deepEqual([ended.stats.held, ended.stats.ended], [0, 1]);
  assert.equal(ended.stats.breaks.length, 0);
});

const tonePcm = () => { const b = Buffer.alloc(AUDIO_FRAME_BYTES); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(Math.round(6000 * Math.sin(i / 20)), i); return b; };

/** Seeded random numbers from 0 to 1. */
function dice(seed) {
  let x = seed;
  return () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
}

/**
 * A stream over a bad network. `turns` are lengths in frames, 0.5 s apart; the
 * decoder writes down which frames it was given, in `played`.
 */
function overNetwork({ seed = 1, turns, loss = 0, twice = 0, reorder = 0, stalls = [], pause = 25, options = {} }) {
  const rnd = dice(seed);
  const packets = [];
  let at = 0;
  let seq = Math.floor(rnd() * 65536);
  const first = seq;
  for (const length of turns) {
    for (let i = 0; i <= length; i += 1, seq = (seq + 1) & 0xffff) {
      const end = i === length;
      if (!end) at += 20;
      let t = at + 20 + rnd() * 10 + (rnd() < reorder ? 25 + rnd() * 40 : 0);
      for (const [from, to] of stalls) if (t >= from && t < to) t = to + rnd() * 5;
      if (rnd() < loss) continue;
      const data = end ? Buffer.alloc(0) : Buffer.from([0x78, seq >> 8, seq & 0xff]);
      packets.push({ t, seq, data });
      if (!end && rnd() < twice) packets.push({ t: t + rnd() * 60, seq, data });
    }
    at += pause * 20;
  }
  packets.sort((a, b) => a.t - b.t);
  const played = [];
  const loud = Buffer.alloc(AUDIO_FRAME_BYTES);
  for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(Math.round(6000 * Math.sin(i / 20)), i);
  const decoder = {
    decode(buf) { played.push(seqDiff((buf[1] << 8) | buf[2], first)); return Buffer.from(loud); },
    conceal: () => Buffer.from(loud), delete() {},
  };
  const stats = emptyJitterStats();
  const s = new SpeakerStream({ clientID: 9, decoder, stats, options: { minTargetFrames: 3, ...options } });
  let k = 0;
  let sounds = 0;
  const silent = [];
  for (let now = 0; now < at + 3000; now += 20) {
    for (; k < packets.length && packets[k].t <= now; k += 1) {
      if (packets[k].data.length > 0) sounds += 1;
      s.push({ seq: packets[k].seq, data: packets[k].data, receivedAt: packets[k].t }, now);
    }
    if (!s.pull()) silent.push(now);
  }
  return { s, stats, played, sounds, silent };
}

test("no packet disappears and none is played twice or out of order, whatever the network does", () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const rnd = dice(seed * 7919);
    const stalls = [];
    for (let t = rnd() * 3000; t < 60_000; t += 1500 + rnd() * 9000) { const length = 100 + rnd() * 2200; stalls.push([t, t + length]); t += length; }
    const turns = seed % 2 ? [2500] : Array.from({ length: 14 }, () => 5 + Math.floor(rnd() * 250));
    const { s, stats, played, sounds } = overNetwork({ seed, turns, stalls, loss: rnd() * 0.08, twice: rnd() * 0.05, reorder: rnd() * 0.25, pause: Math.floor(rnd() * 40) });
    const known = stats.decoded + stats.decodeErrors + stats.late + stats.duplicate + stats.overflowDropped + s.frames.size;
    assert.equal(known, sounds, `seed ${seed}: ${sounds - known} of ${sounds} packets unaccounted for`);
    for (let i = 1; i < played.length; i += 1) assert.ok(played[i] > played[i - 1], `seed ${seed}: ${played[i]} after ${played[i - 1]}`);
  }
});

test("a song goes on through stalls of up to a second; 0.4.3 threw its deep buffer away", () => {
  const stalls = [];
  for (let t = 3000; t < 120_000; t += 6000) stalls.push([t, t + 400 + (t % 5) * 60 + ((t / 6000) % 3) * 200]);
  const { s, stats, played, silent } = overNetwork({ turns: [6000], stalls, reorder: 0.17 });
  assert.equal(s.steady || stats.decoded > 5000, true);
  const after = 30_000; // by then it knows the network
  assert.deepEqual(silent.filter((t) => t > after && t < 120_000), []);
  const from = played.findIndex((n) => n > after / 20);
  for (let i = from + 1; i < played.length; i += 1) assert.equal(played[i], played[i - 1] + 1, "not one frame is missing");
});

test("words that the network held back for a second are all played", () => {
  // His phone: a little loss, 12 % out of order, a stall every now and then. 0.13.0 threw 424 frames away in 41 minutes.
  const stalls = [];
  for (let t = 5000; t < 290_000; t += 21_000) stalls.push([t, t + 300 + (t % 7) * 200]);
  const turns = Array.from({ length: 50 }, (_, i) => 90 + (i * 53) % 260);
  const { stats, played, sounds } = overNetwork({ turns, stalls, reorder: 0.12 });
  assert.ok(stats.underruns >= 8, "these stalls are heard, whatever we do");
  assert.equal(stats.overflowDropped, 0);
  assert.equal(stats.decoded + stats.late, sounds);
  assert.ok(stats.late <= 12, `late: ${stats.late}`); // out of order around a stall
  for (let i = 1; i < played.length; i += 1) assert.ok(played[i] > played[i - 1]);
});

test("far behind, pauses between words are left out, but not all of a pause", () => {
  const loud = (k) => k % 50 < 30;
  const decoder = {
    decode(buf) { const k = buf[1] << 8 | buf[2]; const out = Buffer.alloc(AUDIO_FRAME_BYTES); for (let i = 0; i < out.length; i += 2) out.writeInt16LE(Math.round((loud(k) ? 6000 : 30) * Math.sin((k * 960 + i / 2) / 30)), i); return out; },
    conceal: () => Buffer.alloc(AUDIO_FRAME_BYTES), delete() {},
  };
  const stats = emptyJitterStats();
  const s = new SpeakerStream({ clientID: 1, decoder, stats });
  const packet = (k) => ({ seq: k, data: Buffer.from([1, k >> 8, k & 255]), receivedAt: k * 20 });
  let k = 0;
  const live = (ticks) => { for (let i = 0; i < ticks; i += 1) { s.push(packet(k)); k += 1; s.pull(); } };
  live(200);
  assert.equal(stats.skipped, 0, "in time nothing is left out");
  for (let i = 0; i < 70; i += 1) { s.push(packet(k)); k += 1; } // 1.4 s at once
  assert.ok(s.depth > 60);
  live(200);
  assert.ok(s.depth <= s.target + 7, `after 4 s: ${s.depth} frames`);
  assert.ok(stats.skipped > 15 && stats.skipped < 120, `${stats.skipped} left out`);
  assert.equal(stats.overflowDropped + stats.lost, 0);
});

test("the clock: after the app was held up, what arrived is read before the next frame is made", async () => {
  const clock = createIntervalClock();
  const order = [];
  const socket = dgram.createSocket("udp4");
  socket.on("message", () => order.push("packet"));
  await new Promise((resolve) => socket.bind(0, "127.0.0.1", resolve));
  clock.start(() => order.push("tick"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const sender = dgram.createSocket("udp4");
  await new Promise((resolve) => sender.send("x", socket.address().port, "127.0.0.1", resolve));
  await new Promise((resolve) => setTimeout(resolve, 30));
  order.length = 0;
  await new Promise((resolve) => setImmediate(() => {
    for (let i = 0; i < 4; i += 1) sender.send("x", socket.address().port, "127.0.0.1");
    const until = performance.now() + 150;
    while (performance.now() < until); // nothing else runs
    resolve();
  }));
  await new Promise((resolve) => setTimeout(resolve, 60));
  clock.stop(); socket.close(); sender.close();
  assert.ok(order.indexOf("packet") < order.indexOf("tick"), order.join(" "));
  assert.equal(clock.stalls.count, 1);
  assert.ok(clock.stalls.longestMs >= 100);
});

test("the clock follows the rate that it is given", async () => {
  const count = async (rate) => {
    const clock = createIntervalClock();
    let n = 0;
    clock.setRate(rate);
    clock.start(() => { n += 1; });
    await new Promise((resolve) => setTimeout(resolve, 600));
    clock.stop();
    return n;
  };
  const [slow, fast] = await Promise.all([count(0.5), count(2)]);
  assert.ok(Math.abs(slow - 15) <= 2, `slow ${slow}`);
  assert.ok(Math.abs(fast - 60) <= 5, `fast ${fast}`);
});

test("the next turn is heard from its beginning, though it arrives while the last one still plays", () => {
  const { s, stats } = stream({ minTargetFrames: 14, maxTargetFrames: 14 }); // deep enough that nothing is sped up
  let seq = 10;
  for (let i = 0; i < 8; i += 1) s.push({ seq: seq++, data: pkt(1 + i), receivedAt: i * 20 });
  s.push({ seq: seq++, data: Buffer.alloc(0) });
  for (let i = 0; i < 7; i += 1) s.push({ seq: seq++, data: pkt(101 + i), receivedAt: 200 + i * 20 });
  s.push({ seq: seq++, data: Buffer.alloc(0) });
  const heard = drain(s, 30).filter((x) => typeof x === "number");
  assert.deepEqual(heard, [1, 2, 3, 4, 5, 6, 7, 8, 101, 102, 103, 104, 105, 106, 107]);
  assert.equal(s.state, "idle");
  assert.equal(stats.overflowDropped + stats.lost + stats.late, 0);
});

test("an end marker that was overtaken does not cut off the next turn", () => {
  const { s } = stream({ minTargetFrames: 1 });
  s.push({ seq: 1, data: pkt(1) });
  s.push({ seq: 3, data: pkt(3) });
  s.push({ seq: 4, data: pkt(4) });
  assert.deepEqual(drain(s, 3), [1, "plc", 3]);
  assert.equal(s.push({ seq: 2, data: Buffer.alloc(0) }), "eos");
  s.push({ seq: 5, data: pkt(5) });
  s.push({ seq: 6, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 3), [4, 5, null]);
});

test("a turn whose first packets change places starts with the right one", () => {
  const { s, stats } = stream({ minTargetFrames: 3 });
  s.push({ seq: 12, data: pkt(12), receivedAt: 0 });
  s.push({ seq: 10, data: pkt(10), receivedAt: 5 });
  s.push({ seq: 11, data: pkt(11), receivedAt: 8 });
  s.push({ seq: 13, data: Buffer.alloc(0) });
  assert.deepEqual(drain(s, 4), [10, 11, 12, null]);
  assert.equal(stats.late, 0);
  // But nothing that has been played comes back.
  s.push({ seq: 14, data: pkt(14), receivedAt: 100 });
  assert.equal(s.push({ seq: 12, data: pkt(12), receivedAt: 101 }), "late");
});

test("lateness: a stall counts, a pause of the sender does not", () => {
  const even = Array.from({ length: 300 }, () => 40);
  assert.deepEqual(new Set(lateness(even)), new Set([0]));
  const stall = even.map((t, i) => (i >= 100 && i < 130 ? t + (130 - i) * 20 : t));
  assert.equal(Math.max(...lateness(stall)), 600);
  assert.equal(lateness(stall).filter((t) => t > 0).length, 30);
  const pause = even.map((t, i) => (i >= 150 ? t + 800 : t));
  assert.equal(Math.max(...lateness(pause)), 0);
});

test("music is told from an open microphone by the pauses between the words", () => {
  const listen = (loud) => {
    const s = new SpeakerStream({ clientID: 1, stats: emptyJitterStats(), options: { minTargetFrames: 1 }, decoder: {
      decode(buf) { const out = Buffer.alloc(AUDIO_FRAME_BYTES); for (let i = 0; i < out.length; i += 2) out.writeInt16LE(Math.round((buf[1] ? 5000 : 40) * Math.sin(i / 9)), i); return out; },
      conceal: () => Buffer.alloc(AUDIO_FRAME_BYTES), delete() {},
    } });
    const seen = [];
    for (let i = 0; i < 2000; i += 1) { s.push({ seq: i, data: pkt(loud(i) ? 1 : 0), receivedAt: i * 20 }, i * 20); s.pull(); seen.push(s.steady); }
    return seen;
  };
  const song = listen(() => true);
  assert.equal(song.indexOf(true) < 500 && song.at(-1), true);
  assert.equal(listen((i) => i % 50 < 35).includes(true), false, "words with pauses");
  const over = listen((i) => i < 1000);
  assert.equal(over[999], true);
  assert.equal(over.at(-1), false, "the song is over, the microphone stays open");
});
