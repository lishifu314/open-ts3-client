// open-ts3-client frontend (desktop window and Android WebView).
// Talks to the local controller through the gui-server HTTP + SSE API (same
// origin). No framework, no inline scripts (CSP: script-src 'self').
import { BrowserAudio } from "./browser-audio.js";
import { MusicHost } from "./music-host.js";
import { S, api, avatar, changed, clientById, h, hereId, ic, iconButton, isPhone, onRender, online, panelDocked, render, selfId, setVoice } from "./ui/core.js";
import { closeTop, fail, openMenu, overlayOpen, toast } from "./ui/overlay.js";
import { closeExtras, countUnread, newPrivate, privateUnread, renderChat, renderPrivateList, wireChat } from "./ui/chat.js";
import { openChannelEditor, renderChannels } from "./ui/channels.js";
import { openFiles } from "./ui/files.js";
import { renderLogin, syncLoginSwitches, wireLogin } from "./ui/login.js";
import { openPermissions } from "./ui/perms.js";
import { checkPhone, devices, disconnect, onRefreshDevices, openDiagnostics, renderLive, renderMe } from "./ui/settings.js";
import { openPanel, openPrivate, setPage, showChat } from "./ui/shell.js";
import { onSignal, forgetShares, renderShareBar, renderStage, resetShares, wireStage } from "./ui/share.js";
import { onAlert, renderAlerts } from "./ui/alerts.js";
import { renderPhone } from "./ui/phone.js";
import { openMyCode, openScan, renderLinks } from "./ui/scan.js";
import { renderShared } from "./ui/share-in.js";
import { closeSongs, isOwn, openLists, openSongMenu, renderSongs } from "./ui/songs.js";
import { renderSounds } from "./ui/sounds.js";
import { stripHere, wireStrip } from "./ui/strips.js";
import { renderPages, wireSwipes } from "./ui/swipe.js";
import { applyTheme } from "./ui/theme.js";
import { renderUpdate } from "./ui/update.js";
import { renderPanel, renderSpeaking, renderStrip, wireKeys } from "./ui/voice.js";

const $ = (id) => document.getElementById(id);

const browserAudio = new BrowserAudio({
  onDevices: (found) => { Object.assign(devices, found); if (S.state) render(); },
  onState: (st) => { if (st.error && st.capture !== "error" && S.state?.settings.audioBackend !== "ffmpeg") toast(st.error, { tone: "bad" }); },
});
onRefreshDevices(() => browserAudio.refreshDevices());

const music = new MusicHost({ slot: $("musicSlot"), onStatus: () => { if (S.state) renderMusic(); }, moving: () => S.local.sliding });

/* ---------------- navigation ---------------- */

const TABS = [["channels", "hash", "频道"], ["private", "chat-circle-dots", "私聊"], ["music", "music-notes", "点歌"], ["me", "user-circle", "我"]];

function buildNav() {
  $("tabs").append(...TABS.map(([page, icon, text]) => h("button", { class: "tab", dataset: { page }, onclick: () => goTo(page) }, h("span", { class: "tab-icon" }, ic(icon, 25), ic(`${icon}:${icon === "hash" ? "bold" : "fill"}`, 25), h("b", { class: "badge", hidden: true })), text)));
  const side = (icon, text, onclick, page = "") => h("button", { class: "tab", dataset: { page, need: page && page !== "channels" && page !== "private" ? "" : "online" }, onclick }, h("span", { class: "tab-icon" }, ic(icon, 25), ic(`${icon}:${icon === "hash" ? "bold" : "fill"}`, 25), h("b", { class: "badge", hidden: true })), text);
  $("railTabs").append(
    side("hash", "频道", () => goTo("channels"), "channels"), side("chat-circle-dots", "私聊", () => goTo("private"), "private"), side("music-notes", "点歌", () => goTo("music"), "music"),
    side("folder-open", "文件", () => openFiles(hereId())), side("shield-check", "权限", () => openPermissions({ target: "server-group" })), h("span", { class: "grow" }), side("gear-six", "设置", () => goTo("me"), "me"));
}

/** A second tap on the open tab goes back to its first screen. */
function goTo(page) {
  if (S.local.page === page) { S.local.chatOpen = false; S.local.panelOpen = false; }
  setPage(page);
}

/* ---------------- headers ---------------- */

function renderHeads() {
  const s = S.state;
  const status = s.phase === "connected" ? `${s.clients.filter((c) => c.type === 0).length} 人在线${s.self?.pingMs != null ? ` · ${Math.round(s.self.pingMs)} ms` : ""}` : s.phase === "reconnecting" ? "断线了，正在重连…" : "正在断开…";
  $("serverName").textContent = s.server.name || s.address;
  $("serverStatus").textContent = status;
  $("serverStatus").classList.toggle("warn", s.phase !== "connected");
  const me = clientById(selfId());
  if (changed("self", [me, s.voice.inputMuted, s.voice.outputMuted, s.voice.active, s.channels.find((c) => c.id === hereId())?.name])) {
    const who = me ?? { nickname: s.self?.nickname ?? "" };
    $("railMe").replaceChildren(avatar(who, 44, { ring: false, dot: me?.isAway ? "away" : "on" }));
    $("selfBar").replaceChildren(
      h("button", { class: "self-open", onclick: () => goTo("me") }, avatar(who, 40, { dot: me?.isAway ? "away" : "on" }), h("span", { class: "line-text" }, h("b", {}, who.nickname), h("small", {}, me?.isAway ? "离开" : `在 ${s.channels.find((c) => c.id === hereId())?.name ?? "…"}`))),
      iconButton(s.voice.active && !s.voice.inputMuted ? "microphone:fill" : "microphone-slash:fill", !s.voice.active ? "打开语音" : s.voice.inputMuted ? "打开麦克风" : "闭麦", () => (s.voice.active ? api("/api/mute", { input: !s.voice.inputMuted }) : api("/api/voice", { enabled: true })).catch(fail), { class: `flat${s.voice.active && !s.voice.inputMuted ? "" : " off"}`, size: 20 }),
      iconButton(s.voice.outputMuted ? "speaker-slash:fill" : "speaker-high:fill", s.voice.outputMuted ? "恢复收听" : "闭听", () => api("/api/mute", { output: !s.voice.outputMuted }).catch(fail), { class: `flat${s.voice.outputMuted ? " off" : ""}`, size: 20 }));
  }
}

function serverMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  openMenu([
    { icon: "folder-simple-plus", text: "创建频道", run: () => openChannelEditor() },
    { icon: "shield-check", text: "服务器组和权限", run: () => openPermissions({ target: "server-group" }) },
    { icon: "info", text: "诊断和日志", run: openDiagnostics },
    "-", { icon: "sign-out", text: "断开连接", danger: true, run: disconnect },
  ], { x: r.left, y: r.bottom + 8 });
}

/** What is new here, and the codes. */
function plusMenu(e, first, code) {
  const r = e.currentTarget.getBoundingClientRect();
  openMenu([first, { icon: "scan", text: "扫一扫", run: openScan }, { icon: "qr-code", ...code }], { x: r.right - 190, y: r.bottom + 8 });
}

/* ---------------- song requests ---------------- */

function renderMusic() {
  renderSongs();
  renderShared();
  $("musicReload").hidden = isOwn();
  const url = S.state.settings.musicUrl;
  const { phase, detail } = music.status;
  const failed = phase === "error";
  $("musicRetry").hidden = !music.available || !failed;
  $("musicOpen").hidden = music.available && !failed;
  if (url) $("musicOpen").href = url;
  $("musicMessage").textContent = !music.available ? "点歌站要在应用里才能直接显示" : failed ? "点歌站打不开" : phase === "ready" ? "" : "正在打开点歌站…";
  $("musicDetail").textContent = failed ? detail : "";
  placeMusic();
}

/** The site is a native view above this page: it goes away under anything that opens, and while the pages move. */
function placeMusic() {
  const there = S.local.page === "music" && !isOwn() && !overlayOpen() && !(S.local.panelOpen && !panelDocked());
  music.set({ place: !there ? "away" : S.local.sliding ? "moving" : "here", url: isOwn() ? "" : S.state.settings.musicUrl });
}

/* ---------------- pokes, whispers, kicks ---------------- */

let lastNotice = null;
function renderNotices() {
  const list = S.state.notices;
  const newest = list.at(-1)?.id ?? 0;
  if (lastNotice === null || newest < lastNotice) { lastNotice = newest; return; }
  for (const n of list.filter((x) => x.id > lastNotice)) {
    if (n.kind === "poke") {
      toast(`${n.from} 戳了你一下${n.text ? `：${n.text}` : ""}`, { icon: "hand-pointing:fill", stay: 12000, action: n.uid ? { text: "回复", run: () => openPrivate(n.uid, n.from) } : null });
      navigator.vibrate?.([60, 60, 60]);
    } else if (n.kind === "whisper") toast(`${n.from} 在对你密语`, { icon: "ear:fill", action: n.uid ? { text: "打开", run: () => openPrivate(n.uid, n.from) } : null });
    else if (n.kind === "kick") toast(`你被 ${n.from} 踢出了${n.text ? `：${n.text}` : ""}`, { icon: "sign-out", tone: "bad", stay: 0 });
  }
  lastNotice = newest;
}

/* ---------------- render ---------------- */

let wasOnline = false;

function renderAll() {
  const s = S.state;
  if (!s) return;
  const on = online() || s.phase === "disconnecting";
  if (on !== wasOnline) {
    wasOnline = on;
    Object.assign(S.local, { chatOpen: false, panelOpen: false, formOpen: false, peer: "", peerName: "", unread: 0, called: false, lastSeenChatId: 0 });
    S.local.passwords.clear();
    S.local.expanded.clear();
    if (!on && S.local.page === "private") S.local.page = "channels";
    if (!on) { syncLoginSwitches(); forgetShares(); }
    else setTimeout(checkPhone, 6000);
  }
  if (S.local.page === "music" && !s.settings.musicUrl) S.local.page = "channels";
  const { page } = S.local;
  document.body.dataset.platform = s.app.platform;
  applyTheme(s.settings);
  Object.assign($("app").dataset, { page, online: String(on), chat: S.local.chatOpen ? "open" : "closed", panel: S.local.panelOpen ? "open" : "closed", phase: s.phase });

  if (on) countUnread();
  const badges = { channels: S.local.unread, private: on ? privateUnread() : 0 };
  for (const tab of document.querySelectorAll(".tab")) {
    tab.toggleAttribute("aria-current", tab.dataset.page === page);
    if (tab.dataset.page === "music") tab.hidden = !s.settings.musicUrl;
    if (tab.dataset.need === "online" && tab.closest("#railTabs")) tab.disabled = !on && tab.dataset.page !== "channels";
    if (tab.dataset.page === "private") tab.disabled = !on;
    const badge = tab.querySelector(".badge");
    badge.hidden = !badges[tab.dataset.page];
    badge.textContent = badges[tab.dataset.page] > 99 ? "99+" : String(badges[tab.dataset.page] || "");
  }
  const unread = badges.channels + badges.private;
  document.title = unread ? `(${unread}) TSnow` : "TSnow";

  const show = (id, visible) => { $(id).hidden = !visible; };
  // On a phone all pages lie side by side, and a finger may move to the next one at any time.
  const phone = isPhone();
  const seen = (name) => page === name || (phone && (name === "private" ? on : name !== "music" || Boolean(s.settings.musicUrl)));
  if (S.local.chatOpen) S.local.chatThere = true;
  else if (!on || !phone) S.local.chatThere = false;
  show("login", !on && seen("channels"));
  show("listChannels", on && seen("channels"));
  show("listPrivate", on && seen("private"));
  show("chatView", on && (phone ? S.local.chatThere : page === "channels" || page === "private"));
  show("musicView", seen("music"));
  show("mePage", seen("me"));
  show("panel", on);
  show("strip", on && stripHere());
  show("rail", true);

  if (!on && seen("channels")) renderLogin();
  if (on) {
    renderHeads();
    if (seen("channels")) renderChannels();
    if (seen("private")) renderPrivateList();
    if (page === "channels" || page === "private") renderChat();
    renderSounds();
    renderShareBar();
    renderStage();
    renderPanel();
    renderStrip();
    renderSpeaking();
  }
  if (seen("me")) renderMe();
  renderLive();
  renderNotices();
  renderAlerts();
  renderPhone();
  renderLinks();
  renderUpdate();
  renderPages();
  renderMusic(); // after the pages: it depends on whether they move
  if (changed("voiceError", s.voice.error || "") && s.voice.error) toast(s.voice.error, { icon: "microphone-slash:fill", tone: "bad", stay: 8000 });
}

/** One step back, as the Android back button does. False when already at the top. */
function goBack() {
  if (closeTop()) return true;
  if (S.local.panelOpen) openPanel(false);
  else if (closeExtras() || closeSongs()) return true;
  else if (S.local.chatOpen && isPhone()) showChat(false);
  else if (S.local.page !== "channels") setPage("channels");
  else if (!online() && S.local.formOpen && S.state?.profiles.length) { S.local.formOpen = false; render(); } else return false;
  return true;
}
window.__ots3Back = goBack; // called by MainActivity.java

/** No pinch and no double tap: the size is a setting (外观 → 界面大小). */
function lockZoom() {
  document.addEventListener("touchmove", (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  for (const type of ["gesturestart", "gesturechange"]) document.addEventListener(type, (e) => e.preventDefault());
}

/** Ctrl with plus, minus and zero in the desktop window, as everywhere else. */
function sizeKeys(e) {
  if (!window.desktop?.setLook || !S.state || !(e.ctrlKey || e.metaKey) || e.altKey) return;
  const now = S.state.settings.uiScale;
  const next = { "=": now + 10, "+": now + 10, "-": now - 10, 0: 100 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  setVoice({ uiScale: Math.min(140, Math.max(80, next)) }).catch(() => {});
}

/* ---------------- start ---------------- */

function wire() {
  buildNav();
  lockZoom();
  if (window.desktop?.titleBar) document.body.dataset.titlebar = "1";
  for (const node of document.querySelectorAll("[data-ic]")) node.prepend(ic(node.dataset.ic, Number(node.dataset.size) || 22));
  $("serverMenu").addEventListener("click", serverMenu);
  for (const button of document.querySelectorAll(".new-channel")) button.addEventListener("click", (e) => plusMenu(e, { icon: "folder-simple-plus", text: "创建频道", run: () => openChannelEditor() }, { text: "频道二维码", run: () => openMyCode({ id: hereId() }) }));
  $("newPrivate").addEventListener("click", (e) => plusMenu(e, { icon: "chat-circle-dots", text: "发起私聊", run: newPrivate }, { text: "我的二维码", run: () => openMyCode() }));
  for (const button of document.querySelectorAll(".scan-open")) button.addEventListener("click", openScan);
  $("railMe").addEventListener("click", () => goTo("me"));
  $("scrim").addEventListener("click", () => openPanel(false));
  $("musicRetry").addEventListener("click", () => music.reload());
  $("musicReload").addEventListener("click", () => music.reload());
  $("songMenu").addEventListener("click", openSongMenu);
  $("songLists").addEventListener("click", openLists);
  for (const input of document.querySelectorAll(".search input")) input.addEventListener("input", () => { S.local.search = input.value; render(); });
  for (const button of document.querySelectorAll(".search-open")) {
    button.addEventListener("click", () => { const box = button.closest(".list-col").querySelector(".search"); box.classList.toggle("open"); if (box.classList.contains("open")) box.querySelector("input").focus(); else { box.querySelector("input").value = ""; S.local.search = ""; render(); } });
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector("dialog[open]") && !document.body.dataset.recording && !e.isComposing) goBack(); });
  document.addEventListener("keydown", sizeKeys);
  document.addEventListener("visibilitychange", render);
  let phone = isPhone();
  window.addEventListener("resize", () => { if (phone !== isPhone()) { phone = isPhone(); while (closeTop()); } render(); });
  wireLogin();
  wireChat();
  wireKeys();
  wireStage();
  wireSwipes({ moved: () => { if (S.state && S.local.page === "music") placeMusic(); } });
  wireStrip($("strip"));
  // The lists end above whatever stands at the bottom.
  new ResizeObserver(([e]) => $("app").style.setProperty("--bottom", `${Math.round(e.borderBoxSize[0].blockSize)}px`)).observe(document.querySelector(".bottom"), { box: "border-box" });
  onRender(renderAll);
}

/** Later events leave out the large parts that did not change: keep ours. */
function take(patch) {
  S.state = { ...S.state, ...patch };
  if (!S.local.sliding) render(); // else once the page lies still: ui/swipe.js
}

function connectEvents() {
  const events = new EventSource("/api/events");
  events.addEventListener("state", (e) => {
    let patch;
    try { patch = JSON.parse(e.data); } catch { return; }
    take(patch);
  });
  events.addEventListener("alert", (e) => { try { onAlert(JSON.parse(e.data)); } catch { /* not for this page */ } });
  events.addEventListener("signal", (e) => { try { onSignal(JSON.parse(e.data)); } catch { /* not for this page */ } });
}

async function boot() {
  wire();
  browserAudio.start();
  try {
    take((await api("/api/bootstrap")).state);
    resetShares();
    syncLoginSwitches();
  } catch (error) {
    $("connectError").hidden = false;
    $("connectError").textContent = `连不上本地后端：${error.message}`;
  }
  connectEvents();
}

boot();
