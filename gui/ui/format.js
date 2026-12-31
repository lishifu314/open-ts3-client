// How quotes, calls and stickers are written in a message. TeamSpeak only has
// text, so all of it has to read well in the official clients too:
//
//   quote    "> 小明：今晚几点", an empty line, the answer. TeamSpeak 6 shows a block quote.
//   call     "@小明 "
//   sticker  "[雪花 哈哈]" for the drawn ones, a link to a channel file for the others
//
// Nothing here touches the page, so the tests can use it as it is.

/** The server refuses more bytes in one message. */
export const MAX_BYTES = 1024;
export const EVERYONE = "所有人";

/** The drawn stickers: file name in gui/stickers, and what it says. */
export const SNOW = [
  ["haha", "哈哈"], ["good", "点赞"], ["roger", "收到"], ["heart", "比心"], ["what", "疑问"], ["cry", "大哭"],
  ["angry", "生气"], ["shock", "震惊"], ["speechless", "无语"], ["please", "求求了"], ["thanks", "谢谢"], ["cool", "666"],
  ["game", "上号"], ["coming", "马上来"], ["mic", "开麦"], ["lag", "卡了"], ["music", "听歌"], ["melon", "吃瓜"],
  ["fish", "摸鱼"], ["fight", "加油"], ["yay", "好耶"], ["crack", "裂开"], ["bye", "拜拜"], ["night", "晚安"],
];

export const snowText = (name) => `[雪花 ${name}]`;
/** The drawn sticker that a whole message stands for: [file, name], or null. */
export function snowOf(text) {
  const name = /^\[雪花 ([^\]]{1,12})\]$/.exec(text.trim())?.[1];
  return SNOW.find((s) => s[1] === name) ?? null;
}

/* ---------------- files ---------------- */

/** ts3file://host?port=…&serverUID=…&channel=…&path=…&filename=…&isDir=0&size=…&fileDateTime=… */
export function parseFileLink(value) {
  if (!/^ts3file:\/\//i.test(value)) return null;
  try {
    const q = new URL(value.replace(/^ts3file:/i, "http:")).searchParams;
    const name = q.get("filename");
    const channel = Number(q.get("channel"));
    if (!name || !channel) return null;
    const folder = (q.get("path") || "/").replace(/\/+$/, "");
    return { name, channel, path: `${folder}/${name}`, size: Number(q.get("size")) || 0, date: q.get("fileDateTime") ?? "", folder: q.get("isDir") === "1", serverUID: q.get("serverUID") ?? "" };
  } catch {
    return null;
  }
}

export const isPicture = (name) => /\.(png|jpe?g|gif|webp)$/i.test(name);
/** What was spoken into this app: the length is in the name, because such a file does not say it. */
export const spokenSeconds = (name) => Number(/^语音-\d{8}-\d{6}-(\d{1,3})s\.(?:webm|m4a|ogg)$/.exec(name)?.[1] ?? 0);
export const isAudio = (name) => spokenSeconds(name) > 0 || /\.(ogg|oga|opus|mp3|m4a|aac|wav|flac)$/i.test(name);
export const isVideo = (name) => !isAudio(name) && /\.(mp4|m4v|mov|3gp|webm)$/i.test(name);
/** Named after its content by this app, or put into the shared folder by hand. */
export const isSticker = (file) => isPicture(file.name) && !file.folder && (/^sticker-[0-9a-f]{32}\./.test(file.name) || /^\/stickers\/[^/]+$/.test(file.path));

/* ---------------- text ---------------- */

const FILE_LINK = /\[url=(ts3file:[^\]]*)\]([^[]*)\[\/url\]/gi;
const TAGS = /\[(\/?)(url|b|i|u|s|color|size|img)(?:=([^\]\n]*))?\]/gi;

function fileWords(link, label, full) {
  const file = parseFileLink(link);
  if (file && isSticker(file)) return "[表情]";
  if (file && isPicture(file.name)) return full ? `[图片] ${file.name}` : "[图片]";
  if (file && spokenSeconds(file.name)) return `[语音] ${spokenSeconds(file.name)} 秒`;
  if (file && isAudio(file.name)) return full ? `[音频] ${file.name}` : "[音频]";
  if (file && isVideo(file.name)) return full ? `[视频] ${file.name}` : "[视频]";
  return `文件：${file?.name ?? label}`;
}

/** One line without tags and without what it quotes, for lists and notifications. With `full`, pictures by name as well: for searching. */
export function previewText(text, full = false) {
  const { body } = splitQuote(text);
  const snow = snowOf(body);
  const line = snow ? `[${snow[1]}]` : body.replace(FILE_LINK, (_all, link, label) => fileWords(link, label, full)).replace(TAGS, "");
  return line.replace(/\s+/g, " ").trim();
}

/* ---------------- quotes ---------------- */

const cut = (text, length) => ([...text].length > length ? `${[...text].slice(0, length - 1).join("")}…` : text);
const bytesOf = (text) => new TextEncoder().encode(text).length;
/** Our mark between name and text cannot be in the name. */
export const quoteName = (name) => name.replaceAll("：", ":").replace(/\s+/g, " ").trim();
/** What a message looks like when it is quoted. A picture keeps its name: that tells which one of several is meant. */
export const excerptOf = (text) => cut(previewText(text, true), 60);

/** `body` as the answer to { name, text }. A long answer leaves less room for the quote. */
export function withQuote(quote, body) {
  if (!quote) return body;
  const name = cut(quoteName(quote.name), 30);
  const build = (length) => `> ${name}：${cut(quote.text, length)}\n\n${body}`;
  return build([60, 30, 12].find((length) => bytesOf(build(length)) <= MAX_BYTES) ?? 12);
}

/** { quote: { name, text } | null, body } */
export function splitQuote(text) {
  const plain = { quote: null, body: text };
  if (!/^> \S/.test(text)) return plain; // ">_<" is a face
  const rows = text.split("\n");
  const end = rows.findIndex((row) => row !== ">" && !row.startsWith("> "));
  if (end < 0) return plain; // nothing but a quote: shown as it was written
  const body = rows.slice(end).join("\n").trim();
  const said = rows.slice(0, end).map((row) => row.slice(2)).join("\n").trim();
  if (!body || !said) return plain;
  const [, name = "", words = said] = /^([^\n：]{1,40})：([\s\S]+)$/.exec(said) ?? [];
  return { quote: { name, text: words.trim() }, body };
}

/**
 * Which of `messages` is quoted: the newest one of that person that reads the
 * same. `nameOf` tells who wrote one; who has a new nickname is found by the
 * words alone. `sure` is false when others read the same and hold something
 * else, as two stickers do.
 */
export function findQuoted(quote, messages, nameOf) {
  const start = quote.text.replace(/…$/, "");
  const same = messages.filter((m) => previewText(m.text, true).startsWith(start));
  const theirs = same.filter((m) => !quote.name || cut(quoteName(nameOf(m)), 30) === quote.name);
  const found = theirs.length ? theirs : same;
  const content = (m) => splitQuote(m.text).body.replace(/&fileDateTime=\d*/i, "");
  const message = found.at(-1) ?? null;
  return { message, sure: found.every((m) => content(m) === content(message)) };
}

/* ---------------- calls ---------------- */

const ends = (text, at, name) => !(/\w$/.test(name) && /\w/.test(text[at] ?? "")); // "@kk" is not in "@kkk"

/**
 * Who is called in a text: [{ start, end, name, known }]. Nicknames may hold
 * spaces, so the known ones are looked for first; any other name ends at a space.
 */
export function callsIn(text, names) {
  const known = [EVERYONE, ...names.filter(Boolean)].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const found = [];
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    if (/[\w.%+-]/.test(text[at - 1] ?? "")) continue; // an e-mail address
    const from = at + 1;
    const name = known.find((n) => lower.startsWith(n.toLowerCase(), from) && ends(text, from + n.length, n));
    const end = from + (name ?? /^[^\s@，。！？、；：,!?;:"“”（）()<>[\]]{0,30}/.exec(text.slice(from))[0]).length;
    if (end === from) continue;
    found.push({ start: at, end, name: name ?? text.slice(from, end), known: name !== undefined });
    at = end - 1;
  }
  return found;
}

/** Whether a message is for `me`: called by name, everyone called, or an answer to something of mine. */
export function isForMe(text, me, names) {
  if (!me) return false;
  const { quote, body } = splitQuote(text);
  if (quote?.name && quote.name === cut(quoteName(me), 30)) return true;
  return callsIn(body, [me, ...names]).some((call) => call.name === EVERYONE || call.name.toLowerCase() === me.toLowerCase());
}

/* ---------------- pictures as stickers ---------------- */

/** Whether redrawing a picture would lose its movement: GIF, animated WebP and PNG. */
export function isAnimated(bytes) {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  if (head.startsWith("GIF8")) return true;
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return head.includes("ANIM");
  return head.slice(1, 4) === "PNG" && head.includes("acTL") && (!head.includes("IDAT") || head.indexOf("acTL") < head.indexOf("IDAT"));
}
