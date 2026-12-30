import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const FILE = new URL("../gui/audio-worklet.js", import.meta.url);

/** Load the worklet file into a fake AudioWorkletGlobalScope. */
export function loadPlayback({ file = FILE, sampleRate = 48000, prebufferMs } = {}) {
  const classes = {};
  const scope = vm.createContext({
    sampleRate,
    currentTime: 0,
    ArrayBuffer, Int16Array, Float32Array, Math, Number,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage() {} }; } },
    registerProcessor: (name, cls) => { classes[name] = cls; },
  });
  vm.runInContext(fs.readFileSync(file, "utf8"), scope);
  const node = new classes["ots3-playback"]({ processorOptions: { prebufferMs } });
  return {
    node,
    send: (samples) => node.port.onmessage({ data: samples.buffer }),
    render() {
      const out = [new Float32Array(128), new Float32Array(128)];
      node.process([], [out]);
      scope.currentTime += 128 / sampleRate;
      return out;
    },
    get time() { return scope.currentTime; },
  };
}

test("stereo and mono frames reach the right channels unchanged", () => {
  const p = loadPlayback({ prebufferMs: 40 });
  const stereo = new Int16Array(1920);
  for (let i = 0; i < 960; i += 1) { stereo[i * 2] = 8192; stereo[i * 2 + 1] = -16384; }
  for (let i = 0; i < 3; i += 1) p.send(stereo.slice());
  let out;
  for (let i = 0; i < 6; i += 1) out = p.render();
  assert.equal(out[0][100], 0.25);
  assert.equal(out[1][100], -0.5);
  const m = loadPlayback({ prebufferMs: 40 });
  for (let i = 0; i < 3; i += 1) m.send(new Int16Array(960).fill(8192));
  for (let i = 0; i < 6; i += 1) out = m.render();
  assert.equal(out[0][100], 0.25);
  assert.equal(out[1][100], 0.25);
});

test("late delivery deepens the prebuffer; a normal pause does not", () => {
  const p = loadPlayback({ prebufferMs: 40 });
  const frame = () => new Int16Array(960).fill(8192);
  const run = (s) => { const end = p.time + s; while (p.time < end) p.render(); };
  p.send(frame()); p.send(frame());
  run(0.06); // dry for ~20 ms
  p.send(frame()); p.send(frame()); p.send(frame());
  assert.equal(p.node.underruns, 1);
  assert.equal(p.node.prebuffer, 960 * 3);
  run(1); // silence between two sentences
  p.send(frame());
  assert.equal(p.node.underruns, 1);
});

test("running dry fades out instead of clicking", () => {
  const p = loadPlayback({ prebufferMs: 40 });
  p.send(new Int16Array(960).fill(16384)); p.send(new Int16Array(960).fill(16384));
  let prev = 0; let maxStep = 0;
  for (let i = 0; i < 40; i += 1) for (const v of p.render()[0]) { maxStep = Math.max(maxStep, Math.abs(v - prev)); prev = v; }
  assert.equal(prev, 0);
  assert.ok(maxStep < 0.01, `step ${maxStep}`);
});
