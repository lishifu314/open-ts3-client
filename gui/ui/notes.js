// What can be done with a message that was sent already: take it back, react to
// it, send it on. The other phones hear of it through src/gui/side-notes.mjs.
import { S, act, avatar, channelById, clientByUid, h, hereId, nameOf, people, selfId } from "./core.js";
import { fail, hint, line, openDialog, toast } from "./overlay.js";
import { sendText } from "./composer.js";
import { splitQuote } from "./format.js";
import { privateMode } from "./talk.js";

/** As in src/gui/side-notes.mjs. */
const SIGNS = ["👍", "❤️", "😂", "😮", "😢", "🎵", "❄️", "👀"];
const where = () => (privateMode() ? S.local.peer : "");
const me = () => S.state.self?.uid ?? "";

/* ---------------- taking back ---------------- */

const AGAIN_MS = 5 * 60_000; // for so long its words can be put into the input once more
const taken = new Map(); // id -> { text, at }
export const takenBack = (m) => { const t = taken.get(`${where()} ${m.id}`); return t && Date.now() - t.at < AGAIN_MS ? t.text : ""; };

const list = (names) => (names.length > 3 ? `${names.slice(0, 3).join("、")} 等 ${names.length} 个人` : names.join("、"));

export async function recall(m) {
  const uid = where();
  taken.set(`${uid} ${m.id}`, { text: m.text, at: Date.now() });
  try {
    const { still } = await act("recall", { id: m.id, uid });
    if (still.length) toast(`你这里撤掉了。${list(still)} 那边还看得到：用的不是 TSnow，或者版本旧`, { icon: "warning-circle:fill", stay: 8000 });
    else toast("撤回了", { icon: "check:bold" });
  } catch (error) {
    taken.delete(`${uid} ${m.id}`);
    fail(error);
  }
}

/* ---------------- reactions ---------------- */

const react = (m, sign) => act("react", { id: m.id, uid: where(), sign: m.likes?.[me()] === sign ? "" : sign }).catch(fail);
export const heart = (m) => { navigator.vibrate?.(10); return react(m, "❤️"); };

/** On top of the menu of a message. */
export function reactRow(m, close) {
  return h("div", { class: "react-row", role: "group", "aria-label": "表个态" }, SIGNS.map((sign) => h("button", { "aria-pressed": String(m.likes?.[me()] === sign), "aria-label": sign, onclick: () => { close(); react(m, sign); } }, sign)));
}

const called = (uid) => { if (uid === me()) return "你"; const c = clientByUid(uid); return c ? nameOf(c) : S.state.contacts[uid]?.note || S.state.contacts[uid]?.name || "已经走了的人"; };

/** Under a message: every sign with how many. Null when there is none. */
export function likesRow(m) {
  const groups = new Map();
  for (const [uid, sign] of Object.entries(m.likes ?? {})) groups.set(sign, [...(groups.get(sign) ?? []), uid]);
  if (!groups.size) return null;
  return h("span", { class: "likes" }, [...groups].map(([sign, uids]) => h("button", { class: uids.includes(me()) ? "mine" : "", title: uids.map(called).join("、"), "aria-label": `${sign} ${uids.map(called).join("、")}`, onclick: (e) => { e.stopPropagation(); react(m, sign); } },
    h("span", {}, sign), uids.length === 1 ? called(uids[0]) : String(uids.length))));
}

/* ---------------- sending on ---------------- */

export function forwardMessage(m) {
  const { body } = splitQuote(m.text); // what it answered stays behind
  const known = new Map();
  for (const c of S.state.conversations ?? []) known.set(c.uid, { uid: c.uid, nickname: clientByUid(c.uid)?.nickname ?? c.name, avatar: c.avatar });
  for (const c of people()) if (c.id !== selfId() && c.uid && !known.has(c.uid)) known.set(c.uid, c);
  const send = (uid, name) => async () => {
    dialog.close();
    try { await sendText(body, uid); toast(`转给 ${name} 了`, { icon: "check:bold" }); } catch (error) { fail(error); }
  };
  const room = channelById(hereId());
  const dialog = openDialog({
    title: "转发给", width: 420, sheet: true,
    body: [h("p", { class: "pick-text" }, body.length > 120 ? `${body.slice(0, 120)}…` : body.startsWith("[URL") ? "一个文件或链接" : body),
      h("section", { class: "card" }, privateMode() && room ? line({ text: room.name, sub: "频道聊天", onclick: send(null, room.name) }) : null,
        [...known.values()].filter((c) => !privateMode() || c.uid !== S.local.peer).slice(0, 40).map((c) => { const name = called(c.uid) === "已经走了的人" ? c.nickname : called(c.uid); return h("button", { class: "line", onclick: send(c.uid, name) }, avatar({ ...c, id: 0 }, 38), h("span", { class: "line-text" }, h("b", {}, name), h("small", {}, clientByUid(c.uid) ? "在线" : "不在线，上线后收到"))); })),
      known.size ? null : hint("现在没有别人可以转。", "center")],
  });
}
