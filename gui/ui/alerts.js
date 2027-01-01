// Sounds and notifications: what happens while nobody looks at the window.
// The sounds are made here, so there are no files and no licences.
// What there is to tell comes from src/gui/alerts.mjs.
import { S, api, avatar, clientById, clientByUid, hereId, isPhone, online, peopleIn, selfId } from "./core.js";
import { closeAll, fail, overlayOpen, showBanner, toast } from "./overlay.js";
import { openPanel, openPrivate, setPage, showChat } from "./shell.js";

/** Notes as [frequency, start, length] in Hz and seconds. */
const SOUNDS = {
  join: [[523, 0, 0.11], [784, 0.08, 0.2]],
  leave: [[659, 0, 0.11], [440, 0.08, 0.22]],
  message: [[1047, 0, 0.07], [1319, 0.06, 0.16]],
  call: [[988, 0, 0.08], [1319, 0.08, 0.08], [1568, 0.16, 0.22]],
  poke: [[880, 0, 0.09], [880, 0.13, 0.09], [1175, 0.26, 0.26]],
  mute: [[494, 0, 0.07], [330, 0.06, 0.14]],
  unmute: [[330, 0, 0.07], [494, 0.06, 0.14]],
  lost: [[440, 0, 0.16], [349, 0.15, 0.16], [262, 0.3, 0.34]],
  back: [[392, 0, 0.1], [523, 0.09, 0.1], [659, 0.18, 0.24]],
  share: [[587, 0, 0.09], [880, 0.08, 0.09], [1175, 0.16, 0.2]],
};

let context = null;

export function play(name, volume = S.state.settings.soundVolume) {
  if (!volume) return;
  try {
    context ??= new AudioContext({ latencyHint: "interactive" });
    if (context.state === "suspended") context.resume().catch(() => {});
    const sink = S.state.settings.browserOutputDeviceId || "";
    if (context.setSinkId && (context.sinkId || "") !== sink) context.setSinkId(sink).catch(() => {});
    const start = context.currentTime + 0.02;
    for (const [frequency, at, length] of SOUNDS[name]) {
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.type = "sine";
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start + at);
      gain.gain.linearRampToValueAtTime((volume / 100) * 0.32, start + at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + at + length);
      tone.connect(gain).connect(context.destination);
      tone.start(start + at);
      tone.stop(start + at + length + 0.02);
    }
  } catch { /* no sound device */ }
}

/** On the phone the app itself tells what happens in the background: Notices.java. */
const byPhone = () => Boolean(window.OTS3Shell);
/** Away from the window: another program is in front, or the phone is locked. (On the phone the song site may have the focus.) */
const unseen = () => document.hidden || (!byPhone() && !document.hasFocus());

/** What a notification leads to: a private conversation, or CHANNEL for the chat of our channel. */
const CHANNEL = "#";
let waiting = ""; // tapped before the page was ready
export function open(uid) {
  if (!uid) return;
  if (!S.state || !online()) { waiting = uid; return; }
  waiting = "";
  closeAll();
  openPanel(false);
  if (uid === "song") return void setPage(S.state.settings.musicUrl ? "music" : "channels"); // from the lock screen or a widget
  if (uid !== CHANNEL) return void openPrivate(uid, (S.state.conversations ?? []).find((c) => c.uid === uid)?.name ?? "");
  setPage("channels");
  showChat(true);
}

/** This conversation is on the screen right now. */
function reading(uid) {
  if (overlayOpen() || (isPhone() && (S.local.panelOpen || !S.local.chatOpen))) return false;
  return uid === CHANNEL ? S.local.page === "channels" : S.local.page === "private" && S.local.peer === uid;
}

function notify(n) {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") return void Notification.requestPermission();
  if (Notification.permission !== "granted") return;
  const note = new Notification(n.title, { body: n.text, tag: n.uid || n.title, silent: true }); // the sound is ours
  note.onclick = () => {
    window.focus();
    window.desktop?.focus?.();
    open(n.uid);
    note.close();
  };
}

/** Called once for each thing that src/gui/alerts.mjs tells. */
export function onAlert(n) {
  if (n.notify) window.OTS3Shell?.notice?.(JSON.stringify(n)); // the second way, should the first one sleep: Notices.java
  if (!S.state || n.kind === "recalled") return; // that one is only for the phone
  const away = unseen();
  const read = !away && reading(n.uid);
  if (n.sound && !n.quiet && !(away && byPhone()) && !(read && n.kind === "channel")) play(n.sound);
  if (!n.notify || read) return;
  if (away) { if (!byPhone()) notify(n); return; }
  if (!["private", "called", "channel"].includes(n.kind)) return; // app.js shows the others
  const who = clientByUid(n.kind === "private" ? n.uid : n.face) ?? { nickname: n.who, uid: n.uid };
  showBanner({ face: avatar(who, 42, { ring: false }), title: n.title, place: n.room ?? "", text: n.text || " ", run: () => open(n.uid) });
}

let before = null;

/** Compare with the last state, once per render. */
export function renderAlerts() {
  const s = S.state;
  const now = {
    phase: s.phase, here: hereId(), ids: new Set(peopleIn(hereId()).map((c) => c.id)), input: s.voice.inputMuted, output: s.voice.outputMuted, active: s.voice.active, headphonesOut: Boolean(s.voice.headphonesOut),
    streams: new Set(s.streams.list.filter((x) => clientById(x.clientID)?.channelID === hereId()).map((x) => x.id)),
  };
  const old = before;
  before = now;
  if (waiting && online()) queueMicrotask(() => open(waiting));
  if (!old) return;
  const sound = (name) => { if (s.settings.sounds) play(name); };
  if (old.phase === "connected" && now.phase === "reconnecting") sound("lost");
  if (old.phase === "reconnecting" && now.phase === "connected") sound("back");
  if (!online() || old.phase !== "connected" || now.phase !== "connected") return;
  if (now.headphonesOut && !old.headphonesOut) toast("耳机断开了，先停了收听", { icon: "speaker-slash:fill", stay: 0, action: { text: "用喇叭听", run: () => api("/api/mute", { output: false }).catch(fail) } });
  if (!now.headphonesOut && old.headphonesOut) for (const t of document.querySelectorAll('.toast[data-text="耳机断开了，先停了收听"]')) t.remove();

  if (now.active && old.active && now.input !== old.input) sound(now.input ? "mute" : "unmute");
  const quiet = now.output; // "闭听" silences everything but the own mute key
  if (now.here === old.here && now.here && !quiet) {
    const came = [...now.ids].some((id) => !old.ids.has(id) && id !== selfId());
    const went = [...old.ids].some((id) => !now.ids.has(id));
    if (came) sound("join");
    else if (went) sound("leave");
    if ([...now.streams].some((id) => !old.streams.has(id))) sound("share");
  }
}

/** A tapped notification on the phone, called by MainActivity.java. */
window.__ots3Open = open;
