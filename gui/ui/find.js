// Searching in the open conversation.
import { S, h, ic, iconButton, render } from "./core.js";
import { previewText } from "./format.js";
import { messages, talkKey } from "./talk.js";

const $ = (id) => document.getElementById(id);

let query = "";
let key = ""; // the conversation that is searched; "" while closed
let at = 0; // id of the message that is shown
let jump = () => {};

export const finding = () => key === talkKey();
export const findQuery = () => (finding() ? query : "");
export const foundID = () => (query ? at : 0);

const reads = new Map(); // message text -> what a search looks at
const words = (text) => {
  if (!reads.has(text)) {
    if (reads.size > 3000) reads.clear();
    reads.set(text, previewText(text, true).toLowerCase());
  }
  return reads.get(text);
};
export const matches = (m, what) => m.kind !== "server" && words(m.text).includes(what);
const hits = () => (query ? messages().filter((m) => matches(m, query)) : []);

export function openFind() {
  key = talkKey();
  render();
  $("findInput").focus();
  $("findInput").select();
}

/** False when it was not open. */
export function closeFind() {
  if (!key) return false;
  key = "";
  query = "";
  at = 0;
  $("findInput").value = "";
  render();
  return true;
}

export function renderFind() {
  if (key && !finding()) { closeFind(); return; }
  $("findBar").hidden = !key;
  $("chatBar").hidden ||= Boolean(key);
  if (!key) return;
  const list = hits();
  const i = list.findIndex((m) => m.id === at);
  $("findCount").textContent = !query ? "" : list.length ? `${list.length - i}/${list.length}` : "没有找到";
  for (const button of $("findBar").querySelectorAll(".step")) button.disabled = list.length < 2;
}

/** From the newest one back, as a chat is read. */
function step(by) {
  const list = hits();
  if (!list.length) return;
  const i = list.findIndex((m) => m.id === at);
  at = list[(i + by + list.length) % list.length].id;
  render();
  jump(at);
}

function search() {
  query = $("findInput").value.trim().toLowerCase();
  const list = hits();
  at = (list.find((m) => m.id === at) ?? list.at(-1))?.id ?? 0;
  render();
  if (at) jump(at);
}

/** `onJump(id)` brings a message into view. */
export function wireFind(onJump) {
  jump = onJump;
  const input = $("findInput");
  $("findBar").append(
    h("span", { class: "find-field" }, ic("magnifying-glass", 19), input, h("span", { id: "findCount", "aria-live": "polite" })),
    iconButton("caret-up:bold", "上一条", () => step(-1), { class: "step", size: 17 }),
    iconButton("caret-down:bold", "下一条", () => step(1), { class: "step", size: 17 }),
    iconButton("x:bold", "关闭搜索", closeFind, { size: 18 }));
  let typing = null;
  input.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(search, 120); });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    if (query === input.value.trim().toLowerCase()) step(e.shiftKey ? 1 : -1);
    else { clearTimeout(typing); search(); }
  });
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f" || $("chatView").hidden || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    openFind();
  });
}

/** Mark what was searched for inside a node. */
export function markIn(node, what) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const text of texts) {
    const lower = text.data.toLowerCase();
    if (lower.length !== text.data.length) continue; // letters that change length: positions would not fit
    let from = 0;
    const parts = [];
    for (let i = lower.indexOf(what); i >= 0; i = lower.indexOf(what, from)) {
      parts.push(text.data.slice(from, i), h("mark", {}, text.data.slice(i, i + what.length)));
      from = i + what.length;
    }
    if (parts.length) text.replaceWith(...parts, text.data.slice(from));
  }
}
