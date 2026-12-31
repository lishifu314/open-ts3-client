// When each word of a line is sung. NetEase writes, for a line and for each of
// its words, when it starts and how long it takes, in thousandths of a second:
//   [13500,3250](13500,220,0)Snow(13720,350,0)falls
const MAX_LINES = 800;
const NEAR_S = 3; // the same words within this many seconds are the same line
const LOOSE_S = 0.8; // how far a line may be off when all of them are moved together

/** -> [{ time, end, words: [[seconds, how long, text], …] }], in order. */
export function readWords(source) {
  const lines = [];
  for (const raw of String(source ?? "").split(/\r?\n/).slice(0, MAX_LINES)) {
    const head = /^\[(\d+),(\d+)\]/.exec(raw);
    if (!head) continue; // who wrote it, and the like
    const words = [];
    const pattern = /\((\d+),(\d+),-?\d+\)([^(]*(?:\((?!\d+,\d+,)[^(]*)*)/g;
    for (let m = pattern.exec(raw); m && words.length < 200; m = pattern.exec(raw)) {
      const text = m[3].replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 80);
      if (text.trim()) words.push([Number(m[1]) / 1000, Number(m[2]) / 1000, text]); else if (words.length) words.at(-1)[2] += text;
    }
    if (words.length) lines.push({ time: words[0][0], end: (Number(head[1]) + Number(head[2])) / 1000, words });
  }
  return lines.sort((a, b) => a.time - b.time);
}

const plain = (text) => String(text ?? "").toLowerCase().replace(/[\s,.!?'"、，。！？…·~～\-—()（）:：;；]/g, "");
const middle = (numbers) => [...numbers].sort((a, b) => a - b)[numbers.length >> 1] ?? 0;
const ms = (seconds) => Math.max(0, Math.round(seconds * 1000) / 1000);
const moved = (line, by) => ({ time: ms(line.time + by), end: ms(line.end + by), words: line.words.map(([t, d, x]) => [ms(t + by), d, x]) });

/**
 * Puts the words to the lines that they belong to. `same`: the times are of this
 * very recording. Otherwise they may start a little earlier or later, but then
 * all of them; when they do not, it is another recording, and null comes back.
 */
export function addWords(lines, timed, same = true) {
  if (!timed.length) return null;
  if (!lines.length) return same ? timed.map((line) => ({ ...line, text: line.words.map((w) => w[2]).join("").trim(), translation: "" })) : null;
  const byText = new Map();
  for (const line of timed) {
    const key = plain(line.words.map((w) => w[2]).join(""));
    if (key) byText.set(key, [...(byText.get(key) ?? []), line]);
  }
  const nearest = (line, by = 0) => (byText.get(plain(line.text)) ?? []).reduce((best, x) => (!best || Math.abs(x.time + by - line.time) < Math.abs(best.time + by - line.time) ? x : best), null);
  const sung = lines.filter((line) => plain(line.text));
  const pairs = sung.map((line) => [line, nearest(line)]).filter(([line, x]) => x && Math.abs(x.time - line.time) < (same ? NEAR_S : 30));
  if (pairs.length < sung.length * 0.4) return null;
  const by = same ? 0 : middle(pairs.map(([line, x]) => line.time - x.time));
  let fitting = 0;
  const out = lines.map((line) => {
    const found = plain(line.text) ? nearest(line, by) : null;
    if (!found || Math.abs(found.time + by - line.time) > (same ? NEAR_S : LOOSE_S)) return line;
    fitting += 1;
    const { time, end, words } = moved(found, by);
    return { ...line, time, end, words };
  });
  return fitting >= pairs.length * 0.8 ? out.sort((a, b) => a.time - b.time) : null;
}
