// Shared by every part of the page: state, requests, small DOM helpers.
import { ICONS } from "./icons.js";

/** `state` comes from the backend; `local` is what only this page knows. */
export const S = {
  state: null,
  local: {
    page: "channels", // "channels" | "private" | "music" | "me"
    chatOpen: false, // phones: list or conversation
    chatThere: false, // it lies beside the list, also while it moves out
    peer: "", // unique id of the open private conversation
    peerName: "",
    panelOpen: false, // voice panel as a sheet
    sliding: false, // the pages are moving: ui/swipe.js
    formOpen: false,
    search: "",
    expanded: new Set(), // channels whose people are listed
    passwords: new Map(), // channel id -> password used to enter it, for its files
    lastSeenChatId: 0,
    unread: 0,
    called: false, // one of the unread messages is for us
  },
};

/* ---------------- DOM ---------------- */

const SVG = "http://www.w3.org/2000/svg";

/** h("button", { class: "row", onclick, "aria-label": "…" }, child, "text") */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "vars") for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key in node && ["value", "checked", "disabled", "hidden", "type", "readOnly", "maxLength", "htmlFor"].includes(key)) node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  if (tag === "button" && !props?.type) node.type = "button";
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

/** An icon: ic("microphone"), ic("microphone:fill", 24). */
export function ic(name, size = 22) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 256 256");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.icon = name;
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", ICONS[name] ?? "");
  svg.append(p);
  return svg;
}

export function iconButton(name, label, onclick, props = {}) {
  const { size = 22, class: cls = "", ...rest } = props;
  return h("button", { class: `round ${cls}`, title: label, "aria-label": label, onclick, ...rest }, ic(name, size));
}

export const lite = () => document.body.dataset.platform === "android";
export const isPhone = () => window.matchMedia("(max-width: 760px)").matches;
/** Fingers and the phone's own album: also a tablet held sideways, which is as wide as a window. */
export const byTouch = () => lite() || isPhone();
/** Wide windows keep the voice panel open on the right; elsewhere it is a sheet. */
export const panelDocked = () => window.matchMedia("(min-width: 1180px)").matches;

const drawn = new Map();
/** Rebuild a section only when what it shows changed: the state arrives at least once a second. */
export function changed(section, input) {
  const key = JSON.stringify(input);
  if (drawn.get(section) === key) return false;
  drawn.set(section, key);
  return true;
}
export const forget = (section) => drawn.delete(section);

const versions = new WeakMap();
let version = 0;
/** Stands for a large part of the state in changed(): a part that did not change stays the same object. */
export function versionOf(part) {
  if (!part) return 0;
  if (!versions.has(part)) versions.set(part, ++version);
  return versions.get(part);
}

/* ---------------- requests ---------------- */

export async function api(path, body) {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || data.ok === false) throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  return data;
}

/** One of the actions in src/gui/ts3-actions.mjs. */
export const act = (name, payload = {}) => api(`/api/action/${name}`, payload);
export const setVoice = (patch) => api("/api/voice", patch);

/* ---------------- the state, read ---------------- */

export const online = () => ["connected", "reconnecting"].includes(S.state?.phase);
export const selfId = () => Number(S.state?.self?.id ?? 0);
export const hereId = () => Number(S.state?.self?.channelID ?? 0);
export const channelById = (id) => S.state?.channels.find((c) => c.id === Number(id));
export const clientById = (id) => S.state?.clients.find((c) => c.id === Number(id));
export const clientByUid = (uid) => S.state?.clients.find((c) => c.uid && c.uid === uid);
export const isSpeaking = (id) => S.state?.speaking.includes(Number(id)) ?? false;
export const people = () => (S.state?.clients ?? []).filter((c) => c.type === 0);

export function peopleIn(channelID) {
  return people().filter((c) => c.channelID === Number(channelID))
    .sort((a, b) => (b.id === selfId()) - (a.id === selfId()) || b.talkPower - a.talkPower || a.nickname.localeCompare(b.nickname));
}

/** The name we gave someone, or "". */
export const noteOf = (uid) => (uid && S.state?.contacts[uid]?.note) || "";
/** Changes with any of the notes: for changed(). */
export const notesKey = () => Object.entries(S.state?.contacts ?? {}).filter(([, c]) => c.note).map(([uid, c]) => `${uid}${c.note}`).join();
/** What someone is called on this device. To others only the nickname means something: calls and quotes keep it. */
export const nameOf = (who) => noteOf(who?.uid) || who?.nickname || who?.name || "";

/** Whether this identity has a permission. Unknown counts as yes: the server decides anyway. */
export function can(...names) {
  const mine = S.state?.permissions;
  if (!mine) return true;
  return names.some((name) => mine[name] === undefined || mine[name] > 0 || mine[name] === -1);
}

/** "[cspacer0]text" channels are only separators in TeamSpeak. Returns their text, or null. */
export function spacerText(ch) {
  const m = ch.parentID ? null : /^\[[lcr*]?spacer[^\]]*\](.*)$/i.exec(ch.name || "");
  if (!m) return null;
  const text = m[1].trim();
  return /^([^\p{L}\p{N}])\1*$/u.test(text) || /^[-=_.·—\s]*$/.test(text) ? "" : text;
}

/* ---------------- avatars and channel tiles ---------------- */

/** Same name, same colour, everywhere. */
export function tint(name) {
  let n = 0;
  for (const c of String(name)) n = (n * 31 + c.codePointAt(0)) >>> 0;
  return n % 7;
}

const initial = (name) => ([...String(name).replace(/^[^\p{L}\p{N}]+/u, "")][0] || "#").toUpperCase();

/** `who`: { nickname, uid, avatar, id }. `data-client` lets the ring follow who is talking. */
export function avatar(who, size = 40, { ring = true, dot = "" } = {}) {
  const name = who.nickname ?? who.name ?? "";
  const node = h("span", { class: "avatar", vars: { "--s": `${size}px` }, dataset: { tint: tint(name), ...(ring && who.id ? { client: who.id } : {}) } });
  if (size >= 60) node.classList.add("large");
  if (who.uid && who.avatar) {
    const img = h("img", { src: `/api/avatar?uid=${encodeURIComponent(who.uid)}&hash=${who.avatar}`, alt: "", loading: "lazy" });
    img.addEventListener("error", () => img.replaceWith(initial(name)));
    node.append(img);
  } else node.append(initial(name));
  if (ring && who.id && isSpeaking(who.id)) node.classList.add("live");
  if (dot) node.append(h("i", { class: `dot ${dot}` }));
  return node;
}

const AUTO_ICONS = [
  [/密码|私人|私密|包间|vip/i, "lock-key", "amber"],
  [/挂机|afk|离开|睡|休息/i, "moon-stars", "indigo"],
  [/歌|音乐|music|dj|电台/i, "music-notes", "ice"],
  [/等|排队|候/i, "hourglass-medium", "slate"],
  [/契约|瓦|cs|枪|射击|pubg|吃鸡|apex|val/i, "crosshair", "rose"],
  [/游戏|开黑|lol|联盟|王者|原神|dota|mc|我的世界|steam|game|黑/i, "game-controller", "violet"],
  [/影|剧|番|直播|movie/i, "film-slate", "rose"],
  [/学|作业|自习|考|毕设|课/i, "graduation-cap", "green"],
  [/工作|会议|办公|开会/i, "briefcase", "slate"],
  [/大厅|lobby|欢迎|default|主/i, "house", "blue"],
];
export const TILE_COLORS = ["blue", "teal", "indigo", "violet", "amber", "rose", "green", "slate", "ice"];
export const TILE_ICONS = ["hash", "music-notes", "game-controller", "crosshair", "sword", "trophy", "campfire", "film-slate", "headphones", "chats",
  "house", "users-three", "lock-key", "moon-stars", "hourglass-medium", "coffee", "book-open", "graduation-cap", "code", "briefcase",
  "airplane", "paint-brush", "heart", "flag", "bell", "snowflake"];

/** The icon picked on this computer, else one that fits the name. */
export function channelLook(ch) {
  const chosen = S.state?.channelIcons?.[ch.id];
  if (chosen) return chosen.split(":");
  if (ch.hasPassword) return ["lock-key", "amber"];
  const auto = AUTO_ICONS.find(([pattern]) => pattern.test(ch.name || ""));
  return auto ? [auto[1], auto[2]] : ["hash", TILE_COLORS[tint(ch.name) % 4]];
}

export function tile([icon, color], size = 46) {
  return h("span", { class: "tile", vars: { "--s": `${size}px` }, dataset: { color } }, ic(`${icon}:fill`, Math.round(size * 0.54)));
}

/* ---------------- text ---------------- */

const two = (n) => String(n).padStart(2, "0");
export const clock = (ts) => { const d = new Date(ts); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
export const clockSeconds = (ts) => `${clock(ts)}:${two(new Date(ts).getSeconds())}`;
export const dayKey = (ts) => new Date(ts).toDateString();

export function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (dayKey(ts) === dayKey(now)) return "今天";
  if (dayKey(ts) === dayKey(now.getTime() - 864e5)) return "昨天";
  const day = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === now.getFullYear() ? day : `${d.getFullYear()}年${day}`;
}

/** As in a list of conversations: time today, weekday this week, else the date. */
export function shortWhen(ts) {
  if (dayKey(ts) === dayKey(Date.now())) return clock(ts);
  const days = (Date.now() - ts) / 864e5;
  if (days < 2 && dayLabel(ts) === "昨天") return "昨天";
  if (days < 6) return `周${"日一二三四五六"[new Date(ts).getDay()]}`;
  return dayLabel(ts);
}

export function duration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
  return `${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ""}`;
}

export function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h("textarea", { value: text, style: "position:fixed;opacity:0" });
    (document.querySelector("dialog[open]:last-of-type") ?? document.body).append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/* ---------------- redraw ---------------- */

let redraw = () => {};
export const onRender = (fn) => { redraw = fn; };
export const render = () => redraw();
