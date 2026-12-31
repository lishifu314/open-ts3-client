// Where in a song we are. No DOM: the page and the tests use it.

/** Seconds into the song now. `player`: { elapsed, at, playing, duration }. */
export function placeOf(player, now = Date.now()) {
  const place = player.elapsed + (player.playing ? Math.max(0, now - player.at) / 1000 : 0);
  return Math.max(0, player.duration ? Math.min(place, player.duration) : place);
}

/** What comes out of the speaker was sent a little earlier: the buffer against gaps. */
export const lateBy = (state) => Math.min(2, ((state?.voice?.stats?.bufferMs ?? 0) + 60) / 1000);

/** The line that is being sung: its index, or -1 before the first. */
export function lineAt(lines, seconds) {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle].time <= seconds + 0.05) low = middle + 1; else high = middle;
  }
  return low - 1;
}

/** 187 -> "3:07" */
export function minutes(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** What comes after the song that plays: [[song, its place in the whole list], …], and what is before it. */
export function around(player) {
  const all = (player?.queue ?? []).map((song, i) => [song, i]);
  const at = player?.index ?? -1;
  return { before: at > 0 ? all.slice(0, at) : [], after: all.slice(at + 1) };
}

const HOP_S = 0.42;
/**
 * Where the flake is that hops from word to word: it comes down exactly when a
 * word begins. `times`: when each begins, in order.
 * -> { from, to, p } with p from 0 to 1 on the way, or p 0 while it waits on `from`; `rest`: for how long it has.
 */
export function hop(times, seconds) {
  let low = 0;
  let high = times.length;
  while (low < high) { const middle = (low + high) >> 1; if (times[middle] <= seconds) low = middle + 1; else high = middle; }
  const from = low - 1;
  const next = times[low];
  if (from < 0) return { from: 0, to: 0, p: 0, rest: 0, waiting: true };
  if (next === undefined) return { from, to: from, p: 0, rest: seconds - times[from] };
  const length = Math.min(HOP_S, next - times[from]);
  const p = length > 0 ? (seconds - (next - length)) / length : 0;
  return p > 0 ? { from, to: low, p, rest: 0, length } : { from, to: from, p: 0, rest: seconds - times[from] };
}
