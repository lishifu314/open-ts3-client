// The sounds of the sound board, made from nothing but arithmetic: no recordings
// and no licences.   node scripts/make-sounds.mjs [name …]
import fs from "node:fs";
import { encodeOgg } from "../src/opus/ogg.mjs";
import { levelled } from "../src/gui/sounds.mjs";
import { SOUNDS } from "../gui/ui/sound-names.js";

const RATE = 48_000;
const TAU = Math.PI * 2;

let seed = 7;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const between = (a, b) => a + random() * (b - a);

const saw = (p) => 2 * (p - Math.floor(p)) - 1;
const square = (p) => (p - Math.floor(p) < 0.5 ? 1 : -1);
const triangle = (p) => 1 - 4 * Math.abs(p - Math.floor(p) - 0.5);
const sine = (p) => Math.sin(TAU * p);

/** Second-order filter; the frequency may move. */
function filter(kind, q = 0.707) {
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  return (x, frequency) => {
    const w = (TAU * Math.min(frequency, RATE * 0.45)) / RATE;
    const a = Math.sin(w) / (2 * q);
    const c = Math.cos(w);
    const [b0, b1, b2] = kind === "low" ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : kind === "high" ? [(1 + c) / 2, -1 - c, (1 + c) / 2] : [a, 0, -a];
    const y = (b0 * x + b1 * x1 + b2 * x2 + 2 * c * y1 - (1 - a) * y2) / (1 + a);
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  };
}

class Tape {
  constructor(seconds) {
    this.n = Math.round(seconds * RATE);
    this.left = new Float64Array(this.n);
    this.right = new Float64Array(this.n);
  }

  /** `sound(t)` from `at` for `length` seconds; `pan` from -1 to 1. */
  add(at, length, sound, { gain = 1, pan = 0, attack = 0.002, release = 0.01 } = {}) {
    const from = Math.round(at * RATE);
    const n = Math.round(length * RATE);
    const l = gain * Math.cos(((pan + 1) * Math.PI) / 4) * 1.2;
    const r = gain * Math.sin(((pan + 1) * Math.PI) / 4) * 1.2;
    for (let i = 0; i < n && from + i < this.n; i += 1) {
      const t = i / RATE;
      const v = sound(t) * Math.min(1, t / attack, (length - t) / release);
      this.left[from + i] += v * l;
      this.right[from + i] += v * r;
    }
    return this;
  }

  /** A room around it: echoes that get lost in each other. */
  room(amount = 0.2, seconds = 0.8, tone = 5000) {
    const wet = [this.left, this.right].map((side, s) => {
      const out = new Float64Array(this.n);
      for (const [ms, k] of [[29.7, 1], [37.1, 0.9], [41.1, 0.85], [43.7, 0.8]]) {
        const d = Math.round(((ms + s * 1.3) * RATE) / 1000);
        const back = 10 ** ((-3 * d) / RATE / seconds);
        const line = new Float64Array(this.n);
        const damp = filter("low");
        for (let i = 0; i < this.n; i += 1) { line[i] = side[i] + (i >= d ? damp(line[i - d], tone) * back : 0); out[i] += (i >= d ? line[i - d] : 0) * k * 0.3; }
      }
      for (const ms of [5, 1.7]) {
        const d = Math.round(((ms + s * 0.3) * RATE) / 1000);
        const line = new Float64Array(this.n);
        for (let i = 0; i < this.n; i += 1) { const old = i >= d ? line[i - d] : 0; line[i] = out[i] + old * 0.7; out[i] = old - line[i] * 0.7; }
      }
      return out;
    });
    for (let i = 0; i < this.n; i += 1) { this.left[i] += wet[0][i] * amount; this.right[i] += wet[1][i] * amount; }
    return this;
  }

  /** Warmer and denser. */
  drive(k) {
    for (const side of [this.left, this.right]) for (let i = 0; i < this.n; i += 1) side[i] = Math.tanh(side[i] * k) / Math.tanh(k);
    return this;
  }

  pcm() {
    const out = Buffer.alloc(this.n * 4);
    let peak = 0;
    for (let i = 0; i < this.n; i += 1) peak = Math.max(peak, Math.abs(this.left[i]), Math.abs(this.right[i]));
    for (let i = 0; i < this.n; i += 1) { out.writeInt16LE(Math.round((this.left[i] / peak) * 30000), i * 4); out.writeInt16LE(Math.round((this.right[i] / peak) * 30000), i * 4 + 2); }
    return out;
  }
}

const decay = (t, seconds) => Math.exp((-6.9 * t) / seconds); // -60 dB after `seconds`
/** A tone whose frequency moves: the phase is the sum of it. */
function moving(shape, frequency, level) {
  let phase = 0;
  return (t) => { phase += frequency(t) / RATE; return shape(phase) * level(t); };
}
const noise = (kind, frequency, level, q) => { const f = filter(kind, q); return (t) => f(random() * 2 - 1, typeof frequency === "function" ? frequency(t) : frequency) * level(t); };

const tom = (tape, at, from, to, length, gain = 1, pan = 0) => tape
  .add(at, length, moving(sine, (t) => to + (from - to) * Math.exp(-t * 26), (t) => decay(t, length)), { gain, pan })
  .add(at, 0.03, noise("band", 1800, (t) => decay(t, 0.03), 0.8), { gain: gain * 0.7, pan });
const crash = (tape, at, length, gain = 0.5) => {
  for (const pan of [-0.7, 0.7]) {
    tape.add(at, length, noise("high", 4200, (t) => decay(t, length) + 0.6 * decay(t, 0.12)), { gain: gain * 0.8, pan });
    for (const f of [3170, 4390, 5230, 6710, 8130]) tape.add(at, length * 0.8, moving(square, () => f * between(0.999, 1.001), (t) => decay(t, length * 0.7)), { gain: gain * 0.035, pan });
  }
  return tape;
};
/** A bell: partials that are no multiples, the high ones fade first. */
const bell = (tape, at, f, length, gain = 1, pan = 0) => {
  for (const [ratio, level, part] of [[1, 1, 1], [2.01, 0.5, 0.7], [2.76, 0.34, 0.5], [5.4, 0.2, 0.28], [8.93, 0.09, 0.14]]) if (f * ratio < 19_000) tape.add(at, length * part, moving(sine, () => f * ratio, (t) => decay(t, length * part)), { gain: gain * level * 0.5, pan });
  return tape;
};
/** Brass: many overtones, and a filter that opens while the note swells. */
const brass = (tape, at, f, length, { gain = 1, vibrato = 0, bend = () => 1, bright = 2600, swell = 0.05 } = {}) => {
  for (const [detune, pan] of [[0.996, -0.35], [1, 0], [1.0045, 0.35]]) {
    const low = filter("low", 1.1);
    const tone = moving(saw, (t) => f * detune * bend(t) * (1 + vibrato * Math.min(1, t * 2.5) * Math.sin(TAU * 5.6 * t)), () => 1);
    tape.add(at, length, (t) => low(tone(t), 300 + bright * Math.min(1, t / swell) * (0.75 + 0.25 * decay(t, 0.5))), { gain: gain * 0.42, pan, attack: 0.016, release: 0.06 });
  }
  return tape;
};

const recipes = {
  drum() {
    const t = new Tape(1.75);
    tom(t, 0, 330, 150, 0.26, 0.9, -0.25); tom(t, 0.17, 230, 95, 0.34, 1, 0.25);
    tom(t, 0.42, 150, 52, 0.36, 1.1);
    return crash(t, 0.42, 1.25, 0.62).room(0.14, 0.7);
  },
  clap() {
    const t = new Tape(3.1);
    const people = Array.from({ length: 26 }, () => ({ pan: between(-0.9, 0.9), f: between(900, 2300), every: between(0.17, 0.25), start: between(0, 0.35), loud: between(0.35, 1) }));
    for (const one of people) for (let at = one.start; at < 2.75; at += one.every * between(0.9, 1.12)) {
      const swell = Math.min(1, 0.35 + at * 1.4) * Math.min(1, (2.95 - at) / 0.9);
      t.add(at, 0.05, noise("band", one.f * between(0.92, 1.08), (s) => decay(s, 0.045) + 0.5 * decay(s, 0.012), 1.3), { gain: one.loud * swell, pan: one.pan, attack: 0.0005 });
    }
    return t.room(0.5, 0.9, 6000);
  },
  horn() {
    const t = new Tape(1.75);
    for (const [at, length] of [[0, 0.13], [0.17, 0.13], [0.34, 0.13], [0.53, 1.0]]) for (const [f, pan] of [[415, -0.4], [522, 0], [622, 0.4], [419, 0.1]]) {
      const low = filter("low", 1.6);
      const tone = moving(saw, (s) => f * (1 - 0.10 * Math.max(0, (s - length + 0.16) / 0.16) ** 2) * (1 - 0.03 * decay(s, 0.09)), () => 1);
      t.add(at, length, (s) => low(tone(s), 4300), { gain: 0.32, pan, attack: 0.006, release: 0.05 });
    }
    return t.drive(2.2).room(0.16, 0.6);
  },
  win() {
    const t = new Tape(2.5);
    for (const [at, f, length] of [[0, 392, 0.15], [0.15, 523.25, 0.15], [0.3, 659.25, 0.15], [0.46, 784, 0.32], [0.8, 659.25, 0.13]]) brass(t, at, f, length, { gain: 0.8, bright: 4200, swell: 0.03 });
    for (const [f, g] of [[261.6, 0.55], [523.25, 0.5], [659.25, 0.5], [784, 0.55], [1046.5, 0.5]]) brass(t, 0.95, f, 1.15, { gain: g, vibrato: 0.006, bright: 4600, swell: 0.06 });
    crash(t, 0.95, 1.3, 0.24);
    return t.room(0.26, 1.2);
  },
  lose() {
    const t = new Tape(3.05);
    const wah = (at, f, length, extra) => brass(t, at, f, length, { gain: 1, vibrato: 0.012, bright: 1500, swell: 0.16, ...extra });
    wah(0, 293.7, 0.38, { bend: (s) => 1 - 0.03 * decay(s, 0.12) }); wah(0.46, 277.2, 0.38, { bend: (s) => 1 - 0.03 * decay(s, 0.12) }); wah(0.92, 261.6, 0.38, { bend: (s) => 1 - 0.03 * decay(s, 0.12) });
    wah(1.38, 246.9, 1.4, { vibrato: 0.034, bend: (s) => 1 - 0.09 * Math.max(0, s - 0.7) });
    return t.room(0.18, 0.8);
  },
  roll() {
    const t = new Tape(3.0);
    for (let at = 0, i = 0; at < 1.72; at += 0.034 * between(0.93, 1.07), i += 1) {
      const g = 0.13 + 0.75 * (at / 1.72) ** 1.7;
      const pan = i % 2 ? 0.2 : -0.2;
      t.add(at, 0.09, noise("band", 3300, (s) => decay(s, 0.08), 0.6), { gain: g, pan }).add(at, 0.08, moving(sine, (s) => 190 + 90 * Math.exp(-s * 60), (s) => decay(s, 0.07)), { gain: g * 0.55, pan });
    }
    tom(t, 1.78, 160, 50, 0.45, 1.2); crash(t, 1.78, 1.15, 0.72);
    for (const [i, f] of [1046.5, 1318.5, 1568, 2093].entries()) bell(t, 1.8 + i * 0.05, f, 1.0, 0.36, i * 0.3 - 0.45);
    return t.room(0.18, 0.8);
  },
  right() {
    const t = new Tape(1.35);
    bell(t, 0, 1046.5, 0.8, 1, -0.2); bell(t, 0.14, 1568, 1.15, 1, 0.2);
    return t.room(0.22, 0.8);
  },
  wrong() {
    const t = new Tape(1.0);
    for (const [at, length] of [[0, 0.2], [0.27, 0.62]]) for (const [f, pan] of [[116.5, -0.3], [123.5, 0.3], [233, 0]]) { const low = filter("low"); const tone = moving(square, () => f, () => 1); t.add(at, length, (s) => low(tone(s), 2300), { gain: 0.3, pan, attack: 0.004, release: 0.02 }); }
    return t.drive(1.6);
  },
  count() {
    const t = new Tape(2.55);
    for (const at of [0, 0.6, 1.2]) t.add(at, 0.16, moving(triangle, () => 740, (s) => 0.35 + 0.65 * decay(s, 0.25)), { gain: 0.8, release: 0.03 }).add(at, 0.16, moving(sine, () => 1480, (s) => decay(s, 0.16)), { gain: 0.3 });
    for (const [f, g] of [[1110, 0.7], [1665, 0.3], [2220, 0.2]]) t.add(1.8, 0.62, moving(triangle, () => f, (s) => 0.45 + 0.55 * decay(s, 0.5)), { gain: g, release: 0.18 });
    return t.room(0.12, 0.5);
  },
  cricket() {
    const t = new Tape(3.0);
    t.add(0, 3, noise("band", 900, () => 1, 0.5), { gain: 0.012, attack: 0.3, release: 0.4 });
    for (const [at, f, pan, g] of [[0.1, 4350, -0.4, 1], [0.95, 4350, -0.4, 1], [1.8, 4350, -0.4, 1], [0.52, 4760, 0.6, 0.42], [1.4, 4760, 0.6, 0.42], [2.24, 4760, 0.6, 0.42]]) for (let i = 0; i < 8; i += 1) t.add(at + i * 0.047, 0.032, moving(sine, (s) => f * (1 + 0.012 * s * 30), (s) => Math.sin((Math.PI * s) / 0.032)), { gain: g * (0.6 + 0.4 * Math.sin((Math.PI * (i + 1)) / 9)), pan });
    return t.room(0.12, 0.5);
  },
  slide() {
    const t = new Tape(1.85);
    const pitch = (s) => 1650 * Math.exp(-s * 1.75) * (1 + 0.018 * Math.sin(TAU * 7 * s));
    t.add(0, 1.02, moving(sine, pitch, () => 1), { gain: 0.8, attack: 0.03, release: 0.03 }).add(0, 1.02, moving(sine, (s) => pitch(s) * 2, () => 1), { gain: 0.12, attack: 0.03 }).add(0, 1.02, noise("band", (s) => pitch(s) * 1.5, () => 1, 2), { gain: 0.16, attack: 0.03 });
    tom(t, 1.08, 210, 62, 0.4, 1.35);
    t.add(1.08, 0.35, noise("low", 1100, (s) => decay(s, 0.22)), { gain: 0.9 });
    tom(t, 1.29, 260, 130, 0.16, 0.45, 0.3); tom(t, 1.42, 280, 150, 0.12, 0.25, 0.4);
    return t.room(0.12, 0.5);
  },
  boing() {
    const t = new Tape(1.35);
    const pitch = (s) => 150 + 120 * Math.min(1, s * 5) + 145 * Math.exp(-s * 2.4) * Math.sin(TAU * (13 * s - 2.2 * s * s));
    t.add(0, 1.3, moving(triangle, pitch, (s) => decay(s, 1.35)), { gain: 0.8, attack: 0.003, release: 0.1 }).add(0, 1.1, moving(sine, (s) => pitch(s) * 3.02, (s) => decay(s, 0.75)), { gain: 0.3, pan: 0.3 }).add(0, 0.9, moving(sine, (s) => pitch(s) * 5.4, (s) => decay(s, 0.4)), { gain: 0.16, pan: -0.3 });
    return t.room(0.12, 0.5);
  },
  boom() {
    const t = new Tape(2.7);
    for (const pan of [-0.6, 0.6]) t.add(0, 2.6, noise("low", (s) => 90 + 3600 * Math.exp(-s * 6), (s) => 1.4 * decay(s, 2.3) + 0.6 * decay(s, 0.2), 0.8), { gain: 1.5, pan, attack: 0.001, release: 0.4 });
    t.add(0, 1.7, moving(sine, (s) => 34 + 92 * Math.exp(-s * 7), (s) => decay(s, 1.5)), { gain: 1.5 }).add(0, 0.03, noise("high", 2500, (s) => decay(s, 0.03)), { gain: 1.4 });
    for (let i = 0; i < 26; i += 1) { const at = 0.25 + random() ** 1.6 * 1.7; t.add(at, 0.05, noise("band", between(300, 2200), (s) => decay(s, 0.05), 2), { gain: 0.5 * (1 - at / 2.4), pan: between(-0.9, 0.9) }); }
    return t.drive(2.6).room(0.22, 1.2, 2600);
  },
  laser() {
    const t = new Tape(0.95);
    for (const [i, at] of [0, 0.2, 0.4].entries()) {
      const sweep = (s) => 170 + 2900 * Math.exp(-s * 17);
      t.add(at, 0.24, moving(square, sweep, (s) => decay(s, 0.26)), { gain: 0.3, pan: i * 0.5 - 0.5 }).add(at, 0.24, moving(sine, sweep, (s) => decay(s, 0.3)), { gain: 0.7, pan: i * 0.5 - 0.5 });
    }
    return t.room(0.2, 0.6);
  },
  siren() {
    const t = new Tape(3.0);
    const pitch = (s) => 620 + 420 * (0.5 - 0.5 * Math.cos(TAU * 0.68 * s));
    for (const [ratio, g, pan] of [[1, 0.6, 0], [1.004, 0.3, -0.5], [2, 0.16, 0.4]]) { const low = filter("low"); const tone = moving(saw, (s) => pitch(s) * ratio, () => 1); t.add(0, 2.94, (s) => low(tone(s), 2700), { gain: g, pan, attack: 0.05, release: 0.12 }); }
    return t.room(0.2, 0.8);
  },
  heart() {
    const t = new Tape(2.75);
    for (const at of [0, 0.86, 1.72]) for (const [d, f, g] of [[0, 78, 1], [0.24, 96, 0.72]]) t.add(at + d, 0.3, moving(sine, (s) => f * (0.62 + 0.9 * Math.exp(-s * 30)), (s) => decay(s, 0.26)), { gain: g, attack: 0.006 })
      .add(at + d, 0.2, moving(sine, (s) => f * 2.6 * (0.75 + 0.5 * Math.exp(-s * 24)), (s) => decay(s, 0.15)), { gain: g * 0.6, attack: 0.004 }).add(at + d, 0.06, noise("low", 520, (s) => decay(s, 0.05)), { gain: g * 0.9 });
    return t.drive(3.2); // its overtones are what a small speaker can play
  },
  coin() {
    const t = new Tape(0.95);
    for (const [i, f] of [1396.9, 1760, 2093].entries()) t.add(i * 0.062, i === 2 ? 0.7 : 0.075, moving(square, () => f, (s) => (i === 2 ? decay(s, 0.75) : 1)), { gain: 0.24, release: 0.012 }).add(i * 0.062, i === 2 ? 0.75 : 0.075, moving(sine, () => f * 2, (s) => (i === 2 ? decay(s, 0.6) : 1)), { gain: 0.2 });
    return t.room(0.12, 0.5);
  },
  snow() {
    const t = new Tape(3.4);
    const notes = [1568, 1760, 2093, 2349, 2637, 3136, 3520];
    for (const [i, at] of [0, 0.13, 0.22, 0.41, 0.55, 0.78, 0.92, 1.2, 1.55, 1.95].entries()) bell(t, at, notes[(i * 3 + (i >> 1)) % notes.length], between(1.2, 1.9), between(0.35, 0.8), between(-0.8, 0.8));
    return t.room(0.42, 1.6, 9000);
  },
};

const only = process.argv.slice(2);
for (const [name] of SOUNDS) {
  if (only.length && !only.includes(name)) continue;
  seed = [...name].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) >>> 0;
  const pcm = levelled(recipes[name]().pcm(), 2);
  const file = encodeOgg(pcm, 2, { bitsPerSecond: 80_000 });
  fs.writeFileSync(new URL(`../gui/sounds/${name}.opus`, import.meta.url), file);
  if (process.env.WAV) fs.writeFileSync(`${process.env.WAV}/${name}.pcm`, pcm);
  console.log(name.padEnd(9), `${(pcm.length / 4 / RATE).toFixed(2)} s`, `${file.length} B`);
}
