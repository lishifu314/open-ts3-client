// Several voices as one, without the crackle of a sum that is too loud.
//
// A song is mastered to full scale, so with every word on top of it the sum goes
// past what 16 bits hold; cut off there it crackles. Here the whole is turned
// down for that moment instead, and comes back within a quarter of a second.

const CEILING = 32_000;
const BLOCK = 120; // 2.5 ms: the volume is set at the ends of these
const BACK = 0.01; // share of the way back to full volume per block
const QUICK = 24; // half a millisecond, for a peak at the very beginning of a frame

/** 16-bit samples of some bytes; copies them when they are not aligned. */
export function samplesOf(buf) {
  const b = buf.byteOffset % 2 === 0 ? buf : Buffer.from(Uint8Array.from(buf).buffer);
  return new Int16Array(b.buffer, b.byteOffset, b.length / 2);
}

export class Mixdown {
  constructor() {
    this.gain = 1; // at the end of the last frame
    this.held = 0; // frames that had to be turned down
  }

  /** `parts` are frames of one size, { pcm, from, to } with their own volume from..to. null without any. */
  mix(parts, channels = 1) {
    if (parts.length === 0) { this.gain = 1; return null; }
    const plain = (p) => (p.from ?? 1) === 1 && (p.to ?? 1) === 1;
    if (parts.length === 1 && this.gain > 0.999 && plain(parts[0])) { this.gain = 1; return Buffer.from(parts[0].pcm); }

    const length = parts[0].pcm.length / 2;
    const frames = length / channels;
    const sum = new Float32Array(length);
    for (const part of parts) {
      const x = samplesOf(part.pcm);
      const from = part.from ?? 1;
      const step = ((part.to ?? 1) - from) / frames;
      if (from === 1 && step === 0) for (let i = 0; i < length; i += 1) sum[i] += x[i];
      else for (let i = 0, g = from; i < length; g += step) for (let c = 0; c < channels; c += 1, i += 1) sum[i] += x[i] * g;
    }

    const blocks = Math.ceil(frames / BLOCK);
    const most = new Float64Array(blocks + 1).fill(1); // the volume that each block can take
    for (let b = 0; b < blocks; b += 1) {
      let peak = 0;
      const end = Math.min(length, (b + 1) * BLOCK * channels);
      for (let i = b * BLOCK * channels; i < end; i += 1) { const v = sum[i] < 0 ? -sum[i] : sum[i]; if (v > peak) peak = v; }
      if (peak > CEILING) most[b] = CEILING / peak;
    }

    const out = new Int16Array(length);
    let g = this.gain;
    let turned = false;
    for (let b = 0; b < blocks; b += 1) {
      const first = b * BLOCK;
      const n = Math.min(BLOCK, frames - first);
      const to = Math.min(most[b], most[b + 1], g + (1 - g) * BACK);
      // Only a frame's first block can find the volume too high: the one before it could not know.
      const quick = g > most[b] ? QUICK : 0;
      if (to < 0.999) turned = true;
      for (let k = 0; k < n; k += 1) {
        const now = k < quick ? g + ((most[b] - g) * (k + 1)) / quick : quick ? most[b] + ((to - most[b]) * (k - quick + 1)) / (n - quick) : g + ((to - g) * (k + 1)) / n;
        for (let c = 0; c < channels; c += 1) {
          const i = (first + k) * channels + c;
          const v = Math.round(sum[i] * now);
          out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
        }
      }
      g = to;
    }
    this.gain = g;
    if (turned) this.held += 1;
    return Buffer.from(out.buffer);
  }
}
