// What Android and the maker of the phone allow in the background, with the way
// to their pages: android/…/PhoneSettings.java.
import { S, act, h, ic, setVoice } from "./core.js";
import { card, fail, hint, line, toast, toggle } from "./overlay.js";

const shell = () => window.OTS3Shell;
/** What PhoneSettings.state() says, or null in a browser. */
export const phoneState = () => { try { return JSON.parse(shell().phoneState()); } catch { return null; } };

const STOPS = /xiaomi|redmi|poco|oppo|realme|oneplus|vivo|iqoo|huawei|honor|meizu/; // these end what runs in the background, unless told not to
const watching = new Set();
const redraw = () => { for (const draw of watching) draw(); };
let settings = null; // opens the dialog with the rows below
/** Called by MainActivity.java when the app is in front again. */
window.__ots3Phone = () => {
  redraw();
  setTimeout(redraw, 1200); // Notices.java looks a moment later what became of the test
  if (S.state && !watching.size) tellStopped();
};

/** Silence in the background keeps the phone from stopping us, but only while there is something to hear of. */
let steady = null;
export function renderPhone() {
  const on = S.state.settings.steady && S.state.phase !== "disconnected";
  if (on === steady || !shell()?.setSteady) return;
  steady = on;
  shell().setSteady(on);
}

const length = (seconds) => (seconds < 90 ? `${seconds} 秒` : seconds < 5400 ? `${Math.round(seconds / 60)} 分钟` : `${Math.round(seconds / 3600)} 小时`);

/* ---------------- a message to try it with ---------------- */

const TEST_MS = 8000; // src/gui/ts3-actions.mjs
let testFrom = 0;

/** [good, words] about the last test: true, false, or null while there is nothing to say yet. */
export function testWords(p, from, now) {
  if (!from) return [null, "按一下，马上回到桌面，8 秒后会来一条"];
  const { test, testAt, trouble } = p.told ?? {};
  const stopped = p.away?.stopped ?? 0;
  const came = testAt >= from;
  if (came && test === "error") return [false, `软件发不出去，把这页截图发给我：${trouble}`];
  if (came && test === "hidden") return [false, "软件发了，手机没让它出来。点上面的“发通知”，把里面的开关全打开"];
  if (came && test === "shown") {
    return stopped > 4 ? [false, `来是来了，但中间手机把软件停了 ${length(stopped)}，消息会晚到。把上面几项都打开`]
      : [true, "手机收下了，在通知栏里。没从上面弹出来的话，点“从屏幕上面弹出来”"];
  }
  if (now - from < TEST_MS + 1500 || (came && test !== "front")) return [null, "现在回到桌面等着…"];
  if (stopped > 4) return [false, `手机把后台的软件停了 ${length(stopped)}，所以没收到。把上面几项都打开`];
  if (came) return [false, "消息来的时候软件还开着，不算。再按一次，马上回到桌面"];
  return [false, "没有收到，把这页截图发给我"];
}

async function tryIt() {
  testFrom = Date.now();
  redraw();
  for (const ms of [TEST_MS + 600, TEST_MS + 1600]) setTimeout(redraw, ms);
  try { await act("alert-test"); } catch (error) { testFrom = 0; redraw(); fail(error); }
}

const state = (good) => h("span", { class: `allowed ${good ? "yes" : "no"}` }, good ? [ic("check:bold", 15), "好了"] : "去打开");

function tryRow(p) {
  const [good, words] = testWords(p, testFrom, Date.now());
  return card(line({ text: "试一下能不能收到", sub: h("span", { class: `trial ${good === null ? "" : good ? "yes" : "no"}`, "aria-live": "polite" }, words), right: h("button", { class: "allowed no", onclick: tryIt }, "试一下") }));
}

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
      STOPS.test(p.maker) ? line({ text: "自启动", sub: "这个牌子的手机要另外允许，不然后台会被关掉", right: h("span", { class: "allowed" }, "去打开"), onclick: () => shell().openPhone("autostart") }) : null,
      shell().setSteady ? line({ text: "后台防停", sub: "后台放一段听不见的声音，多费一点电", right: toggle(S.state.settings.steady, "后台防停", (on) => setVoice({ steady: on }).catch(fail)) }) : null),
    shell().notice ? tryRow(p) : null,
    hint("用着的时候，通知栏里一直有一条，写着你在哪个频道，能直接闭麦。它在，消息和语音就不断；点上面的“退出”才是真的关掉。"));
  };
  watching.add(draw);
  draw();
  return box;
}

const asked = {
  get() { try { return Number(localStorage.getItem("ots3.phone-asked")) || 0; } catch { return 0; } },
  set() { try { localStorage.setItem("ots3.phone-asked", String(Date.now())); } catch { /* asked again next time */ } },
};

let told = 0;
/** Back in the app, and the phone had stopped it meanwhile, or kept the messages to itself. */
function tellStopped() {
  const p = phoneState();
  const stopped = p?.away?.stopped ?? 0;
  const hidden = p?.told?.counts?.hidden ?? 0;
  if ((stopped < 60 && !hidden) || !settings || !S.state.settings.notify || S.state.phase === "disconnected" || Date.now() - told < 6 * 3600 * 1000) return;
  told = Date.now();
  toast(hidden ? `有 ${hidden} 条消息，手机没让通知出来` : `刚才在后台时，手机把软件停了 ${length(stopped)}，那时的消息收不到`, { icon: "bell", stay: 14000, action: { text: "去设置", run: settings } });
}

/** Once a week at most, when messages would not arrive. */
export function remindPhone(open) {
  settings = open;
  const p = phoneState();
  if (!p || !S.state.settings.notify || (p.notices && p.battery) || Date.now() - asked.get() < 7 * 24 * 3600 * 1000) return;
  asked.set();
  toast(p.notices ? "切到后台久了，可能收不到消息" : "手机不让发通知，切到后台收不到消息", { icon: "bell", stay: 14000, action: { text: "去设置", run: open } });
}
