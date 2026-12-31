// Channel chat and private chat: the messages, what is unread, and the list of
// private conversations.
import { S, act, avatar, changed, forget, channelById, channelLook, clientByUid, clock, copyText, dayKey, dayLabel, h, hereId, ic, iconButton, isPhone, isSpeaking, nameOf, noteOf, notesKey, online, people, peopleIn, selfId, shortWhen, tile, tint, versionOf } from "./core.js";
import { ask, closeMenu, fail, onHold, openDialog, openMenu, openRowMenu, toast } from "./overlay.js";
import { fileHref, messageBody, replay, thumbOf } from "./bbcode.js";
import { openChannelEditor } from "./channels.js";
import { callOut, closeInput, renderComposer, sendFiles, startReply, wireComposer, writeAgain } from "./composer.js";
import { forwardMessage, heart, likesRow, reactRow, recall, takenBack } from "./notes.js";
import { openFiles } from "./files.js";
import { closeFind, findQuery, foundID, markIn, matches, openFind, renderFind, wireFind } from "./find.js";
import { findQuoted, isForMe, previewText, splitQuote } from "./format.js";
import { memberMenu, openContact } from "./people.js";
import { canShare, openShare } from "./share.js";
import { openPanel, openPrivate, showChat } from "./shell.js";
import { closeStickers, keepPicture, wireStickers } from "./stickers.js";
import { allNames, chatVisible, conversation, messages, myName, peerName, privateMode, talkKey, writerOf } from "./talk.js";
import { wireHold } from "./whisper.js";

const $ = (id) => document.getElementById(id);

/* ---------------- header ---------------- */

function renderBar() {
  const bar = $("chatBar");
  const back = iconButton("caret-left:bold", "返回", () => { closeStickers(); showChat(false); }, { class: "phone-only" });
  const find = iconButton("magnifying-glass", "搜索聊天", openFind);
  // On phones the name stays in the middle: as many buttons on its left as on its right.
  const lay = (left, title, right) => bar.replaceChildren(h("div", { class: "bar-side" }, left), title, h("div", { class: "bar-side" }, right));
  if (privateMode()) {
    const peer = clientByUid(S.local.peer);
    const name = peerName();
    const where = peer ? (channelById(peer.channelID)?.name ?? "") : "";
    const typing = S.state.typing?.includes(S.local.peer);
    const status = typing ? "正在输入…" : !peer ? "不在线" : peer.isAway ? `离开${peer.awayMessage ? `，${peer.awayMessage}` : ""}` : where ? `在 ${where}` : "在线";
    const who = { ...(peer ?? { uid: S.local.peer, avatar: conversation()?.avatar }), nickname: name };
    lay([back, h("span", { class: "desk-only" }, avatar(who, 42))],
      h("div", { class: "bar-title" }, h("h1", {}, name), h("p", { class: typing ? "typing" : peer ? "" : "quiet" }, status)),
      [isPhone() ? null : find, iconButton("dots-three-vertical", "更多", (e) => (peer ? memberMenu(peer, e.currentTarget, null, { find: openFind }) : openContact({ uid: S.local.peer, avatar: conversation()?.avatar, nickname: conversation()?.name ?? S.local.peerName }, { find: openFind })))]);
    return;
  }
  const ch = channelById(hereId());
  const members = peopleIn(hereId());
  const talking = members.filter((m) => isSpeaking(m.id));
  const status = talking.length ? `${talking.slice(0, 2).map(nameOf).join("、")}${talking.length > 2 ? ` 等 ${talking.length} 人` : ""} 正在说话` : `${members.length} 人${ch?.topic ? `，${ch.topic}` : ""}`;
  lay([back, isPhone() ? find : null, ch ? h("span", { class: "desk-only" }, tile(channelLook(ch), 42)) : null],
    h("div", { class: "bar-title" }, h("h1", {}, ch?.name ?? "正在进入频道"), h("p", { class: talking.length ? "" : "quiet" }, status)), [
    canShare() && !S.state.streams.mine ? iconButton("screencast", "共享屏幕", openShare) : null,
    isPhone() ? null : find,
    iconButton("folder-open", "频道文件", () => openFiles(hereId()), { class: "desk-only" }),
    iconButton("pencil-simple", "编辑频道", () => openChannelEditor(hereId()), { class: "desk-only" }),
    iconButton("users-three", "语音里的人", () => openPanel(!S.local.panelOpen), { class: "panel-toggle" }),
  ]);
}

/* ---------------- one message ---------------- */

const service = (text) => h("div", { class: "service" }, text);

function quoteBlock(quote, m) {
  const { message, sure } = findQuoted(quote, messages().filter((x) => x.id < m.id), writerOf);
  return h("button", { class: "quote", dataset: { tint: tint(quote.name) }, onclick: () => { if (!message || !jumpTo(message.id)) toast("原来那条已经不在了"); } },
    message && sure && thumbOf(message.text), h("span", { class: "quote-text" }, h("b", {}, quote.name || "引用"), h("span", {}, quote.text)));
}

function pokeRow(m, name) {
  return h("div", { class: "service poke" }, ic("hand-pointing:fill", 18), `${m.self ? `你戳了${name}一下` : `${name}戳了你一下`}${m.text ? `：${m.text}` : ""}`);
}

const SHAPES = { file: " with-file", picture: " with-picture", video: " with-picture", sticker: " with-sticker", audio: " with-audio" };

/** What is left of a message that was taken back. */
const goneRow = (m, name) => h("div", { class: "service gone-note" }, `${m.self ? "你" : name}撤回了一条消息`, m.self && takenBack(m) ? h("button", { onclick: () => writeAgain(takenBack(m)) }, "重新编辑") : null);

/** What a message holds. What depends on its neighbours is added by dress(). */
function messageRow(m, query) {
  const { quote, body } = splitQuote(m.text);
  const content = messageBody(body);
  const row = h("div", { class: `msg${m.self ? " self" : ""}${!m.self && !privateMode() && isForMe(m.text, myName(), allNames()) ? " for-me" : ""}`, dataset: { id: m.id } },
    m.self ? null : h("span", { class: "msg-side" }),
    h("div", { class: `bubble${SHAPES[content.kind] ?? ""}` },
      h("span", { class: "from" }),
      quote ? quoteBlock(quote, m) : null,
      content.node,
      likesRow(m),
      h("time", { datetime: new Date(m.ts).toISOString(), title: new Date(m.ts).toLocaleString("zh-CN") }, m.kind === "offline" ? ic("envelope-simple:fill", 13) : null, clock(m.ts), m.self ? ic("check:bold", 13) : null)),
    h("button", { class: "msg-reply desk-only", title: "回复", "aria-label": "回复", onclick: () => startReply(m) }, ic("arrow-bend-up-left", 17)));
  if (query && matches(m, query)) for (const part of row.querySelectorAll(".text, .file-card b")) markIn(part, query);
  return row;
}

const dressed = new WeakMap(); // row -> how it looks now
/** The name on top of a group, the picture and the corner at its end. Changed in place: a picture in the row must not load again. */
function dress(row, { first, last, name, who }) {
  const look = JSON.stringify([first, last, name, who.id, who.nickname, who.avatar]);
  if (dressed.get(row) === look) return;
  dressed.set(row, look);
  row.classList.toggle("first", first);
  row.classList.toggle("last", last);
  const from = row.querySelector(".from");
  from.textContent = name;
  from.dataset.tint = tint(name);
  row.querySelector(".msg-side")?.replaceChildren(...(last ? [h("button", { class: "msg-avatar", "aria-label": `${who.nickname}的菜单`, dataset: { who: who.id ?? 0, name: who.nickname } }, avatar(who, 36))] : []));
}

/* ---------------- the list ---------------- */

// Messages of one person within five minutes form a group.
const talks = (m) => m.kind !== "server" && m.kind !== "poke" && !m.gone;
const joins = (a, b) => Boolean(a && b) && talks(a) && talks(b) && Boolean(a.self) === Boolean(b.self) && a.from === b.from && Math.abs(b.ts - a.ts) < 3e5 && dayKey(a.ts) === dayKey(b.ts);

let rows = new Map(); // what a row shows -> its node, kept from one time to the next

function buildList(list) {
  const next = new Map();
  const nodes = [];
  const put = (key, build) => {
    const node = rows.get(key) ?? build();
    next.set(key, node);
    nodes.push(node);
    return node;
  };
  const query = findQuery();
  const pictures = `${S.state.settings.showPictures} ${S.state.settings.stickerMotion}`;
  const inPrivate = privateMode();
  const peer = clientByUid(S.local.peer);
  const other = inPrivate ? { ...(peer ?? { uid: S.local.peer, avatar: conversation()?.avatar }), nickname: peerName() } : null;
  const whoOf = (m) => other ?? (m.uid && clientByUid(m.uid)) ?? { nickname: m.from, uid: m.uid, avatar: m.avatar };
  list.forEach((m, i) => {
    const before = list[i - 1];
    if (!before || dayKey(before.ts) !== dayKey(m.ts)) put(`day ${dayKey(m.ts)} ${dayLabel(m.ts)}`, () => service(dayLabel(m.ts)));
    if (m.id === newFrom && i > 0) put(`new ${m.id}`, () => h("div", { class: "service new-line" }, "以下是新消息"));
    if (m.gone) return void put(`${m.id} gone ${Boolean(takenBack(m))}`, () => goneRow(m, other?.nickname || noteOf(m.uid) || m.from));
    if (m.kind === "poke") return void put(`${m.id} ${other.nickname}`, () => pokeRow(m, other.nickname));
    if (m.kind === "server") return void put(String(m.id), () => (m.from ? h("div", { class: "service wide" }, `${m.from}：`, messageBody(m.text).node) : service(m.text)));
    const row = put(`${m.id} ${pictures} ${m.likes ? JSON.stringify(m.likes) : ""} ${query && matches(m, query) ? query : ""}`, () => messageRow(m, query));
    const first = !joins(before, m);
    const who = whoOf(m);
    dress(row, { first, last: !joins(m, list[i + 1]), who, name: !inPrivate && first && !m.self ? noteOf(m.uid) || m.from : "" });
    row.classList.toggle("hit", m.id === foundID());
  });
  rows = next;
  return nodes;
}

/** Bring the pane to these nodes and leave alone what is already in its place. */
function fill(pane, nodes) {
  let at = pane.firstChild;
  for (const node of nodes) {
    if (node === at) at = at.nextSibling;
    else pane.insertBefore(node, at);
  }
  while (at) {
    const next = at.nextSibling;
    at.remove();
    at = next;
  }
}

const nearBottom = (pane) => pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
let shown = ""; // which conversation the pane holds
let sticking = true; // at the bottom: stay there when something grows
let seenID = 0; // the newest message that was on screen
let newFrom = 0; // the first one that came while nobody looked: a line stands above it
let goToNew = false; // just opened: with many new ones that line comes first, not the end
let lookedAt = ""; // the conversation on screen, "" for none

function toBottom(smooth = false) {
  sticking = true;
  $("chatPane").scrollTo({ top: $("chatPane").scrollHeight, behavior: smooth ? "smooth" : "instant" });
  renderJump();
}

function renderPane() {
  const pane = $("chatPane");
  const list = messages();
  const key = talkKey();
  const fresh = shown !== key;
  if (fresh) { rows = new Map(); seenID = 0; }
  const stick = fresh || nearBottom(pane) || (list.at(-1)?.self && list.at(-1).id > seenID);
  shown = key;
  fill(pane, list.length ? buildList(list) : [service(privateMode() ? "还没有消息" : "这里还没有人说话")]);
  sticking = stick;
  if (stick) pane.scrollTop = pane.scrollHeight;
  if (goToNew) {
    goToNew = false;
    const line = pane.querySelector(".new-line");
    if (line && line.offsetTop < pane.scrollTop) { pane.scrollTop = line.offsetTop - 60; sticking = false; }
  }
  renderJump();
}

/** The first message that nobody has seen here yet; asked before they count as read. */
function firstNew() {
  if (privateMode()) {
    const count = conversation()?.unread ?? 0;
    return count ? messages().filter((m) => !m.self).at(-count)?.id ?? 0 : 0;
  }
  return messages().find((m) => m.id > S.local.lastSeenChatId && !m.self && !m.old && !m.gone && m.kind !== "server")?.id ?? 0;
}

/** The way back down, with how many came meanwhile. */
function renderJump() {
  const list = messages();
  if (sticking) seenID = Math.max(seenID, list.at(-1)?.id ?? 0);
  const news = list.filter((m) => m.id > seenID && !m.self).length;
  $("toBottom").hidden = sticking;
  $("toBottom").querySelector(".badge").hidden = !news;
  $("toBottom").querySelector(".badge").textContent = news > 99 ? "99+" : String(news);
}

/** False when the message is not in the open conversation. */
export function jumpTo(id) {
  const row = $("chatPane").querySelector(`.msg[data-id="${id}"]`);
  if (!row) return false;
  sticking = false;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("flash");
  void row.offsetWidth; // so that it starts again
  row.classList.add("flash");
  return true;
}

/* ---------------- what can be done with a message ---------------- */

function save(file) {
  const link = h("a", { href: fileHref(file.channel, file.path), download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
}

/** Phones have no way to mark a part of a message in the chat, so it gets a page of its own. */
const pickText = (text) => openDialog({ title: "选文字", sheet: true, width: 460, body: h("p", { class: "pick-text selectable" }, text) });

function messageMenu(m, row, e, touch) {
  const { file, kind } = messageBody(splitQuote(m.text).body);
  const text = kind === "text" ? row.querySelector(".text").innerText : "";
  const marked = touch ? "" : String(getSelection()).trim();
  const link = e.target.closest?.("a[href^=http]")?.href;
  const copy = (value) => async () => { if (await copyText(value)) toast("复制好了", { icon: "check:bold" }); };
  const items = [
    m.kind === "offline" ? null : reactRow(m, closeMenu),
    { icon: "arrow-bend-up-left", text: "回复", run: () => startReply(m) },
    !m.self && !privateMode() ? { icon: "at", text: `@${m.from}`, run: () => callOut(m.from) } : null,
    text ? { icon: "copy", text: marked ? "复制选中的" : "复制", run: copy(marked || text) } : null,
    text && touch ? { icon: "cursor-text", text: "选文字", run: () => pickText(text) } : null,
    { icon: "arrow-bend-up-right", text: "转发", run: () => forwardMessage(m) },
    link ? { icon: "link", text: "复制链接", run: copy(link) } : null,
    file && kind !== "file" ? { icon: "heart", text: "添加到表情", run: () => keepPicture(file) } : null,
    file && !file.folder ? { icon: "download-simple", text: "保存", run: () => save(file) } : null,
    m.self && m.kind !== "offline" && Date.now() - m.ts < 86_400_000 ? "-" : null,
    m.self && m.kind !== "offline" && Date.now() - m.ts < 86_400_000 ? { icon: "arrow-counter-clockwise", text: "撤回", danger: true, run: () => recall(m) } : null,
  ];
  if (touch) openRowMenu(row, items, { end: m.self });
  else openMenu(items, { x: e.clientX, y: e.clientY });
}

const messageOf = (row) => messages().find((m) => m.id === Number(row?.dataset.id));

/** Pull a message to the left to answer it. */
function wireSwipe(pane) {
  const REACH = 52;
  let row = null;
  let x = 0;
  let y = 0;
  let moving = false;
  let ready = false;
  const end = () => {
    if (!row) return;
    const m = ready && messageOf(row);
    row.style.translate = "";
    row.classList.remove("swiping", "ready");
    row = null;
    if (m) startReply(m);
  };
  pane.addEventListener("pointerdown", (e) => {
    row = e.pointerType === "touch" && e.isPrimary ? e.target.closest(".msg") : null;
    x = e.clientX;
    y = e.clientY;
    moving = false;
    ready = false;
  });
  pane.addEventListener("pointermove", (e) => {
    if (!row) return;
    const dx = e.clientX - x;
    if (!moving) {
      if (Math.abs(e.clientY - y) > 10) row = null;
      if (dx > -14 || !row) return;
      moving = true;
      row.classList.add("swiping");
    }
    const pulled = Math.max(-78, Math.min(0, (dx + 14) * 0.8));
    row.style.translate = `${pulled}px 0`;
    if (ready !== pulled <= -REACH) {
      ready = !ready;
      row.classList.toggle("ready", ready);
      if (ready) navigator.vibrate?.(10);
    }
  });
  pane.addEventListener("pointerup", end);
  pane.addEventListener("pointercancel", () => { ready = false; end(); });
}

/* ---------------- unread ---------------- */

export function countUnread() {
  const list = S.state.chat ?? [];
  const now = chatVisible() ? talkKey() : "";
  if (now !== lookedAt) {
    lookedAt = now;
    if (now) { newFrom = firstNew(); goToNew = newFrom > 0; forget("chatPane"); }
  }
  if (chatVisible() && !privateMode()) S.local.lastSeenChatId = list.at(-1)?.id ?? S.local.lastSeenChatId;
  const unread = list.filter((m) => m.id > S.local.lastSeenChatId && !m.self && !m.old && !m.gone && m.kind !== "server");
  S.local.unread = unread.length;
  S.local.called = unread.some((m) => isForMe(m.text, myName(), allNames()));
  if (chatVisible() && privateMode() && conversation()?.unread) act("chat-read", { uid: S.local.peer }).catch(() => {});
}

export const privateUnread = () => (S.state.conversations ?? []).reduce((n, c) => n + (chatVisible() && privateMode() && c.uid === S.local.peer ? 0 : c.unread), 0);

/* ---------------- the whole view ---------------- */

export function renderChat() {
  const empty = privateMode() && !S.local.peer;
  $("chatEmpty").hidden = !empty;
  for (const id of ["chatBar", "chatWrap", "composer"]) $(id).hidden = empty;
  if (empty) { $("findBar").hidden = true; return; }
  const members = privateMode() ? [clientByUid(S.local.peer)] : peopleIn(hereId());
  if (changed("chatBar", [S.local.page, S.local.peer, hereId(), members, S.state.channels, S.state.speaking, isPhone(), S.state.streams.supported, Boolean(S.state.streams.mine), S.state.typing])) renderBar();
  renderFind();
  if (changed("chatPane", [talkKey(), versionOf(privateMode() ? conversation() : S.state.chat), S.state.clients.map((c) => [c.id, c.nickname, c.avatar]), S.state.settings.showPictures, S.state.settings.stickerMotion, findQuery(), foundID(), dayKey(Date.now()), notesKey()])) renderPane();
  renderComposer();
}

/** One step back inside the chat, before the chat itself is left. */
export const closeExtras = () => closeStickers() || closeFind() || closeInput();

/* ---------------- private: list and opening ---------------- */

const MAX_HITS = 40;

/** Messages that hold what is searched for, the newest first. */
function messageHits(query) {
  return (S.state.conversations ?? []).flatMap((c) => c.messages.filter((m) => m.kind !== "poke" && !m.gone && matches(m, query)).map((m) => ({ c, m })))
    .sort((a, b) => b.m.ts - a.m.ts).slice(0, MAX_HITS);
}

/** The words around what was found. */
function around(m, query) {
  const line = previewText(m.text, true);
  const at = line.toLowerCase().indexOf(query);
  const words = h("span", {}, at > 16 ? `…${line.slice(at - 12)}` : line);
  markIn(words, query);
  if (m.self) words.prepend("你：");
  return words;
}

export function renderPrivateList() {
  const list = S.state.conversations ?? [];
  const others = people().filter((c) => c.id !== selfId());
  const query = S.local.search.trim().toLowerCase();
  if (!changed("privateList", [list.map((c) => [c.uid, c.name, c.unread, c.avatar, query ? c.messages.length : 0, c.messages.at(-1)]), others, S.state.speaking, S.state.contacts, query, S.local.peer, isPhone(), S.state.typing, dayKey(Date.now())])) return;
  const pane = $("privateList");
  const top = pane.scrollTop;
  const fits = (name) => !query || name.toLowerCase().includes(query);
  const friendly = [...others].sort((a, b) => Number(Boolean(S.state.contacts[b.uid]?.friend)) - Number(Boolean(S.state.contacts[a.uid]?.friend)));
  const strip = h("div", { class: "people-strip" }, friendly.filter((c) => fits(`${c.nickname} ${nameOf(c)}`)).map((c) => h("button", { onclick: () => openPrivate(c.uid, c.nickname) },
    avatar(c, 54, { dot: isSpeaking(c.id) ? "" : c.isAway ? "away" : "on" }), h("span", {}, nameOf(c)))));
  const nick = (c) => clientByUid(c.uid)?.nickname ?? c.name;
  const called = (c) => noteOf(c.uid) || nick(c);
  const conv = (c, small, side, onclick, props = {}) => {
    const live = clientByUid(c.uid);
    return h("button", { class: "conv", onclick, ...props },
      avatar({ ...(live ?? { uid: c.uid, avatar: c.avatar }), nickname: nick(c) }, 54, { dot: live ? (live.isAway ? "away" : "on") : "" }),
      h("span", { class: "line-text" }, h("b", {}, called(c)), small),
      h("span", { class: "conv-side" }, side));
  };
  const known_ = (c) => S.state.contacts[c.uid] ?? {};
  const ordered = [...list].sort((a, b) => Number(Boolean(known_(b).pinned)) - Number(Boolean(known_(a).pinned)));
  const talksWith = ordered.filter((c) => fits(`${c.name} ${called(c)}`)).map((c) => {
    const last = c.messages.at(-1);
    const mark = last?.kind === "poke" ? ic("hand-pointing:fill", 16) : last?.kind === "offline" ? ic("envelope-simple:fill", 16) : null;
    const text = !last ? "" : last.gone ? `${last.self ? "你" : "对方"}撤回了一条消息` : last.kind === "poke" ? `${last.self ? "你戳了对方" : "戳了你一下"}${last.text ? `：${last.text}` : ""}` : `${last.self ? "你：" : ""}${previewText(last.text)}`;
    const typing = S.state.typing?.includes(c.uid);
    const node = conv(c, h("small", { class: typing ? "typing" : c.unread ? "new" : "" }, typing ? null : mark, h("span", {}, typing ? "正在输入…" : text)),
      [h("time", { class: c.unread ? "new" : "" }, last ? shortWhen(last.ts) : ""), c.unread ? h("b", { class: "badge" }, String(c.unread)) : known_(c).quiet ? ic("bell-slash", 16) : null],
      () => openPrivate(c.uid, nick(c)), { "aria-current": c.uid === S.local.peer && !isPhone() ? "true" : null, dataset: { ...(known_(c).pinned ? { pinned: "" } : {}), ...(known_(c).quiet ? { quiet: "" } : {}) } });
    onHold(node, () => openRowMenu(node, convItems(c, nick(c))));
    return node;
  });
  const said = query ? messageHits(query).map(({ c, m }) => conv(c, h("small", {}, around(m, query)), h("time", {}, shortWhen(m.ts)), () => {
    openPrivate(c.uid, nick(c));
    jumpTo(m.id);
  })) : [];
  // Friends whom nothing was written to yet: they would be nowhere while they are away.
  const known = new Set(list.map((c) => c.uid));
  const friends = Object.entries(S.state.contacts).filter(([uid, c]) => c.friend && !known.has(uid)).map(([uid, c]) => ({ uid, name: c.name || "没有名字" }))
    .filter((c) => fits(`${nick(c)} ${called(c)}`)).sort((a, b) => Boolean(clientByUid(b.uid)) - Boolean(clientByUid(a.uid)) || called(a).localeCompare(called(b)))
    .map((c) => { const live = clientByUid(c.uid); return conv(c, h("small", {}, live ? `在 ${channelById(live.channelID)?.name ?? "别的频道"}` : "不在线"), null, () => openPrivate(c.uid, nick(c))); });
  pane.replaceChildren(...[
    strip.children.length ? strip : null,
    talksWith.length ? h("div", { class: "card convs" }, talksWith) : null,
    friends.length ? h("h3", { class: "label" }, "好友") : null,
    friends.length ? h("div", { class: "card convs" }, friends) : null,
    said.length ? h("h3", { class: "label" }, "聊天记录") : null,
    said.length ? h("div", { class: "card convs" }, said) : null,
    talksWith.length || said.length || friends.length ? null : h("p", { class: "empty" }, query ? "没有找到" : others.length ? "还没有私聊。点上面的人就能开始" : "还没有私聊，等有人上线再说"),
  ].filter(Boolean));
  pane.scrollTop = top;
}

/** A long press on a conversation. */
function convItems(c, name) {
  const known = S.state.contacts[c.uid] ?? {};
  const set = (patch) => act("contact", { uid: c.uid, name, ...patch }).catch(fail);
  return [
    { icon: known.pinned ? "push-pin-slash" : "push-pin", text: known.pinned ? "不置顶了" : "置顶", run: () => set({ pinned: !known.pinned }) },
    { icon: known.quiet ? "bell" : "bell-slash", text: known.quiet ? "恢复提醒" : "消息免打扰", run: () => set({ quiet: !known.quiet }) },
    c.unread ? { icon: "check", text: "标成已读", run: () => act("chat-read", { uid: c.uid }).catch(fail) } : null,
    { icon: "user", text: "他的资料", run: () => openContact({ uid: c.uid, avatar: c.avatar, nickname: name }) },
    "-",
    { icon: "trash", text: "删掉聊天记录", danger: true, run: async () => { if (await ask({ title: `删掉和 ${name} 的聊天？`, text: "只删这台设备上的，对方那边还在。", ok: "删掉", danger: true })) act("chat-clear", { uid: c.uid }).catch(fail); } },
  ];
}

export function newPrivate() {
  const others = people().filter((c) => c.id !== selfId() && c.uid);
  const dialog = openDialog({
    title: "发起私聊", width: 420, sheet: true,
    body: others.length ? h("section", { class: "card" }, others.map((c) => h("button", { class: "line", onclick: () => { dialog.close(); openPrivate(c.uid, c.nickname); } },
      avatar(c, 40), h("span", { class: "line-text" }, h("b", {}, nameOf(c)), h("small", {}, `在 ${channelById(c.channelID)?.name ?? "别的频道"}`))))) : h("p", { class: "empty" }, "现在没有别人在线"),
  });
}

/* ---------------- wiring ---------------- */

export function wireChat() {
  wireComposer();
  wireStickers();
  wireHold();
  wireFind(jumpTo);
  $("toBottom").append(ic("caret-down:bold", 20), h("b", { class: "badge", hidden: true }));
  $("toBottom").addEventListener("click", () => toBottom(true));

  const pane = $("chatPane");
  const openMember = (node, e = null) => {
    const client = node && S.state.clients.find((c) => c.id === Number(node.dataset.who));
    if (!client || client.id === selfId()) return false;
    memberMenu(client, node, e);
    return true;
  };
  pane.addEventListener("click", (e) => {
    if (openMember(e.target.closest(".msg-avatar, .call[data-who]"))) return;
    const sticker = e.target.closest(".sticker");
    if (sticker?.dataset.snow) replay(sticker);
    else if (sticker?.closest(".with-sticker")) messageMenu(messageOf(sticker.closest(".msg")), sticker.closest(".msg"), e, isPhone());
  });
  // Two quick taps on a message: the heart, or away with it again.
  let tapped = { at: 0, id: 0 };
  pane.addEventListener("click", (e) => {
    if (!isPhone() || e.target.closest("a, button, .sticker, .picture, .video")) return;
    const m = messageOf(e.target.closest(".bubble")?.closest(".msg"));
    if (!m) return;
    if (tapped.id === m.id && Date.now() - tapped.at < 320) { tapped = { at: 0, id: 0 }; heart(m); } else tapped = { at: Date.now(), id: m.id };
  });
  onHold(pane, (e, touch) => {
    const face = e.target.closest(".msg-avatar");
    if (face && touch && !privateMode()) { navigator.vibrate?.(12); return void callOut(face.dataset.name); }
    if (face) return void openMember(face, e);
    const row = e.target.closest(".bubble")?.closest(".msg");
    const m = messageOf(row);
    if (m && !m.gone) messageMenu(m, row, e, touch);
  }, { text: true });
  wireSwipe(pane);
  pane.addEventListener("scroll", () => {
    const now = nearBottom(pane);
    if (now === sticking && now === $("toBottom").hidden) return;
    sticking = now;
    renderJump();
  }, { passive: true });
  // A picture that loads, the keyboard or the sticker panel: the end stays in view.
  const stay = () => { if (sticking) pane.scrollTop = pane.scrollHeight; };
  pane.addEventListener("load", stay, true);
  new ResizeObserver(stay).observe(pane);

  const view = $("chatView");
  view.addEventListener("dragover", (e) => { if (online() && e.dataTransfer?.types.includes("Files")) { e.preventDefault(); view.classList.add("drop"); } });
  view.addEventListener("dragleave", (e) => { if (!view.contains(e.relatedTarget)) view.classList.remove("drop"); });
  view.addEventListener("drop", (e) => { e.preventDefault(); view.classList.remove("drop"); if (online()) sendFiles([...e.dataTransfer.files]); });
}
