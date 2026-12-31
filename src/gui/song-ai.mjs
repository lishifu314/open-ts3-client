// "Something for a snowy night": the AI of the song site picks songs. It takes
// messages as every such service does and answers in one of several ways; ours
// asks it for JSON, and takes a plain list as well. Whether a song exists is
// then found out by searching for it.
const MAX_TURNS = 8;
const MAX_PICKS = 12;
const short = (value, max) => String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, max);

/** What it is told. `now`: the song that plays; `next`: some names of the list; `turns`: [{ role, content }]. */
export function messagesFor({ turns, now = null, next = [] }) {
  const about = [
    now ? `现在放的是《${now.name}》，${now.artist || "未知歌手"}。` : "现在没有在放歌。",
    next.length ? `后面排着：${next.slice(0, 12).map((x) => `《${x.name}》${x.artist}`).join("、")}。` : "",
  ].join("");
  return [
    { role: "system", content: `你是语音聊天频道里的点歌员“雪花”，说话简短、亲切。根据大家的话挑真实存在、能在网易云或 QQ 音乐搜到的歌，歌名和歌手要写对，不要和已经排着的重复。没说几首就挑 5 首，最多 ${MAX_PICKS} 首。只是聊天、没有要歌时，songs 留空。只回一个 JSON，不要别的字：{"say":"不超过 40 字的一句话","songs":[{"name":"歌名","artist":"歌手"}]}\n${about}` },
    ...turns.filter((x) => ["user", "assistant"].includes(x?.role) && short(x.content, 10)).slice(-MAX_TURNS).map((x) => ({ role: x.role, content: short(x.content, 1000) })),
  ];
}

const inside = (x) => (typeof x === "string" ? x : Array.isArray(x) ? x.map((part) => inside(part?.text ?? part)).join("") : "");
const said = (x) => inside(x?.choices?.[0]?.message?.content ?? x?.choices?.[0]?.delta?.content ?? x?.choices?.[0]?.text ?? x?.message?.content ?? x?.content ?? x?.reply ?? x?.answer ?? x?.text ?? x?.say ?? x?.data?.content ?? x?.data?.reply ?? x?.message ?? x?.delta ?? "");

/** The words of an answer: one JSON, a stream of them ("data: {…}"), or simply text. */
export function readAnswer(raw) {
  const all = String(raw ?? "");
  if (/^\s*(?:event:|data:|:)/.test(all)) {
    return all.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return said(JSON.parse(line.slice(5))); } catch { return ""; } }).join("");
  }
  try {
    const answer = JSON.parse(all);
    if (typeof answer === "string") return answer;
    if (Array.isArray(answer?.songs)) return all; // it has done as it was told
    return said(answer);
  } catch { return all; }
}

/** -> { say, picks: [{ name, artist }] } */
export function readPicks(text) {
  const all = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const from = all.indexOf("{");
  const to = all.lastIndexOf("}");
  let answer = null;
  if (from >= 0 && to > from) { try { answer = JSON.parse(all.slice(from, to + 1)); } catch { /* cut off, or no JSON */ } }
  if (!answer) {
    const objects = [...all.matchAll(/\{\s*"name"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*"artist"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
    if (objects.length) answer = { say: /"say"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(all)?.[1], songs: objects.map(([, name, artist]) => ({ name, artist })) };
  }
  const listed = () => all.split(/\r?\n/).flatMap((line) => {
    const m = /^\s*(?:[-*•]|\d{1,2}[.、)）])\s*(.+)$/.exec(line);
    if (!m) return [];
    const words = m[1].replace(/\*\*/g, "");
    const a = /^(.*?)《([^》]{1,80})》\s*[-–—:：,，]?\s*(.*)$/.exec(words);
    if (a) return [{ name: a[2], artist: (a[1] || a[3]).replace(/^[-–—\s]+|[-–—\s]+$/g, "").split(/[，,。（(]/)[0] }];
    const b = /^(.{1,80}?)\s+[-–—]\s+(.{1,60})$/.exec(words);
    return b ? [{ name: b[1], artist: b[2].split(/[，,。（(]/)[0] }] : [];
  });
  const picks = (Array.isArray(answer?.songs) ? answer.songs : answer ? [] : listed()).map((x) => ({ name: short(x?.name ?? x?.title, 100), artist: short(x?.artist ?? x?.singer, 100) })).filter((x) => x.name).slice(0, MAX_PICKS);
  const say = short(answer ? answer.say ?? answer.text ?? "" : all.split(/\r?\n/).filter((line) => line.trim() && !/^\s*(?:[-*•]|\d{1,2}[.、)）])/.test(line)).join(" "), 300);
  return { say: say || (picks.length ? "试试这几首" : "没听懂，换个说法试试"), picks };
}
