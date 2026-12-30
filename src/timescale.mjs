// Pitch-synchronous time stretching for 48 kHz signed 16-bit PCM (WSOLA, the
// same idea as WebRTC NetEq's accelerate / expand). Audio is made longer or
// shorter by whole pitch periods, so joins line up with the voice's waveform;
// repeating or dropping fixed 20 ms blocks sounds grainy.
// All functions take and return interleaved Int16Array.

const MIN_LAG = 120; // 2.5 ms (400 Hz)
const MAX_LAG = 720; // 15 ms (67 Hz)
const STEP = 4; // coarse search on every 4th sample
const SILENT = 8 * 8; // mean square below which there is nothing to align

function toMono(x, channels) {
  if (channels === 1) return x;
  const out = new Float32Array(x.length / channels);
  for (let i = 0; i < out.length; i += 1) out[i] = (x[i * 2] + x[i * 2 + 1]) / 2;
  return out;
}

export function meanSquare(x) {
  let sum = 0;
  for (let i = 0; i < x.length; i += 1) sum += x[i] * x[i];
  return x.length ? sum / x.length : 0;
}

/** Normalized correlation of m[a..a+n) and m[b..b+n), sampled every `step`. */
function similarity(m, a, b, n, step) {
  let xy = 0; let xx = 1; let yy = 1;
  for (let i = 0; i < n; i += step) {
    const p = m[a + i]; const q = m[b + i];
    xy += p * q; xx += p * p; yy += q * q;
  }
  return xy / Math.sqrt(xx * yy);
}

/** Lag in [MIN_LAG, maxLag] where m[at..] looks most like m[at - lag..] (or at + lag). */
function bestLag(m, at, direction, window, maxLag) {
  let best = -2; let lag = MIN_LAG;
  for (let l = MIN_LAG; l <= maxLag; l += STEP) {
    const s = similarity(m, at, at + direction * l, window, STEP);
    if (s > best) { best = s; lag = l; }
  }
  const centre = lag;
  for (let l = Math.max(MIN_LAG, centre - STEP); l <= Math.min(maxLag, centre + STEP); l += 1) {
    const s = similarity(m, at, at + direction * l, window, 1);
    if (s > best) { best = s; lag = l; }
  }
  return { lag, similarity: best };
}

/** Join: from[..] fades into to[..] over n frames; writes into out at `at`. */
function crossfadeInto(out, at, from, fromAt, to, toAt, n, ch) {
  for (let i = 0; i < n; i += 1) {
    const k = (i + 0.5) / n;
    for (let c = 0; c < ch; c += 1) {
      out[(at + i) * ch + c] = Math.round(from[(fromAt + i) * ch + c] * (1 - k) + to[(toAt + i) * ch + c] * k);
    }
  }
}

/** Remove one pitch period from x; null when no join would be clean enough. */
export function shorten(x, channels = 1, minSimilarity = 0.85) {
  const n = x.length / channels;
  const window = 480;
  const maxLag = Math.min(MAX_LAG, n - window);
  if (maxLag < MIN_LAG) return null;
  let lag = maxLag;
  if (meanSquare(x) > SILENT) {
    const found = bestLag(toMono(x, channels), 0, 1, window, maxLag);
    if (found.similarity < minSimilarity) return null;
    lag = found.lag;
  }
  const out = new Int16Array((n - lag) * channels);
  crossfadeInto(out, 0, x, 0, x, lag, window, channels);
  out.set(x.subarray((lag + window) * channels), window * channels);
  return out;
}

/** Repeat one pitch period inside x; null when no join would be clean enough. */
export function lengthen(x, channels = 1, minSimilarity = 0.85) {
  const n = x.length / channels;
  const window = 240;
  const at = n - window;
  const maxLag = Math.min(MAX_LAG, at);
  if (maxLag < MIN_LAG) return null;
  let lag = maxLag;
  if (meanSquare(x) > SILENT) {
    const found = bestLag(toMono(x, channels), at, -1, window, maxLag);
    if (found.similarity < minSimilarity) return null;
    lag = found.lag;
  }
  const out = new Int16Array((n + lag) * channels);
  out.set(x.subarray(0, at * channels), 0);
  crossfadeInto(out, at, x, at, x, at - lag, window, channels);
  out.set(x.subarray((at - lag + window) * channels), (at + window) * channels);
  return out;
}

/**
 * Continue `history` for at least `need` frames by repeating its last pitch
 * period. The result is a whole number of periods, so the real audio that
 * follows `history` can be appended afterwards in phase.
 */
export function extend(history, need, channels = 1) {
  const n = history.length / channels;
  const window = 480;
  if (n < window + MIN_LAG || meanSquare(history) <= SILENT) return new Int16Array(need * channels);
  const maxLag = Math.min(MAX_LAG, n - window);
  const { lag } = bestLag(toMono(history, channels), n - window, -1, window, maxLag);
  const total = Math.ceil(need / lag) * lag;
  const out = new Int16Array(total * channels);
  // Smooth the seam inside the period: its end leans toward what preceded it.
  const period = history.slice((n - lag) * channels);
  const seam = Math.min(96, n - lag);
  for (let i = 0; i < seam; i += 1) {
    const k = (i + 1) / (seam + 1);
    for (let c = 0; c < channels; c += 1) {
      const p = (lag - seam + i) * channels + c;
      const before = history[(n - lag - seam + i) * channels + c];
      period[p] = Math.round(period[p] * (1 - k) + before * k);
    }
  }
  for (let i = 0; i < out.length; i += 1) out[i] = period[i % period.length];
  return out;
}
