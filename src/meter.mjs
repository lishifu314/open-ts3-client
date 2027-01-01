/** How long something takes: the usual and the longest time of the last ones, in ms. */
export class Meter {
  constructor(size = 500) {
    this.times = new Float64Array(size);
    this.count = 0;
  }

  add(ms) {
    this.times[this.count % this.times.length] = ms;
    this.count += 1;
  }

  /** What `work` gives back; its time is written down. */
  time(work) {
    const from = performance.now();
    try { return work(); } finally { this.add(performance.now() - from); }
  }

  /** { usual, longest }, or null while there is nothing to tell. */
  get summary() {
    const n = Math.min(this.count, this.times.length);
    if (n === 0) return null;
    const sorted = this.times.slice(0, n).sort();
    const round = (ms) => Math.round(ms * 100) / 100;
    return { usual: round(sorted[n >> 1]), longest: round(sorted[n - 1]) };
  }
}
