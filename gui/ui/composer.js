// The input under a conversation: text, files, what is being answered, and
// calling people with @.
import { S, act, api, avatar, byTouch, bytes, changed, channelById, clientByUid, h, hereId, ic, iconButton, isPhone, noteOf, render, selfId } from "./core.js";
import { fail, hint, line, openDialog, openMenu, toast } from "./overlay.js";
import { fileLink, thumbOf } from "./bbcode.js";
import { uploadTo } from "./files.js";
import { canRecord, recordNote } from "./voice-note.js";
import { EVERYONE, excerptOf, splitQuote, withQuote } from "./format.js";
import { callable, peerName, privateMode, talkKey, writerOf } from "./talk.js";
import { renderWhisper } from "./whisper.js";

const $ = (id) => document.getElementById(id);

/* ---------------- drafts ---------------- */

const drafts = new Map(); // conversation -> { text, reply }
let openKey = "";
let reply = null; // { name, text, source } of what is being answered

export function renderComposer() {
  const input = $("chatInput");
  const key = talkKey();
  if (key !== openKey) {
    if (openKey) drafts.set(openKey, { text: input.value, reply });
    openKey = key;
    input.value = drafts.get(key)?.text ?? "";
    reply = drafts.get(key)?.reply ?? null;
    closePicker();
    grow();
  }
  const peer = clientByUid(S.local.peer);
  const name = peerName();
  const wide = isPhone() ? "" : "，回车发送";
  input.placeholder = privateMode() ? (peer ? `私聊 ${name}${wide}` : `${name} 不在线，发了等上线再收到`) : `发到 ${channelById(hereId())?.name ?? "频道"}${wide}`;
  const typed = Boolean(input.value.trim());
  const canWhisper = privateMode() && Boolean(peer) && peer.id !== selfId();
  // Phones have one button: it sends once there is text, else it is for the voice.
  $("send").hidden = isPhone() && !typed && (!privateMode() || canWhisper);
  $("hold").hidden = isPhone() ? typed || (privateMode() && !canWhisper) : !canWhisper;
  if (changed("hold", [privateMode(), canWhisper])) {
    $("hold").replaceChildren(ic(privateMode() ? "ear:fill" : "microphone:fill", 24));
    const text = privateMode() ? "按住密语，只有对方听得到" : "按住说话";
    $("hold").title = text;
    $("hold").setAttribute("aria-label", text);
  }
  if (changed("reply", reply)) {
    $("replyBar").hidden = !reply;
    if (reply) $("replyBar").replaceChildren(...[ic("arrow-bend-up-left", 20), thumbOf(reply.source), h("span", { class: "line-text" }, h("b", {}, `回复 ${reply.name}`), h("small", {}, reply.text)), iconButton("x:bold", "不回复了", () => setReply(null), { class: "flat", size: 15 })].filter(Boolean));
  }
  if (changed("composerShown", input.offsetWidth)) grow();
  renderWhisper();
}

function grow() {
  const input = $("chatInput");
  if (!input.offsetParent) return; // hidden: there is nothing to measure
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

/** Phones keep their keyboard closed until it is asked for. */
const focusInput = (always = false) => { if (always || !isPhone()) $("chatInput").focus(); };

function setReply(next) {
  reply = next;
  render();
}

export function startReply(message) {
  setReply({ name: writerOf(message), text: excerptOf(message.text), source: message.text });
  focusInput(true);
}

/** Put text where the caret is. */
export function insert(text, from = null) {
  const input = $("chatInput");
  const end = input.selectionEnd ?? input.value.length;
  input.setRangeText(text, from ?? input.selectionStart ?? end, end, "end");
  grow();
  renderComposer();
}

/** The words of a message that was taken back, for another try. */
export function writeAgain(text) {
  const { quote, body } = splitQuote(text);
  $("chatInput").value = "";
  if (quote) setReply({ name: quote.name, text: quote.text, source: "" });
  insert(body, 0);
  focusInput(true);
}

/** Tell the other one that we write: now and then, not with every letter. */
let toldAt = 0;
function tellTyping() {
  if (!privateMode() || !$("chatInput").value.trim() || !clientByUid(S.local.peer) || Date.now() - toldAt < 4000) return;
  toldAt = Date.now();
  act("typing", { uid: S.local.peer }).catch(() => {});
}

export function callOut(name) {
  insert(`@${name} `);
  focusInput(true);
}

/** The next step back inside the input. False when there is none. */
export function closeInput() {
  if (!$("callBox").hidden) { closePicker(); return true; }
  if (reply) { setReply(null); return true; }
  return false;
}

/* ---------------- sending ---------------- */

async function send() {
  const input = $("chatInput");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  closePicker();
  grow();
  try {
    await say(text);
  } catch (error) {
    if (!input.value) input.value = text;
    grow();
    fail(error);
  }
  renderComposer();
}

/** Say something in the open conversation, as the answer to what was picked. */
export async function say(text) {
  const key = talkKey();
  const uid = privateMode() ? S.local.peer : null;
  const quote = reply;
  setReply(null);
  try {
    await sendText(withQuote(quote, text), uid);
  } catch (error) {
    if (quote && !reply && key === talkKey()) setReply(quote);
    throw error;
  }
}

export async function sendText(text, uid) {
  if (!uid) return api("/api/message", { text });
  const result = await act("private-message", { uid, clientID: clientByUid(uid)?.id, text });
  if (result.delivered === "offline") toast("对方不在线，上线后会收到", { icon: "envelope-simple:fill" });
  return result;
}

/** Upload into our channel's files, then post a link that other TS3 clients understand too. */
export async function sendFiles(files, uid = privateMode() ? S.local.peer : null) {
  const channel = hereId();
  let quote = reply;
  setReply(null);
  for (const file of files) {
    try {
      const name = await uploadTo(channel, "/", file);
      if (!name) continue;
      await sendText(withQuote(quote, fileLink({ name, channel, size: file.size })), uid);
      quote = null; // only the first one answers
    } catch (error) {
      fail(error);
    }
  }
}

/** One of the phone's own pickers: the album, the camera. */
function choose(props) {
  const input = h("input", { type: "file", hidden: true, ...props, onchange: () => { input.remove(); if (input.files.length) sendFiles([...input.files]); } });
  input.addEventListener("cancel", () => input.remove());
  document.body.append(input);
  input.click();
}

function attach(e) {
  if (!byTouch()) return void $("fileInput").click();
  const r = e.currentTarget.getBoundingClientRect();
  const uid = privateMode() ? S.local.peer : null; // where it was begun is where it goes
  openMenu([
    canRecord() ? { icon: "microphone", text: "录一段语音", run: () => recordNote((file) => sendFiles([file], uid)) } : null,
    { icon: "images", text: "相册里的图片和视频", run: () => choose({ accept: "image/*,video/*", multiple: true }) },
    { icon: "camera", text: "拍照", run: () => choose({ accept: "image/*", capture: "environment" }) },
    { icon: "file", text: "文件", run: () => $("fileInput").click() },
  ], { x: r.left, y: r.top - 200 });
}

/** Pasting is easily done by accident: look at it first. Every screenshot comes as "image.png", so it gets a name of its own. */
function sendPasted(files) {
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const named = files.map((file, i) => (/^image\.(png|jpe?g|gif|webp)$/i.test(file.name) ? new File([file], `截图-${stamp}${i ? `-${i + 1}` : ""}.${file.name.split(".").at(-1)}`, { type: file.type }) : file));
  const addresses = [];
  const show = (file) => {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return line({ left: ic("file:fill", 26), text: file.name, sub: bytes(file.size) });
    addresses.push(URL.createObjectURL(file));
    return h("img", { class: "paste-picture", src: addresses.at(-1), alt: file.name });
  };
  const peer = privateMode();
  const dialog = openDialog({
    title: peer ? `发给 ${peerName()}` : `发到 ${channelById(hereId())?.name ?? "频道"}`, width: 480, cls: "ask paste",
    body: [named.map(show), peer ? hint("文件放在频道文件里，频道里的人也看得到。") : null],
    ok: { text: "发送", run: () => { sendFiles(named); } },
    onClose: () => { for (const address of addresses) URL.revokeObjectURL(address); },
  });
  dialog.node.querySelector(".foot-ok").focus();
}

/* ---------------- calling with @ ---------------- */

const MAX_PICKS = 7;
let picks = []; // names that fit what is typed
let picked = 0;

/** What stands between the last "@" and the caret: { from, query }, or null. */
function typedCall() {
  const input = $("chatInput");
  if (privateMode() || input.selectionStart !== input.selectionEnd) return null;
  const before = input.value.slice(0, input.selectionStart);
  const m = /(?:^|[^\w.%+-])@([^\s@]{0,20})$/.exec(before);
  return m && { from: before.length - m[1].length - 1, query: m[1].toLowerCase() };
}

function updatePicker() {
  const typed = typedCall();
  const fits = (name) => name.toLowerCase().includes(typed.query);
  const found = typed ? [...callable().filter((c) => fits(c.nickname) || fits(noteOf(c.uid))), ...(fits(EVERYONE) ? [null] : [])] : [];
  const next = found.length > MAX_PICKS ? [...found.slice(0, MAX_PICKS - 1), found.at(-1)] : found;
  if (next.length !== picks.length) picked = 0;
  picks = next;
  const box = $("callBox");
  box.hidden = !picks.length;
  box.replaceChildren(...picks.map((c, i) => h("button", {
    type: "button", role: "option", "aria-selected": String(i === picked), onpointerdown: (e) => e.preventDefault(), onclick: () => pick(i),
  }, c ? avatar(c, 32) : h("span", { class: "tile", vars: { "--s": "32px" }, dataset: { color: "blue" } }, ic("users-three:fill", 18)),
  h("b", {}, c?.nickname ?? EVERYONE), c ? noteOf(c.uid) && h("small", {}, noteOf(c.uid)) : h("small", {}, "频道里每个人都会收到提醒"))));
}

function closePicker() {
  picks = [];
  $("callBox").hidden = true;
}

function pick(i) {
  const typed = typedCall();
  const name = picks[i]?.nickname ?? EVERYONE;
  closePicker();
  if (typed) insert(`@${name} `, typed.from);
  focusInput(true);
}

/** Keys that belong to the open list. True when one was used. */
function pickerKey(e) {
  if (!picks.length || e.isComposing) return false;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    picked = (picked + (e.key === "ArrowDown" ? 1 : -1) + picks.length) % picks.length;
    updatePicker();
  } else if (e.key === "Enter" || e.key === "Tab") pick(picked);
  else return false;
  return true;
}

/* ---------------- wiring ---------------- */

export function wireComposer() {
  const input = $("chatInput");
  const enterSends = () => !(isPhone() && document.body.dataset.platform === "android");
  $("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  input.addEventListener("input", () => { grow(); tellTyping(); updatePicker(); renderComposer(); });
  input.addEventListener("click", updatePicker);
  input.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== input) closePicker(); }, 120));
  input.addEventListener("keydown", (e) => {
    if (pickerKey(e)) e.preventDefault();
    else if (e.key === "Enter" && !e.shiftKey && !e.isComposing && enterSends()) { e.preventDefault(); send(); }
  });
  input.addEventListener("keyup", (e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) updatePicker(); });
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) { e.preventDefault(); sendPasted(files); }
  });
  $("attach").addEventListener("click", attach);
  $("fileInput").addEventListener("change", (e) => { sendFiles([...e.target.files]); e.target.value = ""; });
  $("send").addEventListener("pointerdown", (e) => e.preventDefault()); // keep the keyboard open
}
