// When each word of a line is sung. Two places write that down, both in
// thousandths of a second, for a line and for each of its words, when it starts
// and how long it takes:
//   NetEase  [13500,3250](13500,220,0)Snow(13720,350,0)falls
//   Kugou    [13500,3250]<0,220,0>Snow<220,350,0>falls     (from the line's start)
// For the songs that neither has, a guess: the words share the time of their line.
import { inflateSync } from "node:zlib";

const MAX_LINES = 800;
const NEAR_S = 1.2; // a translation belongs to the line that starts within this
const CLOSE_S = 0.45; // lines of two versions that start together
const FAR_S = 25; // how much earlier or later another version may begin

const clean = (text) => text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 80);
function read(source, pattern, absolute) {
  const lines = [];
  for (const raw of String(source ?? "").split(/\r?\n/).slice(0, MAX_LINES)) {
    const head = /^\[(\d+),(\d+)\]/.exec(raw);
    if (!head) continue; // who wrote it, and the like
    const from = absolute ? 0 : Number(head[1]);
    const words = [];
    for (const m of raw.slice(head[0].length).matchAll(pattern)) {
      const text = clean(m[3]);
      if (text.trim()) words.push([(from + Number(m[1])) / 1000, Number(m[2]) / 1000, text]); else if (words.length) words.at(-1)[2] += text;
      if (words.length >= 200) break;
    }
    if (words.length) lines.push({ time: words[0][0], end: (Number(head[1]) + Number(head[2])) / 1000, words });
  }
  return lines.sort((a, b) => a.time - b.time);
}
/** Both: -> [{ time, end, words: [[seconds, how long, text], …] }], in order. */
export const readWords = (yrc) => read(yrc, /\((\d+),(\d+),-?\d+\)([^(]*(?:\((?!\d+,\d+,)[^(]*)*)/g, true);
const readKrc = (krc) => read(krc, /<(\d+),(\d+),-?\d+>([^<]*(?:<(?!\d+,\d+,)[^<]*)*)/g, false);

const KRC_KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
/** Kugou packs its files: "krc1", then deflated and mixed with a fixed key. */
export function openKrc(base64) {
  const bytes = Buffer.from(String(base64 ?? ""), "base64");
  if (bytes.subarray(0, 4).toString("latin1") !== "krc1") return [];
  try { return readKrc(inflateSync(bytes.subarray(4).map((byte, i) => byte ^ KRC_KEY[i % 16]), { maxOutputLength: 2_000_000 }).toString("utf8")); } catch { return []; }
}

/* ---------------- putting the two together ---------------- */

const ms = (seconds) => Math.max(0, Math.round(seconds * 1000) / 1000);
const plain = (text) => String(text ?? "").toLowerCase().replace(/[\s,.!?'"’、，。！？…·~～\-—()（）[\]【】:：;；]/g, "");
/** "Lyrics by: …", and the title at the top: nobody sings that. */
export const isCredit = (text) => /^[^:：]{1,16}\s*[:：]\s*\S/.test(String(text ?? "").trim());
const wordsOf = (line) => line.words.map((w) => w[2]).join("").trim();

/** How well the lines start together when `timed` begins `by` later. */
function fit(starts, timed, by) {
  let at = 0;
  let together = 0;
  for (const start of starts) {
    while (at < timed.length && timed[at].time + by < start - CLOSE_S) at += 1;
    if (at < timed.length && timed[at].time + by <= start + CLOSE_S) together += 1;
  }
  return together / starts.length;
}

/**
 * The timed lines, with the translations of the site's `lines`. `same`: they are
 * of this very recording. Otherwise they may begin a little earlier or later, but
 * then all of them; when they do not, it is another recording, and null comes back.
 */
export function addWords(lines, timed, same = true) {
  const sung = timed.filter((line) => !isCredit(wordsOf(line)));
  if (sung.length < 2) return null;
  let by = 0;
  if (!same) {
    const known = lines.filter((line) => plain(line.text) && !isCredit(line.text));
    if (known.length < 2) return null;
    const starts = known.map((line) => line.time);
    // One of them may have made two lines of what is one for the other.
    const texts = sung.map((line) => plain(wordsOf(line))).filter((text) => text.length > 2);
    const alike = known.filter((line) => { const own = plain(line.text); return texts.some((text) => own.includes(text) || (own.length > 2 && text.includes(own))); }).length / known.length;
    const tries = new Set([0]);
    for (const line of known.slice(0, 12)) for (const other of sung.slice(0, 16)) if (Math.abs(line.time - other.time) < FAR_S) tries.add(Math.round((line.time - other.time) * 10) / 10);
    let best = -1;
    for (const shift of tries) { const score = fit(starts, sung, shift) - Math.abs(shift) / 1000; if (score > best) { best = score; by = shift; } }
    // Other characters (traditional ones, say) do not matter when the lines start together.
    if (best < (alike > 0.3 ? 0.6 : 0.85)) return null;
  }
  const around = lines.filter((line) => line.translation);
  return sung.map((line) => {
    const time = ms(line.time + by);
    const other = around.reduce((near, x) => (Math.abs(x.time - time) < Math.abs((near?.time ?? Infinity) - time) ? x : near), null);
    return { time, end: ms(line.end + by), text: wordsOf(line), translation: other && Math.abs(other.time - time) < NEAR_S ? other.translation : "", words: line.words.map(([t, d, x]) => [ms(t + by), d, x]) };
  });
}

/* ---------------- a guess ---------------- */

const WIDE = "\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff"; // one character, one word
const PIECES = new RegExp(`[${WIDE}]|[^\\s${WIDE}]+`, "g");
const SOUND = new RegExp(`[${WIDE}]|[a-z0-9\\u00c0-\\u024f\\u0400-\\u04ff]`, "i");
/** How long it takes to sing: one for a character, one for each syllable. */
function weight(piece) {
  if (/^[\u3040-\u30ff]$/.test(piece)) return 0.6;
  if (piece.length === 1) return 1;
  return Math.max(1, (piece.match(/[aeiouy\u00e0-\u00ff]+/gi) ?? []).length + (piece.match(/\d/g) ?? []).length) * 0.85;
}
const SLOW_S = 0.44; // for one, at most: what is left of the line's time is a pause
const LAST = 1.6; // the last word is held

/** For lines without times of their words: they share the time until the next line. `duration`: of the song. */
export function guessWords(lines, duration = 0) {
  return lines.map((line, i) => {
    if (line.words || !SOUND.test(line.text) || isCredit(line.text)) return line;
    const words = [];
    let end = 0;
    for (const m of line.text.matchAll(PIECES)) {
      const between = line.text.slice(end, m.index);
      end = m.index + m[0].length;
      if (words.length) words.at(-1)[2] += between;
      if (SOUND.test(m[0]) || !words.length) words.push([0, weight(m[0]), m[0]]); else words.at(-1)[2] += m[0];
    }
    words.at(-1)[1] *= LAST;
    const total = words.reduce((sum, w) => sum + w[1], 0);
    const next = lines.slice(i + 1).find((x) => x.time > line.time + 0.05)?.time ?? (duration > line.time ? duration : Infinity);
    const each = Math.min(SLOW_S, Math.max(0.05, (next - line.time - 0.12) / total));
    let at = line.time;
    for (const word of words) { const long = word[1] * each; word[0] = ms(at); word[1] = ms(long); at += long; }
    return { ...line, end: ms(at), words };
  });
}
