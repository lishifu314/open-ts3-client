// Which part of the page is on screen. Kept apart so that every module can
// switch pages without importing the others.
import { S, isPhone, render } from "./core.js";
import { overlayOpen, toast } from "./overlay.js";

function leave(page, chatOpen = false) {
  if (S.local.page === page) return;
  Object.assign(S.local, { page, chatOpen, panelOpen: false, search: "" });
  for (const input of document.querySelectorAll(".search input")) input.value = "";
}

export function setPage(page) {
  leave(page);
  render();
}

/** Phones show the list or the conversation; wide windows both. */
export function showChat(open) {
  if (open && !["channels", "private"].includes(S.local.page)) S.local.page = "channels";
  S.local.chatOpen = open;
  render();
  if (open && !isPhone()) document.getElementById("chatInput")?.focus();
}

export function openPrivate(uid, name = "") {
  if (!uid) return void toast("这个人没有唯一标识，不能私聊", { tone: "bad" });
  S.local.peer = uid;
  S.local.peerName = name;
  leave("private", true); // at once: from the chat of a channel nothing moves to and fro
  S.local.panelOpen = false;
  showChat(true);
  if (!isPhone() && !overlayOpen()) document.getElementById("chatInput").focus();
}

export function openPanel(open) {
  S.local.panelOpen = open;
  render();
}
