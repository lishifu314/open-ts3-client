// A file from the chat or from a channel: looked at first, kept only when
// somebody asks for it. Words are shown here; what else there is goes to an app
// of the phone that can show it (ChatFiles.java), without being saved.
import { bytes, h, ic, shortWhen } from "./core.js";
import { isCode, kindOf, readWords } from "./file-kinds.js";
import { attempt, card, fail, hint, line, openDialog, raiseToasts, toast } from "./overlay.js";

const shell = () => window.OTS3Shell;
/** In the app for Android. A browser can only save. */
export const onPhone = () => Boolean(shell()?.file);

const MAX_WORDS = 3 * 1024 * 1024; // bytes that are fetched to be read here
const MAX_SHOWN = 300_000; // characters: more makes an old phone stop

/* ---------------- the phone ---------------- */

const asked = new Map(); // id -> what to do with the answers
let last = 0;

/** Asks the phone. `told` gets { phase, … } until it is over: opened, kept, gone, stopped or failed. Gives back how to stop it. */
function ask(what, file, told) {
  const id = ++last;
  asked.set(id, told);
  shell().file(JSON.stringify({ id, what, name: file.name, size: file.size || 0, version: `${file.size || 0}-${file.date ?? ""}`, url: file.href ? new URL(file.href, location.href).href : "", uri: file.uri ?? "" }));
  return () => shell().file(JSON.stringify({ id, what: "stop" }));
}

window.__ots3File = (m) => {
  const told = asked.get(m.id);
  if (!told) return;
  if (m.phase !== "loading") asked.delete(m.id);
  told(m);
};

/** A line at the bottom while something goes on, with a way to stop it. */
function progress(text, stop) {
  const bar = h("progress", { max: 1 });
  const note = h("div", { class: "toast glass" }, ic("download-simple", 20), h("span", {}, text), bar, h("button", { onclick: () => stop() }, "取消"));
  const timer = setTimeout(() => raiseToasts().append(note), 250); // small files are there before that
  return { part: (x) => { bar.value = x; }, end: () => { clearTimeout(timer); note.remove(); } };
}

/** "open": an app of the phone shows it. "send": it goes on to one. */
function hand(what, file) {
  const note = progress(`正在打开 ${file.name}`, () => stop());
  const stop = ask(what, file, (m) => {
    if (m.phase === "loading") return note.part(m.part);
    note.end();
    if (m.phase === "failed") fail(new Error(m.why));
  });
}

/** With an app of the phone, for what cannot be shown here. */
export const openElsewhere = (file) => hand("open", file);

/** Keeps it: in the album or in Download/TSnow, and says where. `file`: { name, href, size, date }. */
export function saveFile(file) {
  if (!onPhone()) {
    const link = h("a", { href: file.href, download: file.name, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    return;
  }
  const note = progress(`正在存 ${file.name}`, () => stop());
  const stop = ask("keep", file, (m) => {
    if (m.phase === "loading") return note.part(m.part);
    note.end();
    if (m.phase === "failed") return fail(new Error(m.why));
    if (m.phase !== "kept") return;
    const kept = { name: m.name, size: file.size || 0, uri: m.uri, where: m.where, at: Date.now() };
    remember(kept);
    toast(`存好了，在 ${m.where}`, { icon: "check:bold", stay: 7000, action: kept.uri && kindOf(kept.name) !== "installer" ? { text: "打开", run: () => again(kept) } : null });
  });
}

/* ---------------- what was kept ---------------- */

const KEY = "ots3-kept";
const MOST = 200;
function keptFiles() {
  try { const list = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(list) ? list.filter((f) => f?.name) : []; } catch { return []; }
}
function keep(list) { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MOST))); } catch { /* then it is only on the phone */ } }
const remember = (file) => keep([file, ...keptFiles().filter((f) => f.uri !== file.uri)]);

function again(file, gone = () => {}) {
  ask("again", file, (m) => {
    if (m.phase === "failed") return fail(new Error(m.why));
    if (m.phase !== "gone") return;
    keep(keptFiles().filter((f) => f.uri !== file.uri));
    toast("这个文件已经不在手机里了");
    gone();
  });
}

/** 我 → 存下来的文件. `look(name)`: the picture of its kind. */
export function openKept(look) {
  const list = h("div", {});
  const draw = () => {
    const files = keptFiles();
    list.replaceChildren(files.length
      ? card(...files.map((f) => line({ left: look(f.name), text: f.name, sub: [f.where, f.size ? bytes(f.size) : "", shortWhen(f.at)].filter(Boolean).join("，"), onclick: () => (f.uri && kindOf(f.name) !== "installer" ? again(f, draw) : toast(`在 ${f.where} 里`)) })))
      : card(h("p", { class: "empty" }, "还没有存过文件")));
  };
  draw();
  openDialog({
    title: "存下来的文件", width: 520, height: 620, cls: "tall",
    body: [list, hint("图片和视频在手机相册的 TSnow 里。别的文件在“文件管理”的 Download 文件夹，里面有一个 TSnow。")],
    foot: h("button", { class: "pill", onclick: () => ask("folder", { name: "" }, (m) => { if (m.phase === "failed") fail(new Error(m.why)); }) }, ic("folder-open", 20), "打开手机的下载列表"),
  });
}

/* ---------------- one file ---------------- */

/** `file`: { name, href, size, date }; `picture`: the tile of its kind; `sound`: what plays it, for a sound. */
export function openFile(file, { picture = null, sound = null } = {}) {
  const kind = kindOf(file.name);
  const save = h("button", { class: "pill", onclick: () => saveFile(file) }, ic("download-simple", 20), onPhone() ? "存到手机" : "保存");
  const other = onPhone() && kind !== "installer" ? h("button", { class: "pill primary", onclick: () => hand("open", file) }, ic("arrow-square-out", 20), "用别的软件打开") : null;
  const send = onPhone() && kind !== "installer" ? h("button", { class: "round", "aria-label": "发给别的软件", title: "发给别的软件", onclick: () => hand("send", file) }, ic("share-network", 21)) : null;
  const size = file.size ? bytes(file.size) : "";

  if (kind === "words" && file.size <= MAX_WORDS) {
    const page = h("div", { class: "file-words selectable" }, h("p", { class: "empty" }, "正在打开…"));
    const stop = new AbortController();
    openDialog({ title: file.name, sub: size, width: 760, height: 760, cls: "tall words-view", action: send, body: page, foot: [save, other], onClose: () => stop.abort() });
    attempt(async () => {
      try {
        const res = await fetch(file.href, { signal: stop.signal });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "没打开");
        const text = readWords(new Uint8Array(await res.arrayBuffer()));
        if (text === null) return void page.replaceChildren(h("p", { class: "empty" }, "里面不是文字，用别的软件打开试试"));
        page.replaceChildren(h("pre", { class: isCode(file.name) ? "code" : "" }, text.slice(0, MAX_SHOWN) || "（空的）"), text.length > MAX_SHOWN ? hint("太长了，这里只显示前面一部分。") : "");
      } catch (error) {
        if (stop.signal.aborted) return;
        page.replaceChildren(h("p", { class: "empty" }, error.message));
      }
    })();
    return;
  }
  openDialog({
    title: "文件", sheet: true, width: 440, cls: "file-sheet",
    body: [
      h("div", { class: "file-face" }, picture, h("b", { class: "selectable" }, file.name), size ? h("small", {}, size) : null),
      sound,
      kind === "installer" ? hint("这是安装包。除非发的人信得过，不然别装。") : null,
      h("div", { class: "file-ways" }, other, save),
      send ? line({ left: ic("share-network", 22), text: "发给别的软件", onclick: () => hand("send", file) }) : null,
    ],
  });
}
