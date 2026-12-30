// The voice panel, the strip above the tabs, and the talk keys.
import { S, act, api, avatar, changed, channelById, h, hereId, ic, iconButton, isPhone, isSpeaking, online, panelDocked, peopleIn, selfId, setVoice } from "./core.js";
import { attempt, fail, onHold, segmented, slider, toast } from "./overlay.js";
import { memberMenu } from "./people.js";
import { canShare, openShare, sharingNow, stopSharing, streamOf } from "./share.js";
import { openPanel } from "./shell.js";

const $ = (id) => document.getElementById(id);

/* ---------------- microphone and speaker ---------------- */

/** One tap is always enough to talk: it also turns the voice on. */
export function toggleMic() {
  const v = S.state.voice;
  (v.active ? api("/api/mute", { input: !v.inputMuted }) : setVoice({ enabled: true })).catch(fail);
}
export const toggleSound = () => api("/api/mute", { output: !S.state.voice.outputMuted }).catch(fail);
export const leaveVoice = () => setVoice({ enabled: !S.state.voice.active }).catch(fail);

export const MODES = [
  { value: "always", text: "一直开麦" },
  { value: "voice", text: "说话才开" },
  { value: "ptt", text: "按住才开" },
];

// The threshold is stored as an amplitude; people think in decibels.
export const toDb = (amplitude) => Math.round(20 * Math.log10(Math.max(amplitude, 0.001)));
export const fromDb = (db) => Math.round(10 ** (db / 20) * 10000) / 10000;

/* ---------------- panel ---------------- */

let parts = null;

function build() {
  const mode = segmented(MODES, S.state.settings.transmitMode, (transmitMode) => setVoice({ transmitMode }).catch(fail), "说话方式");
  const db = h("span", {});
  const trigger = slider({ min: -60, max: -20, value: toDb(S.state.settings.vadThreshold), label: "触发音量", oninput: (v) => { db.textContent = `${v} dB`; }, onchange: (v) => setVoice({ vadThreshold: fromDb(v) }).catch(fail) });
  const percent = h("span", {});
  const volume = slider({ value: S.state.settings.volume, label: "收听音量", oninput: (v) => { percent.textContent = `${v}%`; }, onchange: (v) => setVoice({ volume: v }).catch(fail) });
  const mic = h("button", { class: "mic-main" }, ic("microphone:fill", 50));
  const micNote = h("p", { class: "mic-note" });
  wireMic(mic);
  const speaker = h("button", { class: "round-label", onclick: toggleSound }, h("span", { class: "round big" }, ic("speaker-high:fill", 26)), h("small", {}, "扬声器"));
  const leave = h("button", { class: "round-label", onclick: leaveVoice }, h("span", { class: "round big hang" }, ic("phone-disconnect:fill", 26)), h("small", {}, "关语音"));
  const list = h("div", { class: "voices" });
  const title = h("h2", {});
  const stats = h("p", {});
  const triggerRow = h("div", { class: "tune" }, h("b", {}, "触发"), trigger, db);
  const volumeRow = h("div", { class: "tune" }, h("b", {}, "音量"), volume, percent);
  const ask = h("button", { class: "pill talk-ask", onclick: () => {
    const me = S.state.clients.find((c) => c.id === selfId());
    attempt(() => act("request-talk", { active: !me?.isRequestingTalk }))();
  } });
  const share = iconButton("screencast", "共享屏幕", () => (sharingNow() ? stopSharing() : openShare()), { class: "phone-only" });
  const noShare = h("span", { class: "phone-only gap44" }); // keeps the title in the middle
  $("panel").replaceChildren(
    h("header", { class: "panel-head" }, iconButton("caret-down:bold", "收起", () => openPanel(false), { class: "phone-only" }), h("div", { class: "bar-title" }, title, stats),
      share, noShare, iconButton("x:bold", "收起", () => openPanel(false), { class: "sheet-only" })),
    list,
    h("div", { class: "mic-area" }, h("div", { class: "mic-row" }, speaker, h("div", { class: "mic-wrap" }, mic), leave), micNote, ask),
    h("div", { class: "tunes glass" }, mode, triggerRow, volumeRow));
  parts = { mode, db, trigger, triggerRow, percent, volume, mic, micNote, speaker, leave, list, title, stats, ask, share, noShare };
}

/** In push-to-talk the big button is held; otherwise it mutes and unmutes. */
function wireMic(button) {
  let held = false;
  button.addEventListener("click", (e) => {
    if (S.state.settings.transmitMode === "ptt" && S.state.voice.active && !S.state.voice.inputMuted) return void e.preventDefault();
    toggleMic();
  });
  button.addEventListener("pointerdown", (e) => {
    if (S.state.settings.transmitMode !== "ptt" || !S.state.voice.active || S.state.voice.inputMuted || e.button > 0) return;
    held = true;
    button.setPointerCapture?.(e.pointerId);
    pushToTalk(true);
  });
  const up = () => { if (held) { held = false; pushToTalk(false); } };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, up);
  button.addEventListener("contextmenu", (e) => e.preventDefault());
}

const voiceState = (c) => {
  const mine = c.id === selfId();
  const v = S.state.voice;
  if (c.isMuted) return ["你把他静音了", "speaker-slash:fill", "warn"];
  if (c.isAway) return [c.awayMessage ? `离开，${c.awayMessage}` : "离开", "moon:fill", "gold"];
  if (mine ? v.outputMuted : c.isOutputMuted) return ["没在听", "speaker-slash:fill", "bad"];
  if (mine && !v.active) return ["语音没开", "microphone-slash:fill", "bad"];
  if (mine ? v.inputMuted : c.isInputMuted) return ["闭麦", "microphone-slash:fill", "bad"];
  if (c.isRequestingTalk) return ["申请发言", "hand-palm:fill", "ice"];
  return ["在听", "microphone:fill", ""];
};

export function renderPanel() {
  if (!parts) build();
  const v = S.state.voice;
  const s = S.state.settings;
  const members = peopleIn(hereId());
  const p = parts;
  const docked = panelDocked();
  p.title.textContent = docked ? `语音里 ${members.length} 人` : channelById(hereId())?.name ?? "语音";
  const st = v.stats;
  const total = st ? (st.rxDecoded ?? 0) + (st.rxLost ?? 0) : 0;
  const loss = total > 200 ? ((st.rxLost ?? 0) / total) * 100 : 0;
  p.stats.textContent = !v.active ? "语音没开" : [`${st?.codec ?? "Opus"} ${Math.round(st?.bitrateKbps ?? 0)} kbps`, S.state.self?.pingMs != null ? `${Math.round(S.state.self.pingMs)} ms` : "", loss >= 0.1 ? `丢包 ${loss.toFixed(1)}%` : ""].filter(Boolean).join(" · ");
  p.stats.classList.toggle("warn", loss >= 3);

  if (changed("voices", [S.state.streams.list, Boolean(S.state.streams.mine), members, v.inputMuted, v.outputMuted, v.active, isPhone()])) {
    p.list.replaceChildren(...members.map((c) => {
      const [text, icon, tone] = voiceState(c);
      const mine = c.id === selfId();
      const node = h("button", { class: "voice", dataset: { client: c.id }, onclick: (e) => { if (!mine) memberMenu(c, e.currentTarget, e); } },
        avatar(c, isPhone() ? 76 : 42), h("span", { class: "voice-text" }, h("b", {}, c.nickname), h("small", { dataset: { idle: text } }, text)),
        streamOf(c.id) || (mine && S.state.streams.mine) ? h("span", { class: "state ice shares", title: "在共享屏幕" }, ic("monitor:fill", 18)) : null,
        h("span", { class: `state ${tone}`, title: text }, ic(icon, 18)), h("span", { class: "lvl", "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i"), h("i")));
      if (!mine) onHold(node, (e) => memberMenu(c, node, e));
      return node;
    }));
    p.list.dataset.count = String(members.length);
  }
  const ptt = s.transmitMode === "ptt";
  const live = v.active && !v.inputMuted;
  p.mic.dataset.state = !v.active ? "off" : v.inputMuted ? "muted" : "live";
  if (changed("micIcon", live)) p.mic.replaceChildren(ic(live ? "microphone:fill" : "microphone-slash:fill", 50));
  const label = v.starting ? "正在打开" : !v.active ? "点一下打开语音" : v.inputMuted ? "已闭麦，点一下说话" : ptt ? "按住说话" : "点一下闭麦";
  p.mic.title = label;
  p.mic.setAttribute("aria-label", label);
  p.mic.disabled = Boolean(v.starting);
  p.micNote.textContent = live && !ptt ? "" : label;
  if (changed("speakerIcon", v.outputMuted)) p.speaker.firstChild.replaceChildren(ic(v.outputMuted ? "speaker-slash:fill" : "speaker-high:fill", 26));
  p.speaker.classList.toggle("off", v.outputMuted);
  p.speaker.lastChild.textContent = v.outputMuted ? "已静音" : "扬声器";
  p.leave.lastChild.textContent = v.active ? "关语音" : "开语音";
  p.leave.firstChild.classList.toggle("hang", v.active);
  p.leave.setAttribute("aria-label", v.active ? "关闭语音" : "打开语音");

  p.mode.set(s.transmitMode);
  p.triggerRow.hidden = s.transmitMode !== "voice";
  p.trigger.set(toDb(s.vadThreshold));
  p.db.textContent = `${p.trigger.input.value} dB`;
  p.volume.set(s.volume);
  p.percent.textContent = `${p.volume.input.value}%`;

  const me = members.find((c) => c.id === selfId());
  const needed = channelById(hereId())?.neededTalkPower ?? 0;
  p.share.hidden = !canShare();
  p.noShare.hidden = !p.share.hidden;
  if (changed("panelShare", sharingNow())) {
    const label = sharingNow() ? "停止共享屏幕" : "共享屏幕";
    p.share.replaceChildren(ic(sharingNow() ? "monitor:fill" : "screencast", 22));
    p.share.classList.toggle("hang", sharingNow());
    p.share.title = label;
    p.share.setAttribute("aria-label", label);
  }
  p.ask.hidden = !me || me.isTalker || needed <= me.talkPower;
  p.ask.textContent = me?.isRequestingTalk ? "已申请发言，点一下取消" : "这里要批准才能说话，点一下申请";
}

/* ---------------- strip ---------------- */

export function renderStrip() {
  const strip = $("strip");
  if (!strip.children.length) {
    strip.append(
      h("button", { class: "strip-open", onclick: () => openPanel(true) }, h("span", { class: "lvl", "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i"), h("i")), h("span", { class: "line-text" }, h("b", {}), h("small", {}))),
      h("button", { class: "round flat strip-mic", onclick: toggleMic }), h("button", { class: "round flat strip-sound", onclick: toggleSound }), h("button", { class: "round hang strip-leave", onclick: leaveVoice }));
  }
  const v = S.state.voice;
  const talking = peopleIn(hereId()).filter((c) => isSpeaking(c.id));
  const whispering = S.state.whispersIn.map((id) => S.state.clients.find((c) => c.id === id)?.nickname).filter(Boolean);
  strip.dataset.state = !v.active ? "off" : v.inputMuted ? "muted" : "live";
  strip.classList.toggle("talking", talking.length > 0);
  strip.querySelector("b").textContent = channelById(hereId())?.name ?? "语音";
  strip.querySelector("small").textContent = !v.active ? "语音没开" : whispering.length ? `${whispering[0]} 在对你密语` : talking.length ? `${talking.slice(0, 2).map((c) => c.nickname).join("、")} 正在说话` : v.inputMuted ? "你已闭麦" : "没有人说话";
  if (!changed("strip", [v.active, v.inputMuted, v.outputMuted])) return;
  const set = (cls, icon, label) => { const b = strip.querySelector(cls); b.replaceChildren(ic(icon, 21)); b.setAttribute("aria-label", label); b.title = label; };
  set(".strip-mic", v.active && !v.inputMuted ? "microphone:fill" : "microphone-slash:fill", !v.active ? "打开语音" : v.inputMuted ? "打开麦克风" : "闭麦");
  set(".strip-sound", v.outputMuted ? "speaker-slash:fill" : "speaker-high:fill", v.outputMuted ? "恢复收听" : "静音扬声器");
  set(".strip-leave", v.active ? "phone-disconnect:fill" : "headphones:fill", v.active ? "关闭语音" : "打开语音");
}

/* ---------------- who is talking, everywhere on the page ---------------- */

let lastSpeaking = "";
export function renderSpeaking() {
  const key = S.state.speaking.join();
  if (key === lastSpeaking && !document.querySelector("[data-client]:not([data-seen])")) return;
  lastSpeaking = key;
  const now = new Set(S.state.speaking);
  for (const node of document.querySelectorAll("[data-client], [data-member]")) {
    node.dataset.seen = "";
    const live = now.has(Number(node.dataset.client ?? node.dataset.member));
    node.classList.toggle("live", live);
    const text = node.querySelector(":scope > .voice-text > small");
    if (text) text.textContent = live ? "正在说话" : text.dataset.idle;
  }
}

/* ---------------- keys ---------------- */

let talking = false;
function pushToTalk(active) {
  if (active === talking) return;
  talking = active;
  document.body.classList.toggle("ptt", active);
  act("ptt", { active }).catch((error) => { if (active) fail(error); });
}

/** "Ctrl+Shift+M", "`", "F4" for a key event; "" for a bare modifier. */
export function keyName(e) {
  const alone = ["Control", "Shift", "Alt", "Meta"].includes(e.key);
  const code = e.code || e.key;
  const main = alone ? "" : code.replace(/^(Key|Digit)/, "").replace("Backquote", "`").replace("Space", "空格");
  if (!main) return "";
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win", main].filter(Boolean).join("+");
}

const typing = (e) => Boolean(e.target.closest?.("input:not([type=range]):not([type=checkbox]), textarea, select"));
/** A plain character must stay usable while writing a message. */
const plainKey = (name) => !name.includes("+") && !/^F\d+$/.test(name);

export function wireKeys() {
  window.addEventListener("keydown", (e) => {
    if (!S.state || !online() || document.body.dataset.recording) return;
    const name = keyName(e);
    if (!name || (plainKey(name) && typing(e))) return;
    const { pttKey, muteKey } = S.state.settings;
    if (name === pttKey) {
      e.preventDefault();
      if (!e.repeat && S.state.voice.active) {
        if (S.state.voice.inputMuted) toast("麦克风已闭麦", { icon: "microphone-slash:fill" });
        else pushToTalk(true);
      }
    } else if (name === muteKey && !e.repeat) {
      e.preventDefault();
      toggleMic();
    }
  });
  window.addEventListener("keyup", (e) => {
    if (!talking || !S.state) return;
    // Let go of any part of the combination.
    const main = S.state.settings.pttKey.split("+").at(-1);
    const name = keyName({ code: e.code, key: e.key });
    if (name === main || ["Control", "Shift", "Alt", "Meta"].includes(e.key)) pushToTalk(false);
  });
  window.addEventListener("blur", () => pushToTalk(false));
}
