// What another program shares with TSnow: a song or a list to play, or pictures,
// videos and files for a chat. ShareIn.java gives it to us. Nothing goes out
// before somebody has looked at it here and pressed the button.
import { S, act, avatar, bytes, channelById, clientByUid, h, hereId, ic, online } from "./core.js";
import { open as openTalk } from "./alerts.js";
import { sendFiles, sendText } from "./composer.js";
import { card, fail, hint, line, openDialog, toast } from "./overlay.js";
import { openImport } from "./song-lists.js";
import { cover, take, under } from "./song-rows.js";

const PATIENCE_MS = 9000; // the app may just have been opened, and is still connecting
const MANY = 5; // conversations to choose from
const CHANNEL = "#";
let waiting = null;
let since = 0;

/** Called by MainActivity.java: { text, files: [{ url, name, size, type }], left }. */
window.__ots3Shared = (what) => { waiting = what; since = Date.now(); setTimeout(renderShared, PATIENCE_MS + 50); renderShared(); };

/** Called with every change of the state. */
export function renderShared() {
  if (!waiting || !S.state) return;
  if (!online() && Date.now() - since < PATIENCE_MS) return;
  const what = waiting;
  waiting = null;
  if (what.files.length) shareFiles(what); else if (what.text.trim()) shareWords(what.text.trim()); else toast("分享过来的东西读不出来", { icon: "warning-circle:fill" });
}

/* ---------------- where to ---------------- */

/** Our channel and the last private chats, one of them chosen. */
function places() {
  let chosen = CHANNEL;
  const room = channelById(hereId())?.name ?? "频道";
  const peers = (S.state.conversations ?? []).slice(0, MANY); // the newest first
  const one = (uid, face, name) => h("button", { type: "button", role: "radio", "aria-checked": String(uid === chosen), onclick: (e) => {
    chosen = uid;
    for (const x of e.currentTarget.parentNode.children) x.setAttribute("aria-checked", String(x === e.currentTarget));
    node.dispatchEvent(new CustomEvent("choose"));
  } }, h("span", { class: "share-face" }, face, h("i", {}, ic("check:bold", 13))), h("span", {}, name));
  const node = h("div", { class: "share-places", role: "radiogroup", "aria-label": "发到哪里" }, one(CHANNEL, h("span", { class: "avatar room-face" }, ic("hash:bold", 26)), room),
    peers.map((peer) => one(peer.uid, avatar(clientByUid(peer.uid) ?? { uid: peer.uid, nickname: peer.name, avatar: peer.avatar }, 54, { ring: false }), peer.name)));
  return { node, uid: () => (chosen === CHANNEL ? null : chosen), open: () => openTalk(chosen) };
}
const offline = () => card(line({ left: ic("plugs", 24), text: "还没连上服务器", sub: "先进一个频道，再分享一次" }));

/* ---------------- files ---------------- */

const isPicture = (file) => /^image\//.test(file.type);
const isVideo = (file) => /^video\//.test(file.type);

function thumb(file) {
  if (isPicture(file)) return h("img", { src: file.url, alt: file.name, draggable: "false", onerror: (e) => e.currentTarget.replaceWith(ic("image-broken", 30)) });
  if (isVideo(file)) return h("div", { class: "share-video" }, h("video", { src: `${file.url}#t=0.1`, muted: true, preload: "metadata", playsinline: true }), ic("play:fill", 26));
  return h("div", { class: "share-file" }, ic("file:fill", 30), h("b", {}, file.name || "文件"), h("small", {}, file.size >= 0 ? bytes(file.size) : ""));
}

/** Pictures often come without a name, or all with the same. */
function nameOf(file, i) {
  if (file.name && !/^(image|video|file|null)(\.\w+)?$/i.test(file.name)) return file.name;
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const end = /\.(\w{1,5})$/.exec(file.name)?.[1] ?? { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "video/mp4": "mp4", "video/webm": "webm" }[file.type] ?? "bin";
  return `${isPicture(file) ? "图片" : isVideo(file) ? "视频" : "文件"}-${stamp}${i ? `-${i + 1}` : ""}.${end}`;
}

function shareFiles({ files, left }) {
  if (!online()) return void openDialog({ title: "发到聊天", width: 480, sheet: true, body: [offline()] });
  const to = places();
  const words = h("p", { class: "hint", hidden: true }, "文件放在频道文件里，频道里的人也看得到。");
  to.node.addEventListener("choose", () => { words.hidden = !to.uid(); });
  const all = files.length;
  openDialog({
    title: all > 1 ? `发 ${all} 个${files.every(isPicture) ? "图片" : files.every(isVideo) ? "视频" : "文件"}` : files.every(isPicture) ? "发这张图片" : files.every(isVideo) ? "发这个视频" : "发这个文件", width: 480, sheet: true, cls: "share-in",
    body: [h("div", { class: `share-things n${Math.min(all, 4)}` }, files.map(thumb)), left ? hint(`一次最多 9 个，剩下的 ${left} 个再分享一次。`) : null, h("h3", { class: "label" }, "发给"), to.node, words],
    ok: { text: "发送", run: async () => {
      const ready = [];
      for (const [i, file] of files.entries()) {
        const res = await fetch(file.url).catch(() => null);
        if (!res?.ok) throw new Error(`${file.name || "文件"} 读不出来，从那边再分享一次`);
        ready.push(new File([await res.blob()], nameOf(file, i), { type: file.type }));
      }
      const uid = to.uid();
      to.open();
      sendFiles(ready, uid);
    } },
  });
}

/* ---------------- words: mostly a song ---------------- */

function shareWords(text) {
  const { songs, settings } = S.state;
  const music = Boolean(settings.musicUrl) && !["password", "bot", "off"].includes(songs.phase);
  const top = h("div", { class: "song-lists" });
  const field = h("textarea", { class: "text-input share-words", rows: 3, "aria-label": "要发的话", maxlength: 4000 });
  field.value = text;
  const to = online() ? places() : null;
  const chat = h("div", { class: "group" }, h("h3", { class: "label" }, "发到聊天"), ...(to ? [field, to.node, h("button", { class: "pill wide", onclick: async (e) => {
    const words = field.value.trim();
    if (!words) return;
    e.currentTarget.disabled = true;
    try { await sendText(words, to.uid()); dialog.close(); to.open(); } catch (error) { fail(error); e.target.closest("button").disabled = false; }
  } }, ic("paper-plane-right:fill", 18), "发送")] : [offline()]));
  const dialog = openDialog({ title: "分享进来的", width: 480, sheet: true, cls: "share-in", body: [top, chat] });
  if (!music || !/https?:\/\/|《/.test(text)) return;
  top.replaceChildren(h("div", { class: "share-song wait", role: "status" }, cover(null, "large"), h("div", {}, h("b", {}, "正在看是哪首歌…"))));
  act("song-shared", { text }).then((what) => top.replaceChildren(...song(what, text, dialog)), () => top.replaceChildren());
}

/** "分享歌单: 冬日循环 https://…", "分享小雪创建的歌单「冬日循环」: https://…" */
const listName = (text) => (/[《「“]([^》」”]{1,60})[》」”]/.exec(text) ?? /歌单[:：]\s*([^\n]{1,60}?)\s*(?=https?:|$)/.exec(text))?.[1]?.trim() || "一张歌单";

function song({ kind, song: found, name }, text, dialog) {
  if (kind === "list") {
    return [h("div", { class: "share-song" }, h("span", { class: "cover large" }, ic("playlist:fill", 34)), h("div", {}, h("b", {}, listName(text)), h("small", {}, "看看里面有什么，再选加进队列还是存下来"))),
      h("button", { class: "pill primary wide", onclick: () => { dialog.close(); openImport({ link: text }); } }, ic("download-simple", 20), "导入这张歌单")];
  }
  if (kind !== "song") return [];
  if (!found) return [h("div", { class: "share-song" }, h("span", { class: "cover large" }, ic("question", 34)), h("div", {}, h("b", {}, name ? `没搜到《${name}》` : "认不出是哪首歌"), h("small", {}, "机器人那边可能没有，去点歌页换个来源搜搜看")))];
  const run = (what) => () => { dialog.close(); take(found, what); };
  return [h("div", { class: "share-song" }, cover(found, "large"), h("div", {}, h("b", {}, found.name), h("small", {}, under(found)))),
    h("div", { class: "list-buttons" }, h("button", { class: "pill primary", onclick: run("add") }, ic("list-plus", 20), "加进队列"), h("button", { class: "pill", onclick: run("after") }, ic("skip-forward:fill", 18), "下一首放"), h("button", { class: "pill", onclick: run("now") }, ic("play:fill", 18), "马上放"))];
}
