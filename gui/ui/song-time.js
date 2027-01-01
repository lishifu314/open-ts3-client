// Where in a song we are. No DOM: the page and the tests use it.

/** Seconds into the song now. `player`: { elapsed, at, playing, duration }. */
export function placeOf(player, now = Date.now()) {
  const place = player.elapsed + (player.playing ? Math.max(0, now - player.at) / 1000 : 0);
  return Math.max(0, player.duration ? Math.min(place, player.duration) : place);
}

/** What comes out of the speaker was sent a little earlier: the buffer against gaps. */
export function lateBy(state) {
  const phone = state?.nativeAudio?.playing ? state.nativeAudio.bufferedMs + state.nativeAudio.latencyMs : 0;
  return Math.min(4, ((state?.voice?.stats?.bufferMs ?? 0) + (phone || 60)) / 1000);
}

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

const SNAP_S = 0.8; // further off than this: somebody has jumped in the song
/**
 * The time of the song without jumps. What we are told is put right all the time,
 * and the buffer that the sound waits in grows and shrinks: following each of
 * these at once would throw the lyrics to and fro. So this one only runs a little
 * faster or slower until it is right again, and never backwards.
 */
export function steadyClock() {
  let shown = null;
  let last = 0;
  return (place, now, running) => {
    const passed = Math.max(0, now - last) / 1000;
    last = now;
    if (shown === null || !running || passed > 1 || Math.abs(place - shown - passed) > SNAP_S) return (shown = place);
    const off = place - (shown + passed);
    shown += passed * (1 + Math.max(-1, Math.min(0.25, off * 1.4))); // at the end of the song it comes to a stop
    return shown;
  };
}

const HOP_S = 0.42;
const APART_S = 0.17; // words that come faster are passed over: hopping on each would only be a flicker
/** Which of the words the flake comes down on: the first of a line always. `starts`: for each line, when its words begin. -> [[line, word], …] */
export function landings(starts) {
  const out = [];
  let last = -Infinity;
  starts.forEach((words, line) => words.forEach((time, word) => {
    if (word && time - last < APART_S) return;
    if (!word && out.length && time - last < APART_S / 2) out.pop();
    out.push([line, word]);
    last = time;
  }));
  return out;
}

const within = (x) => Math.max(0, Math.min(1, x));
/**
 * Where the flake is that hops from word to word: it comes down exactly when a
 * word begins. `times`: when each begins, in order. Nothing of it jumps: what it
 * does while it waits is over when it takes off.
 * -> { from, to, p } with p from 0 to 1 on the way, 0 while it waits on `from`;
 *    `high`: 0 … 1 of a hop, `length`: how long that takes, `turn`: degrees, `flat`: how much it is pressed down, `bob`: 0 … 1, for where there are no words.
 */
export function hop(times, seconds) {
  let low = 0;
  let high = times.length;
  while (low < high) { const middle = (low + high) >> 1; if (times[middle] <= seconds) low = middle + 1; else high = middle; }
  const from = Math.max(0, low - 1);
  const next = low ? times[low] ?? Infinity : times[0];
  const begun = low ? times[from] : -Infinity;
  const length = low ? Math.min(HOP_S, next - begun) : 0;
  const leaves = next - length;
  if (length && seconds > leaves) {
    const p = within((seconds - leaves) / length);
    return { from, to: low, p, high: 4 * p * (1 - p), length, turn: length > 0.3 ? p * 60 : 0, flat: 0, bob: 0 };
  }
  // Waiting: it gives a little when it lands, and sways on a long note. Both have ended before it goes.
  const rest = seconds - begun;
  const left = leaves - seconds;
  const soft = Math.min(0.16, leaves - begun);
  const flat = rest < soft ? 0.2 * within((leaves - begun) / 0.16) * Math.sin((rest / soft) * Math.PI) : 0;
  const calm = within(rest / 0.6) * within(left / 0.3);
  return { from, to: from, p: 0, high: 0, length: 0, turn: Number.isFinite(rest) ? Math.sin(rest * 5) * 12 * calm : 0, flat, bob: Math.abs(Math.sin((seconds * Math.PI) / 0.7)) * within(rest / 0.2) * within(left / 0.2) };
}
