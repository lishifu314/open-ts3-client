// A newer version: said once, then waiting on the 我 page.
import { S, act, changed, h, ic, setVoice } from "./core.js";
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

export function openUpdate() {
  const { update } = S.state;
  if (!update) return;
  told.set(update.version);
  openDialog({
    title: `新版本 ${update.version}`, sub: `现在是 ${S.state.app.version}`, width: 520,
    body: [notesOf(update.notes || "没有写更新了什么。"), hint(S.state.app.platform === "android" ? "用浏览器下载，下完点开安装，会直接覆盖这一版，设置都在。" : "用浏览器下载，下完双击安装，会直接覆盖这一版，设置都在。")],
    foot: h("a", { class: "pill primary wide", href: update.url, target: "_blank", rel: "noopener" }, ic("download-simple", 20), "下载"),
  });
}

/** At the top of the settings while there is one. */
export const updateCard = (tile) => (S.state.update ? card(line({ left: tile, text: `有新版本 ${S.state.update.version}`, sub: "看看更新了什么", more: true, onclick: openUpdate })) : null);

export function openAbout() {
  const look = h("button", { class: "pill primary wide", onclick: attempt(async () => {
    look.disabled = true;
    try {
      const { found } = await act("update-check");
      if (found) { about.close(); openUpdate(); } else toast("已经是最新版", { icon: "check:bold" });
    } finally { look.disabled = false; }
  }) }, "检查更新");
  const about = openDialog({
    title: "版本", sub: S.state.app.version, width: 440, sheet: true,
    body: [card(line({ text: "自动检查更新", sub: "有新版本就提醒，不会自己安装", right: toggle(S.state.settings.updates, "自动检查更新", (updates) => setVoice({ updates })) })), look],
  });
}

export function renderUpdate() {
  const { update } = S.state;
  if (!changed("update", [update?.version ?? "", overlayOpen()]) || !update || overlayOpen() || told.get() === update.version) return;
  told.set(update.version);
  toast(`有新版本 ${update.version}`, { icon: "download-simple", stay: 12000, action: { text: "看看", run: openUpdate } });
}
