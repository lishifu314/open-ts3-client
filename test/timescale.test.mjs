import assert from "node:assert/strict";
import test from "node:test";
import { extend, lengthen, shorten } from "../src/timescale.mjs";

const PERIOD = 240; // 200 Hz
const tone = (n, channels = 1) => {
  const x = new Int16Array(n * channels);
  for (let i = 0; i < n; i += 1) {
    const v = Math.round(8000 * Math.sin((2 * Math.PI * i) / PERIOD));
    for (let c = 0; c < channels; c += 1) x[i * channels + c] = c === 0 ? v : -v / 2;
  }
  return x;
};
/** Largest second difference: a phase jump at a join would stand out. */
const roughness = (x) => { let m = 0; for (let i = 2; i < x.length; i += 1) m = Math.max(m, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2])); return m; };

test("shorten and lengthen change a tone by whole periods with inaudible joins", () => {
  const x = tone(1920);
  const base = roughness(x);
  const a = shorten(x); const b = lengthen(tone(960));
  assert.equal((1920 - a.length) % PERIOD, 0);
  assert.equal((b.length - 960) % PERIOD, 0);
  assert.ok(a.length < 1920 && b.length > 960);
  assert.ok(roughness(a) <= base + 4 && roughness(b) <= base + 4);
});

test("extend continues a voice in phase, so the late frame joins on smoothly", () => {
  const x = tone(4000);
  const history = x.slice(0, 1920);
  const ext = extend(history, 960);
  assert.ok(ext.length >= 960);
  assert.equal(ext.length % PERIOD, 0);
  const joined = new Int16Array([...history, ...ext, ...x.slice(1920, 2880)]);
  assert.ok(roughness(joined) <= roughness(x) + 60, `roughness ${roughness(joined)}`);
});

test("stereo keeps its channels, noise is left alone, silence stays silent", () => {
  const s = shorten(tone(1920, 2), 2);
  for (let i = 0; i < s.length; i += 2) assert.ok(Math.abs(s[i + 1] + s[i] / 2) <= 2);
  let seed = 1;
  const noise = Int16Array.from({ length: 1920 }, () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 16000) - 8000);
  assert.equal(shorten(noise), null);
  assert.ok(extend(new Int16Array(1920), 960).every((v) => v === 0));
});
