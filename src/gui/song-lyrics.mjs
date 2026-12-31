// Lyrics as sites hand them out: lines with times, or a text with "[01:02.30]"
// before each line, with or without a translation beside it.
const MAX_LINES = 800;
const clean = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300);

/** "[00:01.50][01:01.50]words" -> [{ time, text }], in order. */
export function readLrc(source) {
  const lines = [];
  let shift = 0;
  for (const line of String(source ?? "").split(/\r?\n/)) {
    const offset = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(line);
    if (offset) { shift = Number(offset[1]) / 1000; continue; }
    const times = [];
    let rest = line.trim();
    for (let m = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*/.exec(rest); m; m = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*/.exec(rest)) {
      times.push(Number(m[1]) * 60 + Number(m[2]) + Number(`0.${m[3] ?? 0}`));
      rest = rest.slice(m[0].length);
    }
    const text = clean(rest.replace(/<\d{1,3}:\d{1,2}(?:\.\d{1,3})?>/g, "")); // times of single words
    for (const time of times) lines.push({ time: Math.max(0, time - shift), text });
  }
  return lines.sort((a, b) => a.time - b.time).slice(0, MAX_LINES);
}

const isLrc = (value) => typeof value === "string" && /\[\d{1,3}:\d{1,2}/.test(value);

/** Whatever the answer looks like -> [{ time, text, translation }]; [] when there is nothing to follow. */
export function parseLyrics(answer) {
  if (isLrc(answer)) return readLrc(answer).map((line) => ({ ...line, translation: "" })).filter((line, i, all) => line.text || all[i - 1]?.text);
  if (Array.isArray(answer)) {
    return answer.map((x) => (Array.isArray(x) ? { time: Number(x[0]), text: clean(x[1]), translation: clean(x[2]) }
      : { time: Number(x?.time ?? x?.t ?? NaN), text: clean(x?.text ?? x?.lyric ?? x?.content ?? x?.x), translation: clean(x?.translation ?? x?.trans ?? x?.tlyric) }))
      .filter((line) => Number.isFinite(line.time) && line.time >= 0).sort((a, b) => a.time - b.time).slice(0, MAX_LINES);
  }
  if (!answer || typeof answer !== "object") return [];
  let translation = null;
  for (const key of ["tlyric", "translation", "translated", "trans", "tl", "tlrc"]) {
    const value = answer[key]?.lyric ?? answer[key];
    if (isLrc(value)) { translation = readLrc(value); break; }
  }
  for (const key of ["lrc", "lyric", "lyrics", "l", "text", "content", "data", "result"]) {
    const value = answer[key];
    if (value === undefined || value === null) continue;
    const lines = parseLyrics(value);
    if (!lines.length) continue;
    if (!translation) return lines;
    const at = new Map(translation.map((line) => [Math.round(line.time * 10), line.text]));
    return lines.map((line) => ({ ...line, translation: line.translation || at.get(Math.round(line.time * 10)) || "" }));
  }
  return [];
}
