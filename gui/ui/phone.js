// What Android and the maker of the phone allow in the background, with the way
// to their pages: android/…/PhoneSettings.java.
import { S, h, ic } from "./core.js";
import { card, hint, line, toast } from "./overlay.js";

const shell = () => window.OTS3Shell;
/** { sdk, maker, notices, banners, battery, microphone }, or null in a browser and on the desktop. */
export const phoneState = () => { try { return JSON.parse(shell().phoneState()); } catch { return null; } };

const STOPS = /xiaomi|redmi|poco|oppo|realme|oneplus|vivo|iqoo|huawei|honor|meizu/; // these end what runs in the background, unless told not to
const watching = new Set();
/** Called by MainActivity.java when the app is in front again. */
window.__ots3Phone = () => { for (const draw of watching) draw(); };

const state = (good) => h("span", { class: `allowed ${good ? "yes" : "no"}` }, good ? [ic("check:bold", 15), "好了"] : "去打开");

/** Rows for the dialog about notifications, always as Android has it now. Nothing on the desktop. */
export function phoneRows(dialogClosed) {
  if (!phoneState()) return null;
  const box = h("div", { class: "group" });
  const draw = () => {
    if (dialogClosed()) return void watching.delete(draw);
    const p = phoneState();
    const row = (text, sub, good, what) => line({ text, sub, right: state(good), onclick: () => shell().openPhone(what) });
    box.replaceChildren(h("h3", { class: "label" }, "手机允许了吗"), card(
      row("发通知", p.notices ? "手机允许发通知" : "现在手机不让发，收不到消息", p.notices, "notices"),
      p.notices ? line({ text: "从屏幕上面弹出来", sub: STOPS.test(p.maker) ? "没弹出来就点进去，把“悬浮通知”或“横幅”打开" : p.banners ? "没弹出来就点进去看看" : "现在只在通知栏里，不会弹", right: p.banners ? h("span", { class: "allowed" }, "去看看") : state(false), onclick: () => shell().openPhone("notices") }) : null,
      row("后台不受省电限制", p.battery ? "切到后台、锁屏都能收消息" : "不打开的话，过一会儿手机会停掉它", p.battery, "battery"),
      STOPS.test(p.maker) ? line({ text: "自启动", sub: "这个牌子的手机要另外允许，不然后台会被关掉", right: h("span", { class: "allowed" }, "去打开"), onclick: () => shell().openPhone("autostart") }) : null),
    hint("用着的时候，通知栏里会一直有一条“语音客户端运行中”。它在，消息和语音就不断；点上面的“退出”才是真的关掉。"));
  };
  watching.add(draw);
  draw();
  return box;
}

const asked = {
  get() { try { return Number(localStorage.getItem("ots3.phone-asked")) || 0; } catch { return 0; } },
  set() { try { localStorage.setItem("ots3.phone-asked", String(Date.now())); } catch { /* asked again next time */ } },
};

/** Once a week at most, when messages would not arrive. */
export function remindPhone(open) {
  const p = phoneState();
  if (!p || !S.state.settings.notify || (p.notices && p.battery) || Date.now() - asked.get() < 7 * 24 * 3600 * 1000) return;
  asked.set();
  toast(p.notices ? "切到后台久了，可能收不到消息" : "手机不让发通知，切到后台收不到消息", { icon: "bell", stay: 14000, action: { text: "去设置", run: open } });
}
