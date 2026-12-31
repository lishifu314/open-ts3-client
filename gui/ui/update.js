// A newer version: said once, then waiting on the 我 page. The file is fetched
// by src/gui/updates.mjs and handed to the system here.
import { S, act, bytes, changed, h, ic, setVoice } from "./core.js";
import { attempt, card, hint, line, openDialog, overlayOpen, toast, toggle } from "./overlay.js";

const told = {
  get() { try { return localStorage.getItem("ots3.update") ?? ""; } catch { return ""; } },
  set(version) { try { localStorage.setItem("ots3.update", version); } catch { /* told again next time */ } },
};

/** The few marks that the notes of a release use: headings, points, **bold**. */
export function notesOf(text) {
  const inline = (part) => part.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map((s) => (/^\*\*/.test(s) ? h("b", {}, s.slice(2, -2)) : /^`/.test(s) ? h("code", {}, s.slice(1, -1)) : s));
  const out = [];
  for (const raw of String(text).split("\n")) {
    const row = raw.trim();
    if (!row) continue;
    const point = /^[-*] +(.+)$/.exec(row);
    const heading = /^#+ +(.+)$/.exec(row);
    if (point) {
      if (out.at(-1)?.tagName !== "UL") out.push(h("ul", {}));
      out.at(-1).append(h("li", {}, inline(point[1])));
    } else out.push(heading ? h("h3", {}, heading[1]) : h("p", {}, inline(row)));
  }
  return h("div", { class: "notes selectable" }, out);
}

/* ---------------- fetching and installing ---------------- */

const phone = () => S.state.app.platform === "android";
let packaged = false; // started from its folder, the desktop program has nothing to install over
window.desktop?.info?.().then((info) => { packaged = Boolean(info?.packaged && info.platform === "win32"); });
const canInstall = () => Boolean(S.state.update?.size) && (phone() ? Boolean(window.OTS3Shell?.installUpdate) : packaged);

async function install() {
  const { file } = S.state.update;
  if (phone()) return void window.OTS3Shell.installUpdate(file.name);
  const why = await window.desktop.installUpdate();
  if (why) throw new Error(why);
}

let open = null; // the dialog, while it shows how far the download is

/** What stands under the notes: the button, then how far it is, then the next button. */
function footOf(update) {
  const { file } = update;
  const browser = h("a", { class: "text-btn", href: update.url, target: "_blank", rel: "noopener" }, "用浏览器下载");
  if (!canInstall()) return [h("a", { class: "pill primary wide", href: update.url, target: "_blank", rel: "noopener" }, ic("download-simple", 20), "用浏览器下载")];
  if (file?.phase === "loading") {
    return [h("div", { class: "fetching" }, h("span", {}, `${bytes(file.done)} / ${bytes(update.size)}`), h("progress", { max: update.size, value: file.done, "aria-label": "下载了多少" }), h("button", { class: "text-btn", onclick: () => act("update-cancel") }, "取消"))];
  }
  if (file?.phase === "ready") return [h("button", { class: "pill primary wide", onclick: attempt(install) }, ic("check:bold", 20), phone() ? "安装" : "关掉程序并安装")];
  const start = h("button", { class: "pill primary wide", onclick: attempt(async () => { open.asked = true; await act("update-download"); }) }, ic("download-simple", 20), file ? "接着下载" : `下载（${bytes(update.size)}）`);
  return [file?.why ? h("p", { class: "dlg-error" }, file.why) : null, start, browser].filter(Boolean);
}

export function openUpdate() {
  const { update } = S.state;
  if (!update || open) return;
  told.set(update.version);
  const foot = h("div", { class: "update-foot" });
  open = { foot, asked: false, phase: "" };
  openDialog({
    title: `新版本 ${update.version}`, sub: `现在是 ${S.state.app.version}`, width: 520,
    body: [notesOf(update.notes || "没有写更新了什么。"), hint(`直接覆盖现在这一版，设置和聊天记录都在。${phone() ? "关掉这个窗口也会接着下。" : ""}`)],
    foot,
    onClose: () => { open = null; },
  });
  drawFoot();
}

function drawFoot() {
  const { update } = S.state;
  if (!open || !update) return;
  const phase = update.file?.phase ?? "";
  const bar = open.foot.querySelector("progress");
  if (phase === "loading" && bar) { // only the numbers: the button under a finger must stay
    bar.value = update.file.done;
    bar.previousElementSibling.textContent = `${bytes(update.file.done)} / ${bytes(update.size)}`;
  } else open.foot.replaceChildren(...footOf(update));
  if (phase === "ready" && open.phase === "loading" && open.asked && phone()) attempt(install)(); // Android asks anyway
  open.phase = phase;
}

/** At the top of the settings while there is one. */
export const updateCard = (tile) => (S.state.update ? card(line({ left: tile, text: `有新版本 ${S.state.update.version}`, sub: "看看更新了什么", more: true, onclick: openUpdate })) : null);

export function openAbout() {
  const { app, update } = S.state;
  const look = h("button", { class: "pill primary wide", onclick: attempt(async () => {
    look.disabled = true;
    look.lastChild.textContent = "正在检查…";
    try {
      const { found } = await act("update-check");
      if (found) { told.set(found.version); about.close(); openUpdate(); } else toast("已经是最新版", { icon: "check:bold" });
    } finally { look.disabled = false; look.lastChild.textContent = "检查更新"; }
  }) }, ic("arrow-clockwise", 19), h("span", {}, "检查更新"));
  const out = (text, sub, href) => h("a", { class: "line", href, target: "_blank", rel: "noopener" }, h("span", { class: "line-text" }, h("b", {}, text), h("small", {}, sub)), ic("arrow-square-out", 18));
  const home = "https://github.com/lishifu314/open-ts3-client";
  const about = openDialog({
    title: "关于和更新", width: 460, sheet: true,
    body: [
      h("div", { class: "about-head" }, h("img", { class: "ermine", src: "media/ermine-hello.webp", alt: "", draggable: "false" }), h("h3", {}, "TSnow"), h("p", {}, update ? `${app.version}，有新版本 ${update.version}` : `版本 ${app.version}`)),
      update ? h("button", { class: "pill primary wide", onclick: () => { about.close(); openUpdate(); } }, ic("download-simple", 20), `更新到 ${update.version}`) : look,
      card(line({ text: "自动检查更新", sub: "有新版本就提醒，不会自己安装", right: toggle(S.state.settings.updates, "自动检查更新", (updates) => setVoice({ updates })) })),
      card(out("下载页", "所有版本，手机和电脑都有，可以发给朋友", `${home}/releases`), out("源代码", "MIT 许可，谁都能用", home)),
      hint("第三方的 TeamSpeak 客户端，和 TeamSpeak Systems 没有关系。"),
    ],
  });
}

export function renderUpdate() {
  const { update } = S.state;
  if (open && changed("update-file", update?.file ?? null)) drawFoot();
  if (!changed("update", [update?.version ?? "", overlayOpen()]) || !update || overlayOpen() || told.get() === update.version) return;
  told.set(update.version);
  toast(`有新版本 ${update.version}`, { icon: "download-simple", stay: 12000, action: { text: "看看", run: openUpdate } });
}
