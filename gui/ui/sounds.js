// The sound board: one tap, and everybody in the channel hears it. Where the
// sounds are and how they go out: src/gui/sounds.mjs and src/voice-client.mjs.
import { S, act, byTouch, changed, h, ic, setVoice } from "./core.js";
import { ask, attempt, fail, hint, onHold, openDialog, openMenu, segmented, slider, toast } from "./overlay.js";
import { keyName } from "./keys.js";
import { openCutter } from "./sound-cutter.js";
import { SOUNDS } from "./sound-names.js";

const TABS = [{ value: "built-in", text: "自带" }, { value: "mine", text: "我的" }, { value: "server", text: "服务器" }];
const builtIn = SOUNDS.map(([file, sign, name]) => ({ file, sign, name }));
const memory = {
  get() { try { return localStorage.getItem("ots3.sound-tab") ?? "built-in"; } catch { return "built-in"; } },
  set(tab) { try { localStorage.setItem("ots3.sound-tab", tab); } catch { /* not kept */ } },
};

let board = null; // the open dialog's parts
let tab = memory.get();
let mine = [];
let shared = null;
let problem = "";

const idOf = (from, file) => `${from}/${file}`;
const keys = () => S.state.settings.soundKeys ?? {};
const PAD = { Add: "+", Subtract: "-", Multiply: "*", Divide: "/", Decimal: "." };
const keyText = (key) => key.replace(/Numpad(\w+)/, (_, name) => `小键盘${PAD[name] ?? name}`);
export const soundSrc = (from, file) => `/api/sound?from=${from}&file=${encodeURIComponent(file)}`;

/* ---------------- playing ---------------- */

async function play(from, sound) {
  if (S.state.voice.sound?.key === idOf(from, sound.file)) return void act("sound-stop").catch(fail); // again: enough of it
  if (!S.state.voice.active) {
    toast("先打开语音，才能放给大家听", { icon: "microphone-slash:fill", action: { text: "打开语音", run: () => setVoice({ enabled: true }).catch(fail) } });
    return;
  }
  try { await act("sound-play", { from, file: sound.file }); } catch (error) { fail(error); }
}

let trial = null;
/** Only for ourselves. */
function listen(src) {
  trial?.pause();
  trial = new Audio(src);
  trial.volume = 0.8;
  const sink = S.state.settings.browserOutputDeviceId;
  Promise.resolve(sink && trial.setSinkId ? trial.setSinkId(sink).catch(() => {}) : null).then(() => trial.play()).catch(() => toast("放不出来", { tone: "bad" }));
}

/* ---------------- the board ---------------- */

const lists = { "built-in": () => builtIn, mine: () => mine, server: () => shared ?? [] };

function tileOf(from, sound) {
  const id = idOf(from, sound.file);
  const key = keys()[id];
  const node = h("button", { class: "sound-tile", dataset: { sound: id }, title: sound.name, onclick: () => play(from, sound) },
    h("span", { class: "sound-sign" }, sound.sign || ic("megaphone:fill", 30)), h("b", {}, sound.name), key ? h("kbd", { title: key }, keyText(key)) : null);
  onHold(node, (e) => {
    openMenu(menuOf(from, sound), { x: e.clientX, y: e.clientY });
    if (e.pointerType === "touch") navigator.vibrate?.(12);
  });
  return node;
}

function draw() {
  if (!board) return;
  const list = lists[tab]();
  const add = tab === "built-in" ? null : h("button", { class: "sound-tile add", onclick: pick }, h("span", { class: "sound-sign" }, ic("plus:bold", 26)), h("b", {}, "添加"));
  const words = {
    "built-in": "点一下放给大家听，再点一下停。",
    mine: mine.length ? `${byTouch() ? "长按" : "右键点"}可以改名、放到服务器。` : "点“添加”，从音乐或视频文件里截一段。只存在这台设备上。",
    server: problem || (!shared ? "正在读取…" : shared.length ? "这台服务器上的人都能用，也都能往里放。" : "这台服务器上的人共用的音效。点“添加”放第一个进来。"),
  }[tab];
  board.pane.replaceChildren(h("div", { class: "sound-grid" }, add, list.map((sound) => tileOf(tab, sound))), hint(words, "center"));
  mark();
}

/** Which one is out there now, and how far it is. */
function mark() {
  const sound = S.state.voice.sound;
  for (const node of board?.pane.querySelectorAll("[data-sound]") ?? []) {
    const on = node.dataset.sound === sound?.key;
    if (on && node.dataset.at !== String(sound.at)) {
      node.style.setProperty("--ms", `${sound.ms}ms`);
      node.style.setProperty("--late", `${sound.at - Date.now()}ms`);
      node.classList.remove("on");
      void node.offsetWidth; // starts the animation again
      node.dataset.at = String(sound.at);
    } else if (!on) delete node.dataset.at;
    node.classList.toggle("on", on);
  }
}

async function loadMine() {
  try { mine = (await act("sounds")).mine; } catch (error) { fail(error); }
  if (tab === "mine") draw();
}

async function loadShared() {
  try {
    shared = (await act("server-sounds")).sounds;
    problem = "";
  } catch (error) {
    shared = null;
    problem = `打不开：${error.message}`;
  }
  if (tab === "server") draw();
}

function show(next) {
  tab = TABS.some((t) => t.value === next) ? next : "built-in";
  memory.set(tab);
  board.pane.scrollTop = 0;
  draw();
  if (tab === "mine") loadMine();
  if (tab === "server") loadShared();
}

export function openBoard() {
  if (board) return;
  const pane = h("div", { class: "sound-pane" });
  const percent = h("span", {});
  const gain = slider({ value: S.state.settings.soundGain, label: "放给大家的音量", oninput: (v) => { percent.textContent = `${v}%`; }, onchange: (soundGain) => setVoice({ soundGain }).catch(fail) });
  percent.textContent = `${S.state.settings.soundGain}%`;
  board = { pane };
  openDialog({
    title: "音效板", width: 640, height: 640, sheet: true, cls: "sound-board tall",
    body: [segmented(TABS, tab, show, "哪里的音效"), pane, h("div", { class: "tune sound-gain" }, h("b", {}, "音量"), gain, percent)],
    onClose: () => { board = null; trial?.pause(); },
  });
  show(tab);
}

/** The button in the voice panel; while a sound is out it stops it. */
export function boardButton() {
  const node = h("button", { class: "pill sound-open", onclick: () => (S.state.voice.sound ? act("sound-stop").catch(fail) : openBoard()) });
  node.refresh = () => {
    const sound = S.state.voice.sound;
    if (node.dataset.key === (sound?.key ?? "-")) return;
    node.dataset.key = sound?.key ?? "-";
    const name = sound && [...builtIn.map((s) => ["built-in", s]), ...mine.map((s) => ["mine", s]), ...(shared ?? []).map((s) => ["server", s])].find(([from, s]) => idOf(from, s.file) === sound.key)?.[1].name;
    node.replaceChildren(ic(sound ? "stop:fill" : "megaphone:fill", 18), sound ? `停下${name ? ` ${name}` : ""}` : "音效板");
  };
  return node;
}

export function renderSounds() {
  if (board && changed("soundKeys", keys())) draw();
  else mark();
}

/* ---------------- what one can do with a sound ---------------- */

function menuOf(from, sound) {
  const id = idOf(from, sound.file);
  const reload = () => (from === "server" ? loadShared() : loadMine());
  return [
    { icon: "headphones:fill", text: "只放给自己听", run: () => listen(soundSrc(from, sound.file)) },
    window.desktop?.setSoundKeys ? { icon: "keyboard", text: keys()[id] ? `快捷键 ${keyText(keys()[id])}` : "设快捷键", run: () => askKey(id, sound) } : null,
    from === "mine" ? { icon: "users-three", text: "放到服务器", run: attempt(async () => {
      const { already } = await act("sound-share", { file: sound.file });
      toast(already ? "服务器上已经有了" : "放好了，服务器上的人都能用", { icon: "check:bold" });
    }) } : null,
    from === "server" ? { icon: "heart", text: "添加到我的", run: attempt(async () => {
      const { already } = await act("sound-keep", { file: sound.file });
      toast(already ? "“我的”里已经有了" : "放进“我的”里了", { icon: "heart:fill" });
    }) } : null,
    ...(from === "built-in" ? [] : [
      { icon: "pencil-simple", text: "改名", run: async () => {
        const name = await ask({ title: "改名", ok: "改名", input: { value: sound.name, max: 20 } });
        if (!name || name.trim() === sound.name) return;
        await attempt(async () => { const { file } = await act("sound-rename", { from, file: sound.file, name }); await moveKey(id, idOf(from, file)); })();
        reload();
      } },
      { icon: "trash", text: from === "server" ? "从服务器删除" : "删除", danger: true, run: async () => {
        if (from === "server" && !await ask({ title: `从服务器删除“${sound.name}”？`, text: "大家的列表里都会没有。", ok: "删除", danger: true })) return;
        await attempt(async () => { await act("sound-remove", { from, file: sound.file }); await moveKey(id, ""); })();
        reload();
      } },
    ]),
  ].filter(Boolean);
}

/* ---------------- keys, also in games: desktop app only ---------------- */

async function moveKey(from, to) {
  const { [from]: key, ...rest } = keys();
  if (key) await saveKeys(to ? { ...rest, [to]: key } : rest);
}

async function saveKeys(soundKeys) {
  await setVoice({ soundKeys });
  await window.desktop?.setSoundKeys?.(soundKeys);
}

function askKey(id, sound) {
  const now = h("p", { class: "key-wait" }, "按下想用的键");
  const { [id]: old, ...others } = keys();
  let kept = keys();
  const dialog = openDialog({
    title: `“${sound.name}”的快捷键`, width: 420, cls: "ask",
    body: [now, hint("打游戏的时候按也管用。单独一个键只能用 F1 到 F24 和小键盘，其他的要配上 Ctrl、Alt 或 Shift。小键盘要开着 NumLock。")],
    foot: old ? h("button", { class: "pill", onclick: attempt(async () => { await setVoice({ soundKeys: others }); kept = others; dialog.close(); }) }, "不要快捷键了") : null,
    onClose: () => { delete document.body.dataset.recording; window.removeEventListener("keydown", onKey, true); window.desktop.setSoundKeys(kept); },
  });
  async function onKey(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return void dialog.close();
    const key = keyName(e);
    if (!key || e.repeat) return;
    now.textContent = keyText(key);
    dialog.setError("");
    const { pttKey, muteKey, globalMuteKey } = S.state.settings;
    if (Object.values(others).includes(key)) return void dialog.setError("这个键已经给别的音效用了");
    if ([pttKey, muteKey, globalMuteKey].includes(key)) return void dialog.setError("这个键已经用来说话或者闭麦了");
    const next = { ...others, [id]: key };
    try {
      const refused = await window.desktop.setSoundKeys({ [id]: key }); // only to see whether it can be had
      await window.desktop.setSoundKeys({});
      if (refused.length) return void dialog.setError("这个键不能用，或者被别的软件占了，换一个");
      await setVoice({ soundKeys: next });
      kept = next;
      dialog.close();
    } catch (error) { dialog.setError(error.message); }
  }
  document.body.dataset.recording = "1"; // the page's own keys wait, and so do ours
  window.desktop.setSoundKeys({});
  window.addEventListener("keydown", onKey, true);
}

/* ---------------- adding ---------------- */

let picker = null; // kept while the system's dialog is open

function pick() {
  const to = tab;
  picker = h("input", { type: "file", accept: "audio/*,video/*", onchange: () => {
    const file = picker.files[0];
    if (!file) return;
    openCutter(file, { to, saved: (where) => { if (!board) return; if (tab !== where) show(where); else if (where === "server") loadShared(); else loadMine(); } });
  } });
  picker.click();
}
