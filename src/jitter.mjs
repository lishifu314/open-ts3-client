// Receive path for TeamSpeak voice: one jitter buffer per speaker stream, loss
// recovery, and a 20 ms mixer that sums every active speaker.
//
// Facts this relies on (checked against @honeybbq/teamspeak 1.0.0-beta.34):
// - voiceData.seq is the sender's own u16 voice packet counter (wraps at 65536),
//   one per 20 ms Opus frame; voiceData.receivedAt is performance.now() at the
//   socket; an event with empty data is the speaker's end-of-speech marker.
//
// A frame that is missing when its turn comes is, in this order: taken from the
// copy in the packet after it (in-band FEC, which speech has and music has not),
// waited for if it may only be late, or filled in by the decoder.

import { AUDIO_FRAME_BYTES, AUDIO_FRAME_MS, AUDIO_FRAME_SAMPLES } from "./audio.mjs";
import { Mixdown, samplesOf as samples } from "./mixdown.mjs";
import { hasFec } from "./opus/opus.mjs";
import { extend, lengthen, meanSquare, shorten } from "./timescale.mjs";

/** A jump from one packet to the next that is no ordinary loss or reordering. */
const RESYNC_FRAMES = 50;
/** So many frames in a row are not filled in: fade out, and go on behind them. */
const LONG_GAP = 10;
/** Packets that came this much later (2 s) tell how late one was: see lateness(). */
const LATENESS_WINDOW = 100;
/**
 * How the buffer adapts. `history`: packets that the target is based on;
 * `percentile`: share of them it should cover, the rest is filled in;
 * `maxDelayMs`: a later arrival is a pause whose end marker was lost, not delay;
 * `low`: share of the target below which the sound is played a little slower,
 * `slack`: frames above it before it is played a little faster, and how many
 * frames lie between two such changes: `slower`, `faster`, `hurry` (far above);
 * `overflow`: frames above the target before old sound is thrown away.
 *
 * A phone's network holds everything back for a second now and then and then
 * delivers it at once. None of that is thrown away: it is played faster, and
 * silence between the words is left out, until the delay is back to normal.
 */
const TALK = Object.freeze({ history: 500, percentile: 0.97, maxDelayMs: 600, low: 0.6, slack: 2, overflow: 100, slower: 3, faster: 5, hurry: 2 });
/** For talk while we only listen: nobody waits for an answer, so being whole matters more than being early. */
const LISTENING = Object.freeze({ history: 3000, percentile: 0.995, maxDelayMs: 1500, low: 0.7, slack: 6, overflow: 100, slower: 4, faster: 8, hurry: 3 });
/**
 * For music. Nobody answers a song, so a second of delay does no harm and covers
 * a stall of the network; a change of tempo would be heard, so there is no hurry.
 */
const STEADY = Object.freeze({ history: 3000, percentile: 0.998, maxDelayMs: 2500, low: 0.85, slack: 40, overflow: 100, slower: 15, faster: 15, hurry: 15 });
/**
 * A stall of the network comes back after a minute or three. What one of them
 * needed is kept for five minutes, and only then given up, a frame every 10 s.
 */
const HOLD_FRAMES = 15_000;
const LET_GO_FRAMES = 500;
/** After a break music waits for no more than this before it goes on (1.2 s); the rest comes by playing slower. */
const LONGEST_START = 60;
const STEADY_AFTER = 250; // frames without an end marker: 5 s
const NOT_STEADY_UNDER = 200; // a shorter turn than this is talking again
/** Below this share of the usual power (-16 dB) a frame counts as a pause. */
const PAUSE = 0.025;
/**
 * Pauses in songs and in speech, as a share of 5 s: 0.12 or more for people
 * reading aloud, mostly under 0.05 for songs. The other one ends it: silence for
 * some seconds, or an open microphone in a conversation.
 */
const SONG_PAUSES = 0.1;
const TALK_PAUSES = 0.4;
const QUIET = 330 * 330; // mean square, about -40 dBFS
/** So many frames of a silence are always played: words do not run into each other. */
const PAUSE_KEPT = 6;
/** What may be left out: -26 dB below the voice. Soft endings of words are louder than that. */
const NOTHING_SAID = 0.0025;
/** Not even noise: a player between two songs, not a microphone between two words. */
const DEAD = 4;
const HISTORY_SAMPLES = 1920; // 40 ms of played audio, to continue from

/** So long after the first one it is clear whether the rest comes at once. */
const BURST_MS = 160;
const BREAKS_KEPT = 12;
/** Slots made at once after the app was held up (0.2 s): what the player needs to begin again, and no more. */
const CATCH_UP = 10;
/** The app counts as held up when a tick comes this much too late. */
const STALL_MS = 60;
/** A song under somebody's words: a third as loud (-10 dB) within 0.1 s, back 0.7 s after the last word. */
const DUCKED = 0.32;
const DUCK_DOWN = 0.14;
const DUCK_UP = 0.03;
const DUCK_HOLD = 35;

export const JITTER_DEFAULTS = Object.freeze({
  minTargetFrames: 2, // 40 ms prebuffer on a clean network
  maxTargetFrames: 12, // never wait for more than 240 ms of jitter
  steadyMinFrames: 25, // music: half a second, before anything has gone wrong
  steadyMaxFrames: 100, // and at most 2 s
  listeningMaxFrames: 40, // talk while we only listen: 0.8 s
  maxConcealFrames: 5, // 100 ms of PLC before an unfinished stream is closed
  channels: 1, // decoder output channels (2 keeps Opus Music stereo)
});

/** Signed distance a - b on the u16 sequence circle, in [-32768, 32767]. */
export function seqDiff(a, b) {
  return ((a - b + 0x8000) & 0xffff) - 0x8000;
}

function nextSeq(seq) {
  return (seq + 1) & 0xffff;
}

/**
 * How late each packet was (ms): its travel time over the shortest one among
 * itself and those after it, up to 2 s later. After a stall of the network the
 * travel time is back to normal at once. When the sender itself made a pause it
 * never is; then nothing was late, and a deeper buffer would not have helped.
 */
export function lateness(transits) {
  const out = new Array(transits.length);
  const window = []; // indices with falling position and rising time: the first is the shortest
  let first = 0;
  for (let i = transits.length - 1; i >= 0; i -= 1) {
    while (window.length > first && transits[window[window.length - 1]] >= transits[i]) window.pop();
    window.push(i);
    while (window[first] > i + LATENESS_WINDOW) first += 1;
    out[i] = transits[i] - transits[window[first]];
  }
  return out;
}

export function emptyJitterStats() {
  return {
    decoded: 0,
    decodedBytes: 0,
    lost: 0,
    recovered: 0,
    concealed: 0,
    stretched: 0,
    late: 0,
    duplicate: 0,
    reordered: 0,
    overflowDropped: 0,
    skipped: 0, // frames of pauses that were left out to catch up
    resyncs: 0,
    underruns: 0,
    accelerated: 0,
    slowed: 0,
    decodeErrors: 0,
    lastDecodeError: null,
    streamsStarted: 0,
    held: 0, // breaks because the network (or the sender's) held everything back
    ended: 0, // … because the other side just stopped, without an end marker
    breaks: [], // the last ones that were heard: { at (Date), ms }
  };
}

/** Jitter buffer and decoder for one speaker stream (session:client:whisper). */
export class SpeakerStream {
  constructor({ clientID, decoder, stats, options = JITTER_DEFAULTS, mood = null }) {
    this.clientID = clientID;
    this.mood = mood ?? { listening: false, singers: new Set() }; // shared by all streams of a mixer
    this.decoder = decoder;
    this.stats = stats;
    this.options = { ...JITTER_DEFAULTS, ...options };
    this.frameBytes = AUDIO_FRAME_BYTES * this.options.channels;
    this.silence = Buffer.alloc(this.frameBytes);
    this.pending = new Int16Array(0); // produced but not played yet (< 1 frame between slots)
    this.history = new Int16Array(0); // the last audio produced
    this.steady = this.mood.singers.has(clientID); // music, by the look of it
    this.played = 0; // frames decoded so far
    this.held = 0; // what the worst stall of the last minutes needed, in frames
    this.heldAt = 0;
    this.brokeAt = null; // it ran dry: { at, last: when the last packet had come, again: when one came again, got }
    this.now = 0; // of the last packet or slot
    this.soundless = 0; // frames that the current silence has lasted
    this.turn = 0; // frames since the last end marker
    this.power = 0; // usual loudness, as a mean square
    this.pauses = 0.3; // share of frames that are a pause between words
    this.pauseRun = 0; // frames that the current pause has lasted
    this.level = 0; // smoothed buffer depth, frames
    this.sinceScale = 0;
    this.fade = 1; // gain of the ongoing continuation of a late stream
    this.state = "idle";
    this.frames = new Map();
    this.next = null;
    this.highest = null;
    this.first = null; // the current turn starts with this frame
    this.floor = null; // and this is the first one that was not played before it
    this.ends = new Set(); // end markers that have not been reached
    this.waitTicks = 0;
    this.concealRun = 0;
    this.gapWaited = false;
    this.target = this.options.minTargetFrames;
    this.delays = []; // how late packets were (ms), from finished spurts
    this.arrivals = []; // arrival - send time (ms, unknown offset), current spurt
    this.fastest = 0; // the smallest of the last ones
    this.sendIndex = 0;
    this.sinceTarget = 0;
    this.jitterMs = 0;
    this.lastArrival = null;
    this.lastArrivalSeq = null;
    this.lastActive = 0;
  }

  /** Frames that will be played before the buffer is empty. A long gap is skipped, so it does not count. */
  get depth() {
    if (this.state === "idle" || this.next === null || this.highest === null) return 0;
    return Math.max(0, Math.min(seqDiff(this.highest, this.next) + 1, this.frames.size + this.options.maxConcealFrames));
  }

  /** Where the current turn ends, as far as its end marker has arrived. */
  get endSeq() {
    let first = null;
    for (const seq of this.ends) if (first === null || seqDiff(seq, first) < 0) first = seq;
    return first;
  }

  /** Frames that are missing from the playout point on, up to the next frame or end marker. */
  #gap() {
    let gap = Infinity;
    for (const seq of this.frames.keys()) gap = Math.min(gap, seqDiff(seq, this.next));
    for (const seq of this.ends) gap = Math.min(gap, Math.max(0, seqDiff(seq, this.next)));
    return gap;
  }

  /** Words are heard now, not just an open microphone. */
  get speaking() { return this.pauseRun === 0 && this.power > QUIET / 4; }

  get pace() { return this.steady ? STEADY : this.mood.listening ? LISTENING : TALK; }

  #updateJitter(seq, arrival) {
    if (this.lastArrival !== null && this.lastArrivalSeq !== null) {
      const gap = seqDiff(seq, this.lastArrivalSeq);
      if (gap > 0 && gap < RESYNC_FRAMES) {
        // RFC 3550 interarrival jitter, in milliseconds.
        const d = (arrival - this.lastArrival) - gap * AUDIO_FRAME_MS;
        this.jitterMs += (Math.abs(d) - this.jitterMs) / 16;
      }
    }
    if (this.lastArrivalSeq === null || seqDiff(seq, this.lastArrivalSeq) > 0) {
      this.lastArrival = arrival;
      this.lastArrivalSeq = seq;
    }
  }

  /**
   * Keep each packet's travel time. Mobile networks hold packets back and
   * deliver them in bursts; an average (RFC 3550 jitter) hides those spikes, a
   * high percentile does not.
   */
  #trackDelay(seq, arrival) {
    const step = this.lastArrivalSeq === null ? null : seqDiff(seq, this.lastArrivalSeq);
    if (step !== null && Math.abs(step) < RESYNC_FRAMES) {
      const index = this.sendIndex + step;
      const transit = arrival - index * AUDIO_FRAME_MS;
      const { history, maxDelayMs } = this.pace;
      if (Math.abs(transit - this.fastest) <= maxDelayMs) {
        this.arrivals.push(transit);
        this.fastest = Math.min(this.fastest, transit);
        if (this.arrivals.length > history) this.arrivals.shift();
        if (step > 0) this.sendIndex = index;
        this.sinceTarget += 1;
        if (this.sinceTarget >= 10) this.#updateTarget();
        return;
      }
    }
    this.#closeDelaySpurt();
    this.sendIndex = 0;
    this.arrivals.push(arrival);
    this.fastest = arrival;
  }

  #closeDelaySpurt() {
    if (this.arrivals.length > 1) {
      this.delays = this.delays.concat(lateness(this.arrivals)).slice(-this.pace.history);
    }
    this.arrivals = [];
  }

  #updateTarget() {
    this.sinceTarget = 0;
    const { history, percentile } = this.pace;
    if (this.arrivals.length > 0) this.fastest = Math.min(...this.arrivals.slice(-LATENESS_WINDOW));
    const all = Float64Array.from(this.delays.concat(lateness(this.arrivals)).slice(-history)).sort();
    const { steadyMinFrames, steadyMaxFrames, listeningMaxFrames } = this.options;
    const patient = this.steady || this.mood.listening;
    const minTargetFrames = Math.max(this.options.minTargetFrames, this.steady ? steadyMinFrames : 0);
    const maxTargetFrames = Math.max(this.options.maxTargetFrames, this.steady ? steadyMaxFrames : patient ? listeningMaxFrames : 0);
    let wanted = minTargetFrames;
    if (all.length > 0) {
      const late = all[Math.min(all.length - 1, Math.floor(all.length * percentile))];
      wanted = 1 + Math.ceil(late / AUDIO_FRAME_MS - 0.25);
    }
    wanted = Math.min(maxTargetFrames, wanted);
    if (!patient || wanted >= this.held) {
      this.held = wanted;
      this.heldAt = this.played;
    } else if (this.played - this.heldAt > HOLD_FRAMES) {
      this.held -= 1;
      this.heldAt += LET_GO_FRAMES;
    }
    wanted = Math.max(wanted, Math.min(maxTargetFrames, this.held));
    this.target = Math.min(maxTargetFrames, Math.max(minTargetFrames, wanted));
  }

  /** Start with this frame, once the buffer is as deep as it should be. */
  #begin(seq) {
    if (this.brokeAt) this.brokeAt.again = this.now;
    this.next = seq;
    this.first = seq;
    this.waitTicks = 0;
    this.concealRun = 0;
    this.gapWaited = false;
    this.#updateTarget();
    this.level = this.target;
    this.sinceScale = 0;
    this.state = "buffering";
    this.stats.streamsStarted += 1;
  }

  /** The end marker is reached. What came after it is the beginning of the next turn. */
  #turnOver() {
    if (this.turn < NOT_STEADY_UNDER) this.#sings(false);
    this.turn = 0;
    if (this.frames.size === 0) {
      // A pause between talk spurts is not network jitter: restart the arrival
      // reference so the next spurt's first frame is not measured against it.
      this.lastArrival = null;
      this.lastArrivalSeq = null;
      this.#closeDelaySpurt();
      this.#stop();
      return;
    }
    this.floor = this.next;
    this.#begin((this.next + this.#gap()) & 0xffff);
  }

  /**
   * After it ran dry: what was held back comes all at once. When it comes at the
   * usual pace instead, the sender had stopped; a player between two songs, say.
   */
  #whyBroken(now) {
    const b = this.brokeAt;
    if (!b) return;
    if (b.again === null || now - b.again < BURST_MS) { b.got += 1; return; }
    this.brokeAt = null;
    const gone = b.again - b.last;
    if (b.got * AUDIO_FRAME_MS < gone * 0.4) { this.stats.ended += 1; return; }
    this.stats.held += 1;
    this.stats.breaks.push({ at: Date.now() - Math.round(now - b.at), ms: Math.round(b.again - b.at) });
    if (this.stats.breaks.length > BREAKS_KEPT) this.stats.breaks.shift();
  }

  /** Nothing left to play. */
  #stop() {
    this.floor = this.next;
    this.state = "idle";
    this.next = null;
    this.highest = null;
    this.ends.clear();
  }

  /**
   * Accept one voiceData packet. Returns what happened to it:
   * "start" | "ok" | "late" | "duplicate" | "eos" | "eos-idle" | "resync".
   */
  push({ seq, data, receivedAt }, now = performance.now()) {
    const s = Number(seq) & 0xffff;
    this.#whyBroken(now);
    this.lastActive = now;
    this.now = now;
    if (!data || data.length === 0) {
      if (this.state === "idle") return "eos-idle";
      // One that is behind the playout point still ends what is running dry, but
      // not a turn that began after it.
      if (seqDiff(s, this.next) >= 0 || (this.frames.size === 0 && seqDiff(s, this.first) > 0)) this.ends.add(s);
      return "eos";
    }
    const arrival = Number.isFinite(receivedAt) ? receivedAt : now;
    this.#trackDelay(s, arrival);
    this.#updateJitter(s, arrival);
    const old = this.floor === null ? 0 : seqDiff(s, this.floor); // below 0: from before this turn
    if (this.state === "idle") {
      if (old < 0 && old > -RESYNC_FRAMES) {
        this.stats.late += 1;
        return "late";
      }
      this.highest = s;
      this.#begin(s);
      this.frames.set(s, data);
      return "start";
    }
    if (seqDiff(s, this.next) < 0) {
      // Too late, unless nothing of this turn has been played: then it starts earlier.
      const early = this.state === "buffering" && seqDiff(s, this.next) > -RESYNC_FRAMES && old >= 0;
      if (!early) {
        this.stats.late += 1;
        return "late";
      }
      this.next = s;
      this.first = s;
    }
    if (this.frames.has(s)) {
      this.stats.duplicate += 1;
      return "duplicate";
    }
    // Compared with the newest frame, not with the one being played: that one is
    // far behind when the buffer is deep.
    const jump = seqDiff(s, this.highest);
    if (jump < 0) this.stats.reordered += 1;
    else this.highest = s;
    if (jump > RESYNC_FRAMES) this.stats.resyncs += 1;
    this.frames.set(s, data);

    // Bound latency. Normally #adjustSpeed() shortens the buffer without losing
    // words; this only acts after a long stall delivered a big burst.
    const limit = this.target + this.pace.overflow;
    while (this.depth > limit) {
      if (this.frames.delete(this.next)) this.stats.overflowDropped += 1;
      this.next = nextSeq(this.next);
    }
    return jump > RESYNC_FRAMES ? "resync" : "ok";
  }

  #decode(data) {
    const pcm = this.decoder.decode(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    if (pcm.length !== this.frameBytes) throw new Error(`Opus 帧长度异常：解码得到 ${pcm.length} 字节`);
    return samples(pcm);
  }

  /** One frame that is known to be lost, filled in by the decoder. */
  #concealLost() {
    this.stats.concealed += 1;
    return this.#oneFrame(() => this.decoder.conceal(AUDIO_FRAME_SAMPLES));
  }

  #oneFrame(make) {
    try {
      const pcm = make();
      if (pcm.length === this.frameBytes) return samples(pcm);
    } catch { /* a gap then */ }
    return new Int16Array(this.frameBytes / 2);
  }

  /** Continue the voice while the next frame is late, fading over ~100 ms. */
  #continueLate(need) {
    this.stats.concealed += 1;
    this.stats.stretched += 1;
    const ch = this.options.channels;
    const out = extend(this.history, need, ch);
    const from = this.fade;
    const to = Math.max(0, from - (this.concealRun > 1 ? 0.3 : 0.1));
    ramp(out, from, to, out.length / ch, ch);
    this.fade = to;
    return out;
  }

  /** Decode the frame at the playout point; null if it cannot be decoded. */
  #takeFrame(data) {
    this.frames.delete(this.next);
    this.next = nextSeq(this.next);
    try {
      const pcm = this.#decode(data);
      this.stats.decoded += 1;
      this.stats.decodedBytes += this.frameBytes;
      this.#listen(meanSquare(pcm));
      return pcm;
    } catch (error) {
      // Matches the official client: an undecodable frame plays as silence.
      this.stats.decodeErrors += 1;
      this.stats.lastDecodeError = `${error?.message ?? error}（包 ${data.length} 字节）`;
      return null;
    }
  }

  /** Music goes on and on and is hardly ever silent; an open microphone is, between the words. */
  #listen(power) {
    this.turn += 1;
    this.played += 1;
    const pause = power <= this.power * PAUSE;
    this.pauseRun = pause ? this.pauseRun + 1 : 0;
    this.soundless = power <= Math.max(DEAD, Math.min(QUIET, this.power * NOTHING_SAID)) ? this.soundless + 1 : 0;
    if (power <= DEAD) return; // tells nothing
    this.power += (power - this.power) / 250;
    this.pauses += ((pause ? 1 : 0) - this.pauses) / (this.steady ? 750 : STEADY_AFTER); // a quiet passage does not end a song
    if (this.steady) { if (this.pauses >= TALK_PAUSES) this.#sings(false); } else if (this.turn >= STEADY_AFTER && this.pauses < SONG_PAUSES) this.#sings(true);
  }

  /** Who has sung does so again: the next song has its deep buffer from the first note. */
  #sings(on) {
    this.steady = on;
    if (on) this.mood.singers.add(this.clientID); else this.mood.singers.delete(this.clientID);
  }

  /**
   * Steer the buffer toward its target by one pitch period at a time: play a
   * little slower before it runs dry, a little faster when it stays too deep.
   */
  #adjustSpeed(pcm) {
    const ch = this.options.channels;
    const { low, slack, slower, faster, hurry } = this.pace;
    this.level += (this.depth - this.level) / 8;
    this.sinceScale += 1;
    const far = this.level > this.target + slack + 4;
    if (far && !this.steady) pcm = this.#skipPause(pcm);
    const quiet = meanSquare(pcm) < QUIET;
    const almostEmpty = this.level < 4;
    if (this.endSeq === null && this.level < this.target * low && this.sinceScale >= (almostEmpty ? TALK.slower : slower)) {
      const out = lengthen(pcm, ch, quiet ? 0.5 : 0.85);
      if (out) {
        this.sinceScale = 0;
        this.stats.slowed += 1;
        return out;
      }
    }
    if (this.level > this.target + slack && this.sinceScale >= (far ? hurry : faster)) {
      const following = this.frames.get(this.next);
      if (!following) return pcm;
      const more = this.#takeFrame(following);
      if (!more) return pcm;
      const both = concat(pcm, more);
      const out = shorten(both, ch, quiet ? 0.5 : 0.85);
      if (!out) return both;
      this.sinceScale = 0;
      this.stats.accelerated += 1;
      return out;
    }
    return pcm;
  }

  /** Far behind and in a pause: go on with the frames after it. */
  #skipPause(pcm) {
    while (this.soundless > PAUSE_KEPT && this.depth > this.target) {
      const following = this.frames.get(this.next);
      const more = following && this.#takeFrame(following);
      if (!more) return pcm;
      this.stats.skipped += 1;
      pcm = join(pcm, more, 240, this.options.channels);
    }
    return pcm;
  }

  #append(pcm) {
    this.pending = concat(this.pending, pcm);
    const keep = HISTORY_SAMPLES * this.options.channels;
    this.history = concat(this.history, pcm).slice(-keep);
  }

  #slot() {
    const n = this.frameBytes / 2;
    const out = this.pending.slice(0, n);
    this.pending = this.pending.slice(n);
    return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
  }

  /** What is left when the stream ends: a last partial slot, faded out. */
  #lastSlot() {
    if (this.pending.length === 0) return null;
    const ch = this.options.channels;
    ramp(this.pending, 1, 0, this.pending.length / ch, ch);
    this.pending = concat(this.pending, new Int16Array(Math.max(0, this.frameBytes / 2 - this.pending.length)));
    const pcm = this.#slot();
    this.pending = new Int16Array(0);
    return { pcm, real: false };
  }

  /**
   * One 20 ms playout slot. Returns { pcm, real } or null when the stream has
   * nothing to play (idle or still prebuffering).
   */
  pull(now = performance.now()) {
    if (this.state === "idle") return null;
    this.now = now;
    if (this.state === "buffering") {
      this.waitTicks += 1;
      const enough = Math.min(this.target, LONGEST_START);
      if (this.depth >= enough || this.waitTicks >= enough || this.endSeq !== null) {
        this.state = "playing";
      } else {
        return null;
      }
    }
    const slot = this.frameBytes / 2;
    let real = false;
    while (this.pending.length < slot) {
      const kind = this.#produce(slot - this.pending.length);
      if (kind === "end") return this.#lastSlot();
      if (kind === "real") real = true;
    }
    return { pcm: this.#slot(), real };
  }

  /** Append the next piece of audio: "real" or "filled". "skipped": a long gap is behind us; "end": of this turn. */
  #produce(missing) {
    const ch = this.options.channels;
    const end = this.endSeq;
    if (end !== null && seqDiff(this.next, end) >= 0) {
      this.ends.delete(end);
      this.#turnOver();
      return "end";
    }
    const data = this.frames.get(this.next);
    if (data) {
      this.concealRun = 0;
      this.gapWaited = false;
      const pcm = this.#takeFrame(data);
      if (!pcm) {
        this.#append(new Int16Array(this.frameBytes / 2));
        return "filled";
      }
      if (this.fade < 1) ramp(pcm, this.fade, 1, 240, ch); // back from a continuation
      this.fade = 1;
      this.#append(this.#adjustSpeed(pcm));
      return "real";
    }
    // The frame for this slot is missing. The one after it may carry a copy.
    const following = this.frames.get(nextSeq(this.next));
    if (following && hasFec(following)) {
      this.next = nextSeq(this.next);
      this.concealRun = 0;
      this.gapWaited = false;
      this.stats.lost += 1;
      this.stats.recovered += 1;
      const pcm = this.#oneFrame(() => this.decoder.recover(following, AUDIO_FRAME_SAMPLES));
      if (this.fade < 1) ramp(pcm, this.fade, 1, 240, ch);
      this.fade = 1;
      this.#append(pcm);
      return "real";
    }
    const gap = this.#gap(); // Infinity: nothing has arrived after it
    const starved = gap === Infinity;
    if (gap > LONG_GAP && this.concealRun >= this.options.maxConcealFrames) {
      this.concealRun = 0;
      if (starved) {
        // Sender paused or its end marker was lost: close until new audio
        // arrives. He may still be talking through a stall of the network, so
        // the arrival reference stays: that stall is what the target must learn.
        this.stats.underruns += 1;
        this.brokeAt = { at: this.now, last: this.lastActive, again: null, got: 0 };
        this.#stop();
        return "end";
      }
      this.stats.lost += gap;
      this.next = (this.next + gap) & 0xffff;
      return "skipped";
    }
    const firstMiss = this.concealRun === 0; // the previous slot played real audio
    this.concealRun += 1;
    // Nothing newer has arrived: the frame is late, not known lost (delay
    // spike or a sender clock slightly slower than ours). Continue the voice
    // and keep waiting for the same sequence number. Likewise when a gap just
    // opened and what follows it is only just there: the frame may be reordered.
    const maybeReordered = firstMiss && !this.gapWaited && this.depth - 1 < Math.min(this.target, 6);
    if (gap > LONG_GAP || maybeReordered) {
      this.gapWaited = !starved;
      this.#append(this.#continueLate(missing / ch));
      return "filled";
    }
    this.gapWaited = false;
    this.stats.lost += 1;
    this.next = nextSeq(this.next);
    const pcm = this.#concealLost();
    if (this.fade < 1) ramp(pcm, this.fade, this.fade, 0, ch);
    this.#append(pcm);
    return "filled";
  }
}

function concat(a, b) {
  if (a.length === 0) return b;
  const out = new Int16Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** `to`, beginning with what `from` begins with: takes its place without a click. */
function join(from, to, frames, channels) {
  const out = Int16Array.from(to);
  for (let i = 0; i < frames * channels; i += 1) {
    const k = (Math.floor(i / channels) + 0.5) / frames;
    out[i] = Math.round(from[i] * (1 - k) + to[i] * k);
  }
  return out;
}

/** In place: gain goes from..to over the first `frames`, then stays at `to`. */
function ramp(x, from, to, frames, channels) {
  for (let i = 0; i < x.length; i += 1) {
    const f = Math.floor(i / channels);
    x[i] = Math.round(x[i] * (f < frames ? from + ((to - from) * f) / frames : to));
  }
}

/**
 * All remote speakers: routes packets to per-stream jitter buffers and, every
 * 20 ms tick, mixes one frame from each playing stream. With `duck` on, songs
 * step back while somebody talks.
 */
export class VoiceMixer {
  constructor({
    createDecoder,
    options = {},
    maxStreams = 64,
    idleMs = 60_000,
    now = () => performance.now(),
  }) {
    if (typeof createDecoder !== "function") throw new Error("VoiceMixer 需要 createDecoder");
    this.createDecoder = createDecoder;
    this.options = { ...JITTER_DEFAULTS, ...options };
    this.maxStreams = maxStreams;
    this.idleMs = idleMs;
    this.now = now;
    this.streams = new Map();
    this.gains = new Map();
    this.mixdown = new Mixdown();
    this.duck = false;
    this.talk = 0; // frames for which a song still stays back
    this.ducked = 1; // the song's volume because of it
    this.stats = emptyJitterStats();
    this.mood = { listening: false, singers: new Set() }; // what all streams know: see SpeakerStream
  }

  /** Map of client id -> gain; people who are not in it keep their level. */
  setGains(gains) {
    this.gains = gains;
  }

  get size() {
    return this.streams.size;
  }

  #closeStream(key) {
    const stream = this.streams.get(key);
    if (!stream) return;
    this.streams.delete(key);
    try { stream.decoder.delete(); } catch { /* already released */ }
  }

  #prune(now) {
    for (const [key, stream] of this.streams) {
      if (stream.state === "idle" && now - stream.lastActive > this.idleMs) this.#closeStream(key);
    }
  }

  push(key, voice) {
    const now = this.now();
    let stream = this.streams.get(key);
    if (!stream) {
      if (!voice.data || voice.data.length === 0) return "eos-idle";
      this.#prune(now);
      if (this.streams.size >= this.maxStreams) {
        // Evict the least recently active stream.
        let oldestKey = null;
        let oldest = Infinity;
        for (const [k, s] of this.streams) if (s.lastActive < oldest) { oldest = s.lastActive; oldestKey = k; }
        if (oldestKey !== null) this.#closeStream(oldestKey);
      }
      stream = new SpeakerStream({
        clientID: voice.clientID,
        decoder: this.createDecoder(),
        stats: this.stats,
        options: this.options,
        mood: this.mood,
      });
      stream.whisper = Boolean(voice.whisper);
      this.streams.set(key, stream);
    }
    return stream.push(voice, now);
  }

  /** Where the song's volume goes in this frame. */
  #duckTo(talking) {
    this.talk = talking ? DUCK_HOLD : Math.max(0, this.talk - 1);
    if (this.talk > 0) return Math.max(DUCKED, this.ducked - DUCK_DOWN);
    return Math.min(1, this.ducked + DUCK_UP);
  }

  /**
   * One 20 ms tick: { pcm: Buffer|null, speakers: clientID[], whispers: clientID[], real: number }.
   * `own` is a frame of our own that is heard with the others.
   */
  tick(own = null) {
    const parts = [];
    const songs = [];
    let talking = false;
    const speakers = [];
    const whispers = [];
    let real = 0;
    const now = this.now();
    for (const stream of this.streams.values()) {
      const out = stream.pull(now);
      if (!out) continue;
      const gain = this.gains.get(stream.clientID) ?? 1;
      const part = { pcm: out.pcm, from: gain, to: gain };
      parts.push(part);
      if (stream.steady) songs.push(part);
      else if (out.real && gain > 0 && stream.speaking) talking = true;
      if (out.real) {
        real += 1;
        speakers.push(stream.clientID);
        if (stream.whisper) whispers.push(stream.clientID);
      }
    }
    const from = this.ducked;
    this.ducked = this.#duckTo(this.duck && talking);
    if (from !== 1 || this.ducked !== 1) for (const part of songs) { part.from *= from; part.to *= this.ducked; }
    if (own) parts.push({ pcm: own });
    return { pcm: this.mixdown.mix(parts, this.options.channels), speakers, whispers, real };
  }

  /** Largest current jitter estimate and buffer depth over playing streams. */
  snapshot() {
    let jitterMs = 0;
    let depthFrames = 0;
    let targetFrames = 0;
    let active = 0;
    for (const stream of this.streams.values()) {
      // Jitter and target are kept between talk spurts; depth only while playing.
      jitterMs = Math.max(jitterMs, stream.jitterMs);
      targetFrames = Math.max(targetFrames, stream.target);
      if (stream.state === "idle") continue;
      active += 1;
      depthFrames = Math.max(depthFrames, stream.depth);
    }
    return {
      activeSpeakers: active,
      jitterMs: Math.round(jitterMs * 10) / 10,
      bufferMs: depthFrames * AUDIO_FRAME_MS,
      targetMs: targetFrames * AUDIO_FRAME_MS,
    };
  }

  /** Drop buffered audio and decoder state (output mute, reconnect, backend loss). */
  reset() {
    for (const key of [...this.streams.keys()]) this.#closeStream(key);
  }

  close() {
    this.reset();
  }
}

/**
 * Calls onTick every 20 ms. `setRate` makes it a little faster or slower, to
 * stay with the clock of the loudspeaker, which is never quite the same.
 */
export function createIntervalClock(periodMs = AUDIO_FRAME_MS) {
  let timer = null;
  let nextAt = 0;
  let step = periodMs;
  let reading = false;
  const stalls = { count: 0, longestMs: 0, list: [] };
  return {
    stalls,
    setRate(rate) { step = periodMs / rate; },
    start(onTick) {
      if (timer) return;
      nextAt = performance.now() + step;
      const run = () => {
        reading = false;
        if (!timer) return;
        const now = performance.now();
        let ran = 0;
        while (nextAt <= now + 1 && ran < CATCH_UP) {
          nextAt += step;
          ran += 1;
          try { onTick(); } catch { /* a tick must not kill the clock */ }
        }
        if (now > nextAt + step) nextAt = now + step; // the rest of a long stall is gone
      };
      timer = setInterval(() => {
        const late = performance.now() - nextAt;
        if (late < periodMs * 2) { run(); return; }
        if (reading) return;
        // The whole app was held up. What arrived meanwhile has not been read
        // yet: take it in first, or its place would be filled with guesses.
        reading = true;
        setImmediate(run);
        if (late < STALL_MS) return;
        stalls.count += 1;
        stalls.longestMs = Math.max(stalls.longestMs, Math.round(late));
        stalls.list.push({ at: Date.now() - Math.round(late), ms: Math.round(late) });
        if (stalls.list.length > BREAKS_KEPT) stalls.list.shift();
      }, Math.max(1, Math.floor(periodMs / 2)));
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/** Deterministic clock for tests: call tick(n) to advance n playout slots. */
export function createManualClock() {
  let handler = null;
  return {
    start(onTick) { handler = onTick; },
    stop() { handler = null; },
    tick(n = 1) {
      for (let i = 0; i < n; i += 1) handler?.();
    },
    get running() { return handler !== null; },
  };
}
