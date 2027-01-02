// TeamSpeak chat text as DOM nodes: a few BBCode tags, links, calls, channel
// files and stickers. Nothing is ever parsed as HTML.
import { S, bytes, channelById, h, ic, people, tile } from "./core.js";
import { openFile } from "./file-view.js";
import { openPicture, openVideo } from "./picture.js";
import { audioPreview } from "./voice-note.js";
import { EVERYONE, callsIn, isAudio, isPicture, isSticker, isVideo, parseFileLink, snowOf, splitQuote } from "./format.js";
import { allNames, myName } from "./talk.js";

const TAG = /\[(\/?)(url|b|i|u|s|color|size|img)(?:=([^\]\n]*))?\]/gi;
const LINK = /https?:\/\/[^\s<>"'\]]+/gi;

const webUrl = (value) => {
  try {
    const url = new URL(/^www\./i.test(value) ? `https://${value}` : value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

/* ---------------- channel files ---------------- */

/** A link to a channel file. The official clients open it as well. */
export function fileLink({ name, channel, folder = "/", size, label = name }) {
  const { host, port, uid } = S.state.server;
  const q = [["port", port], ["serverUID", uid], ["channel", channel], ["path", folder], ["filename", name], ["isDir", 0], ["size", size], ["fileDateTime", Math.floor(Date.now() / 1000)]];
  return `[URL=ts3file://${host}?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}]${label.replace(/[[\]]/g, "_")}[/URL]`;
}

const KINDS = [
  [/\.(png|jpe?g|gif|webp|bmp|heic)$/i, "image", "violet"],
  [/\.(zip|rar|7z|gz|tar)$/i, "file-zip", "teal"],
  [/\.(mp3|flac|wav|ogg|m4a|aac)$/i, "file-audio", "ice"],
  [/\.(mp4|mkv|mov|avi|webm)$/i, "file-video", "rose"],
  [/\.(txt|md|log|docx?|pdf|xlsx?|pptx?|csv)$/i, "file-text", "blue"],
];
export const fileLook = (name, folder = false) => {
  if (folder) return ["folder", "amber"];
  const kind = KINDS.find(([pattern]) => pattern.test(name));
  return kind ? [kind[1], kind[2]] : ["file", "slate"];
};

export const fileHref = (channel, path) => {
  const password = S.local.passwords.get(Number(channel));
  return `/api/file?channel=${channel}&path=${encodeURIComponent(path)}${password ? `&password=${encodeURIComponent(password)}` : ""}`;
};
/** To show, not to save. `v` changes with the file; a sticker's name already says what is in it. */
export const pictureHref = (file) => `${fileHref(file.channel, file.path)}&view=1&v=${/\/sticker-[0-9a-f]{32}\./.test(file.path) ? "same" : `${file.size}-${file.date}`}`;

const isHere = (file) => !file.serverUID || file.serverUID === S.state.server.uid;

function fileCard(file) {
  const open = isHere(file) && !file.folder;
  const where = channelById(file.channel)?.name;
  return h(open ? "button" : "span", { class: "file-card", ...(open ? { onclick: () => viewFile(file) } : {}) },
    tile(fileLook(file.name, file.folder), 44),
    h("span", { class: "line-text" }, h("b", {}, file.name), h("small", {}, [file.size ? bytes(file.size) : "", isHere(file) ? (where ? `在 ${where}` : "在频道文件里") : "在别的服务器上"].filter(Boolean).join("，"))),
    open ? ic("caret-right:bold", 15) : null);
}

/** What saving and opening needs to know. */
export const fileToKeep = (file) => ({ name: file.name, href: fileHref(file.channel, file.path), size: file.size, date: file.date });
export const fileTile = (name, size = 44) => tile(fileLook(name), size);

/** A tap on a file: pictures, videos, sounds and words are shown here, others by an app of the phone. Nothing is saved. */
export function viewFile(file) {
  const keep = fileToKeep(file);
  if (isPicture(file.name) && file.size <= MAX_PICTURE) return openPicture({ ...keep, src: pictureHref(file) });
  if (canPlay(file)) return openVideo({ ...keep, src: playHref(file) });
  const sound = isAudio(file.name) && file.size <= MAX_VIDEO ? h("div", { class: "file-sound" }, audioPreview(file, playHref(file), keep.href)) : null;
  openFile(keep, { picture: fileTile(file.name, 76), sound });
}

const MAX_PICTURE = 12 * 1024 * 1024;
const broken = new Set(); // addresses that gave no picture
const canShow = (file) => isHere(file) && !file.folder && S.state.settings.showPictures && isPicture(file.name) && file.size <= MAX_PICTURE && !broken.has(pictureHref(file));

/** { kind, node }: a sticker or a picture is shown right in the message; when it cannot be loaded, its card is. */
function filePreview(file) {
  if (canPlay(file)) return videoPreview(file);
  if (isHere(file) && !file.folder && isAudio(file.name) && file.size <= MAX_VIDEO) return { kind: "audio", node: audioPreview(file, playHref(file), fileHref(file.channel, file.path)) };
  if (!canShow(file)) return { kind: "file", node: fileCard(file) };
  const src = pictureHref(file);
  const kind = isSticker(file) ? "sticker" : "picture";
  const img = h("img", { src, alt: kind === "sticker" ? "[表情]" : file.name, loading: "lazy", draggable: "false" });
  const node = h("span", { class: kind }, kind === "sticker" ? img
    : h("button", { "aria-label": `放大 ${file.name}`, onclick: () => openPicture({ ...fileToKeep(file), src }) }, img));
  img.addEventListener("error", () => {
    broken.add(src);
    node.closest(".bubble")?.classList.replace(`with-${kind}`, "with-file");
    node.replaceWith(fileCard(file));
  });
  return { kind, node };
}

const MAX_VIDEO = 400 * 1024 * 1024;
const canPlay = (file) => isHere(file) && !file.folder && isVideo(file.name) && file.size <= MAX_VIDEO;

/** An address that a player can jump around in. */
const playHref = (file) => `${fileHref(file.channel, file.path)}&play=1&size=${file.size}&v=${encodeURIComponent(`${file.size}-${file.date}`)}`;

/** A video: its first picture as soon as it is seen, when it is not large; and it plays over the whole window. */
function videoPreview(file) {
  const src = playHref(file);
  const small = S.state.settings.showPictures && file.size <= MAX_PICTURE;
  const still = small ? h("video", { muted: true, playsinline: true, preload: "metadata", tabindex: "-1", "aria-hidden": "true", disablepictureinpicture: true }) : null;
  const node = h("span", { class: `video${small ? "" : " large"}` }, h("button", { "aria-label": `播放 ${file.name}`, onclick: () => openVideo({ ...fileToKeep(file), src }) },
    still, h("span", { class: "video-play" }, ic("play:fill", 26)), h("span", { class: "video-size" }, ic("file-video:fill", 14), bytes(file.size)), small ? null : h("span", { class: "video-name" }, file.name)));
  if (still) {
    still.muted = true;
    still.addEventListener("loadeddata", () => node.classList.add("ready"));
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { seen.disconnect(); still.src = `${src}#t=0.1`; } }, { threshold: 0.2 });
    seen.observe(node);
  }
  return { kind: "video", node };
}

let played = 0;
/** A drawn sticker: still, "go" for a few times, "on" for ever. Every one that moves has an address of its own, because the browser moves all pictures of one address together. */
export const snowSrc = (file, moving = "") => `stickers/${file}.svg${moving ? `?${++played}#${moving}` : ""}`;

const MOTION = { loop: "on", once: "go", off: "" };
const move = (node, how) => { node.firstChild.src = snowSrc(node.dataset.snow, how); };
/** Tapped. */
export const replay = (node) => move(node, S.state.settings.stickerMotion === "loop" ? "on" : "go");

let watcher = null;
/** Only those on the screen move. */
function watch(node) {
  watcher ??= new IntersectionObserver((seen) => {
    for (const { target, isIntersecting } of seen) {
      if (isIntersecting === Boolean(target.dataset.moving)) continue;
      if (isIntersecting) target.dataset.moving = "1";
      else delete target.dataset.moving;
      move(target, isIntersecting ? MOTION[S.state.settings.stickerMotion] : "");
    }
  }, { threshold: 0.3 });
  watcher.observe(node);
}

function snowSticker([file, name]) {
  const node = h("span", { class: "sticker", dataset: { snow: file } }, h("img", { src: snowSrc(file), alt: `[${name}]`, draggable: "false" }));
  watch(node);
  return node;
}

/** A small picture of a message that is a picture or a sticker, or null. */
export function thumbOf(text) {
  const { body } = splitQuote(text);
  const snow = snowOf(body);
  const file = snow ? null : parseFileLink(/^\[url=(ts3file:[^\]]*)\][^[]*\[\/url\]$/i.exec(body.trim())?.[1] ?? "");
  if (!snow && !(file && canShow(file))) return null;
  const img = h("img", { class: "thumb", src: snow ? snowSrc(snow[0]) : pictureHref(file), alt: "", loading: "lazy", draggable: "false" });
  img.addEventListener("error", () => img.remove());
  return img;
}

/* ---------------- text ---------------- */

/** "@小明" stands out, and opens the menu of who is online. */
function withCalls(text, into) {
  let at = 0;
  for (const call of callsIn(text, allNames())) {
    if (!call.known) continue;
    const mine = call.name === EVERYONE || call.name.toLowerCase() === myName().toLowerCase();
    const who = people().find((c) => c.nickname.toLowerCase() === call.name.toLowerCase());
    into.append(text.slice(at, call.start), h("span", { class: `call${mine ? " mine" : ""}`, dataset: who && !mine ? { who: who.id } : {} }, text.slice(call.start, call.end)));
    at = call.end;
  }
  into.append(text.slice(at));
}

function plain(text, into) {
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const raw = m[0].replace(/[),.;:!?，。；：！？）]+$/, "");
    const href = webUrl(raw);
    if (!href) continue;
    withCalls(text.slice(at, m.index), into);
    into.append(h("a", { href, target: "_blank", rel: "noopener noreferrer" }, raw));
    at = m.index + raw.length;
  }
  withCalls(text.slice(at), into);
}

/** A message without its quote -> { kind, node, file }. `kind` is "text" unless it is only a file, a picture or a sticker. */
export function messageBody(text) {
  const snow = snowOf(text);
  if (snow) return { kind: "sticker", node: snowSticker(snow), file: null };
  const root = h("span", { class: "text selectable" });
  const open = [{ tag: "", node: root }];
  const top = () => open.at(-1);
  let at = 0;
  let found = null; // the last file: { file, kind, node }
  const addText = (s) => { if (s) (top().tag === "url" ? top().node.append(s) : plain(s, top().node)); };

  for (const m of text.matchAll(TAG)) {
    if (m.index < at) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const from = open.findLastIndex((o) => o.tag === tag);
      if (from <= 0) continue; // a closing tag without its opening one stays as text
      addText(text.slice(at, m.index));
      open.length = from;
      at = m.index + m[0].length;
      continue;
    }
    const end = text.toLowerCase().indexOf(`[/${tag}]`, m.index);
    if (end < 0) continue; // never closed: plain text
    addText(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (tag === "url" || tag === "img") {
      const inner = text.slice(at, end);
      const target = tag === "url" && m[3] ? m[3] : inner;
      const file = parseFileLink(target);
      const href = webUrl(target.trim());
      if (file) found = { file, ...filePreview(file) };
      top().node.append(file ? found.node : href ? h("a", { href, target: "_blank", rel: "noopener noreferrer", title: href }, inner) : h("span", {}, inner));
      at = end + `[/${tag}]`.length;
      continue;
    }
    const node = tag === "color" ? h("span", /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(m[3] ?? "") ? { vars: { color: m[3] } } : {}) : h({ b: "b", i: "i", u: "u", s: "s" }[tag] ?? "span");
    top().node.append(node);
    open.push({ tag, node });
  }
  addText(text.slice(at));
  if (found && root.children.length === 1 && root.textContent.trim() === root.children[0].textContent.trim()) return found;
  return { kind: "text", node: root, file: null };
}
