// The panel with emoji and stickers. Stickers are the drawn snowflakes, our own
// pictures on this device, and the collection that a server shares.
import { act, byTouch, bytes, h, ic, isPhone } from "./core.js";
import { ask, attempt, fail, onHold, openMenu, openRowMenu, segmented, toast } from "./overlay.js";
import { fileLink, pictureHref, snowSrc } from "./bbcode.js";
import { insert, say } from "./composer.js";
import { EMOJI } from "./emoji.js";
import { SNOW, isAnimated, snowText } from "./format.js";

const box = () => document.getElementById("stickerBox");

/** Small things this page remembers; a browser may refuse. */
const memory = {
  get(key, otherwise) { try { return JSON.parse(localStorage.getItem(`ots3.${key}`)) ?? otherwise; } catch { return otherwise; } },
  set(key, value) { try { localStorage.setItem(`ots3.${key}`, JSON.stringify(value)); } catch { /* not kept */ } },
};

const TABS = [{ value: "emoji", text: "Emoji" }, { value: "snow", text: "雪花" }, { value: "mine", text: "我的" }, { value: "server", text: "服务器" }];
const MAX_RECENT = 24;
let tab = memory.get("sticker-tab", "snow");
let mine = []; // { id, name, size }
let shared = null; // { channelID, folder, files }
let problem = ""; // why the server's stickers are not there

/* ---------------- open and close ---------------- */

export function closeStickers() {
  if (box().hidden) return false;
  box().hidden = true;
  document.getElementById("emoji").classList.remove("on");
  return true;
}

function toggleStickers() {
  if (closeStickers()) {
    if (isPhone()) document.getElementById("chatInput").focus(); // back to the keyboard
    return;
  }
  if (isPhone()) document.activeElement?.blur(); // the panel takes the keyboard's place
  if (!box().children.length) build();
  box().hidden = false;
  document.getElementById("emoji").classList.add("on");
  show(tab);
}

function build() {
  const pane = h("div", { class: "sticker-pane" });
  onHold(pane, (e, touch) => {
    const tile = e.target.closest("[data-sticker]");
    if (!tile) return;
    const items = menuOf(tile.dataset);
    if (!items) return;
    if (touch) openRowMenu(tile, items);
    else openMenu(items, { x: e.clientX, y: e.clientY });
  });
  box().append(pane, segmented(TABS, tab, show, "表情"));
}

function show(next) {
  tab = TABS.some((t) => t.value === next) ? next : "snow";
  memory.set("sticker-tab", tab);
  const pane = box().querySelector(".sticker-pane");
  pane.scrollTop = 0;
  draw();
  if (tab === "mine") loadMine();
  if (tab === "server") loadShared();
}

/* ---------------- what the tabs show ---------------- */

const tile = (props, src, name) => h("button", { class: "sticker-tile", title: name, "aria-label": name || "表情", ...props }, h("img", { src, alt: "", loading: "lazy", draggable: "false" }));
const adder = (run) => h("button", { class: "sticker-tile add", title: "添加图片", "aria-label": "添加图片", onclick: run }, ic("plus:bold", 26));

const drawings = {
  emoji() {
    const recent = recentEmoji();
    const grid = (list) => h("div", { class: "emoji-grid" }, list.map((e) => h("button", { onclick: () => putEmoji(e) }, e)));
    return [...(recent.length ? [["最近", recent]] : []), ...EMOJI].flatMap(([name, list]) => [h("h3", {}, name), grid(list)]);
  },
  snow: () => [h("div", { class: "sticker-grid" }, SNOW.map(([file, name]) => {
    // Still until the mouse is on it: two dozen at once are too much for a phone.
    const node = tile({ onclick: () => sendSticker(() => snowText(name), node) }, snowSrc(file), name);
    for (const [type, moving] of [["pointerenter", true], ["pointerleave", false]]) node.addEventListener(type, (e) => { if (e.pointerType === "mouse") node.firstChild.src = snowSrc(file, moving ? "on" : ""); });
    return node;
  }))],
  mine: () => [
    h("div", { class: "sticker-grid" }, adder(() => addPictures("mine")), mine.map((s) => {
      const node = tile({ dataset: { sticker: "mine", id: s.id }, onclick: () => sendSticker(async () => linkTo(await act("sticker-place", { id: s.id })), node) }, `/api/sticker?id=${s.id}`, "");
      return node;
    })),
    h("p", { class: "hint" }, mine.length ? "发出去的会存一份在服务器的频道文件里。" : `点加号放图片进来，或者在聊天里${byTouch() ? "长按" : "右键点"}别人发的图，选“添加到表情”。`),
  ],
  server: () => [
    h("div", { class: "sticker-grid" }, adder(() => addPictures("server")), (shared?.files ?? []).map((f) => {
      const at = { channelID: shared.channelID, folder: shared.folder, name: f.name, size: f.size };
      const node = tile({ dataset: { sticker: "server", name: f.name }, onclick: () => sendSticker(() => linkTo(at), node) }, pictureHref(fileOf(f)), "");
      return node;
    })),
    h("p", { class: "hint" }, problem || (!shared ? "正在读取…" : shared.files.length ? "这台服务器上的人都能用，也都能往里放。" : "这台服务器上的人共用的表情。点加号放第一个进来。")),
  ],
};

const draw = () => { box().querySelector(".sticker-pane").replaceChildren(...drawings[tab]()); };
const fileOf = (f) => ({ channel: shared.channelID, path: `${shared.folder}/${f.name}`, size: f.size, date: f.ts ?? "" });
const linkTo = ({ channelID, folder, name, size }) => fileLink({ name, channel: channelID, folder, size, label: "表情" });

async function loadMine() {
  try {
    const list = (await act("stickers")).mine;
    if (JSON.stringify(list) === JSON.stringify(mine) && mine.length) return;
    mine = list;
    if (tab === "mine") draw();
  } catch (error) { fail(error); }
}

async function loadShared() {
  try {
    const next = await act("server-stickers");
    if (!problem && JSON.stringify(next) === JSON.stringify(shared)) return;
    shared = next;
    problem = "";
  } catch (error) {
    shared = null;
    problem = `打不开：${error.message}`;
  }
  if (tab === "server") draw();
}

/* ---------------- sending ---------------- */

const recentEmoji = () => [memory.get("emoji", [])].flat().filter((e) => typeof e === "string" && e.length < 16);

/** Back to typing. On a phone that would bring up the keyboard over the panel. */
const focusInput = () => { if (!isPhone()) document.getElementById("chatInput").focus(); };

function putEmoji(e) {
  insert(e);
  focusInput();
  memory.set("emoji", [e, ...recentEmoji().filter((x) => x !== e)].slice(0, MAX_RECENT));
}

let sending = false;
/** `text` may take a while: a sticker of ours is uploaded the first time. */
async function sendSticker(text, node) {
  if (sending) return;
  sending = true;
  node.classList.add("busy");
  try {
    await say(await text());
    if (!isPhone()) closeStickers();
    focusInput();
  } catch (error) {
    fail(error);
  } finally {
    sending = false;
    node.classList.remove("busy");
  }
}

/* ---------------- keeping ---------------- */

function menuOf({ sticker, id, name }) {
  if (sticker === "mine") {
    return [
      { icon: "arrow-line-up", text: "移到最前", run: attempt(async () => { await act("sticker-front", { id }); await loadMine(); }) },
      { icon: "users-three", text: "放到服务器", run: attempt(async () => {
        const { already } = await act("sticker-share", { id });
        toast(already ? "服务器上已经有了" : "放好了，服务器上的人都能用", { icon: "check:bold" });
      }) },
      { icon: "trash", text: "删除", danger: true, run: attempt(async () => { await act("sticker-remove", { id }); await loadMine(); }) },
    ];
  }
  const file = shared?.files.find((f) => f.name === name);
  return file && [
    { icon: "heart", text: "添加到我的", run: () => keepPicture(fileOf(file)) },
    { icon: "trash", text: "从服务器删除", danger: true, run: async () => {
      if (!await ask({ title: "从服务器删除？", text: "大家的列表里都会没有。以前发出去的，没看过的人就看不到了。", ok: "删除", danger: true })) return;
      await attempt(() => act("server-sticker-remove", { name }))();
      loadShared();
    } },
  ];
}

const MAX_SIDE = 512;
const FINE_BYTES = 300 * 1024;
const MAX_BYTES = 2 * 1024 * 1024;

/** A picture small enough to be a sticker. What moves stays as it is: drawing it again would stop it. */
async function shrink(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  if (isAnimated(data)) {
    if (data.length > MAX_BYTES) throw new Error(`动图有 ${bytes(data.length)}，要小于 2 MB`);
    return file;
  }
  let picture;
  try { picture = await createImageBitmap(file); } catch { throw new Error("这张图打不开"); }
  const scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height));
  if (scale === 1 && data.length <= FINE_BYTES && /^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  const canvas = h("canvas", { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return new Promise((resolve, reject) => { canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("这张图打不开"))), "image/webp", 0.9); });
}

async function store(file, to) {
  const res = await fetch(`/api/sticker${to === "server" ? "?to=server" : ""}`, { method: "POST", body: await shrink(file) });
  const answer = await res.json().catch(() => ({}));
  if (!answer.ok) throw new Error(answer.error || "没有存上");
  return answer;
}

let picker = null; // kept while the system's dialog is open

function addPictures(to) {
  const input = h("input", { type: "file", accept: "image/*", multiple: true, onchange: async () => {
    let added = 0;
    let had = 0;
    for (const file of input.files) {
      try {
        if ((await store(file, to)).already) had += 1; else added += 1;
      } catch (error) {
        toast(`${file.name}：${error.message}`, { icon: "warning-circle:fill", tone: "bad", stay: 6000 });
      }
    }
    if (added + had > 0) toast(added ? `加了 ${added} 个${had ? `，${had} 个本来就有` : ""}` : "本来就有了", { icon: "check:bold" });
    if (to === "server") loadShared(); else loadMine();
  } });
  picker = input;
  picker.click();
}

/** From a message or from the server into our own. `file` as in a file link. */
export const keepPicture = attempt(async (file) => {
  const res = await fetch(pictureHref(file));
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "图片取不到");
  const { already } = await store(await res.blob(), "mine");
  toast(already ? "“我的”里已经有了" : "放进“我的”表情里了", { icon: "heart:fill" });
  if (!box().hidden && tab === "mine") loadMine();
});

export function wireStickers() {
  const button = document.getElementById("emoji");
  button.addEventListener("click", toggleStickers);
  document.addEventListener("pointerdown", (e) => { if (!isPhone() && !e.target.closest("#stickerBox, #emoji, .menu, .menu-scrim, .toast, dialog")) closeStickers(); });
  document.getElementById("chatInput").addEventListener("focus", () => { if (isPhone()) closeStickers(); });
}
