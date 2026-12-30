// Sounds and notifications: what happens while nobody looks at the window.
// The sounds are made here, so there are no files and no licences.
import { S, clientById, hereId, online, peopleIn, selfId } from "./core.js";
import { isForMe, previewText, splitQuote } from "./format.js";
import { openPrivate, setPage, showChat } from "./shell.js";
import { allNames, myName } from "./talk.js";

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

/** Away from the window: another program is in front, or the phone is locked. */
const unseen = () => document.hidden || !document.hasFocus();

/** What a notification leads to: a private conversation, or CHANNEL for the chat of our channel. */
const CHANNEL = "#";
function open(uid) {
  if (!uid || !online()) return;
  if (uid !== CHANNEL) return openPrivate(uid, (S.state.conversations ?? []).find((c) => c.uid === uid)?.name ?? "");
  setPage("channels");
  showChat(true);
}

function notify(title, body, uid) {
  if (!S.state.settings.notify || !unseen()) return;
  if (window.OTS3Shell?.showNotice) return void window.OTS3Shell.showNotice(title, body, uid || "");
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") return void Notification.requestPermission();
  if (Notification.permission !== "granted") return;
  const note = new Notification(title, { body, tag: uid || title, silent: true }); // the sound is ours
  note.onclick = () => {
    window.focus();
    window.desktop?.focus?.();
    open(uid);
    note.close();
  };
}

let before = null;

/** Compare with the last state, once per render. */
export function renderAlerts() {
  const s = S.state;
  const now = {
    phase: s.phase, here: hereId(), ids: new Set(peopleIn(hereId()).map((c) => c.id)), input: s.voice.inputMuted, output: s.voice.outputMuted, active: s.voice.active,
    notice: s.notices.at(-1)?.id ?? 0, streams: new Set(s.streams.list.filter((x) => clientById(x.clientID)?.channelID === hereId()).map((x) => x.id)),
    last: new Map((s.conversations ?? []).map((c) => [c.uid, c.messages.at(-1)?.ts ?? 0])), said: online() ? Math.max(before?.said ?? 0, (s.chat ?? []).at(-1)?.id ?? 0) : 0,
  };
  const old = before;
  before = now;
  if (!old) return;
  const sound = (name) => { if (s.settings.sounds) play(name); };
  if (old.phase === "connected" && now.phase === "reconnecting") { sound("lost"); notify("和服务器断开了", "正在自动重连"); }
  if (old.phase === "reconnecting" && now.phase === "connected") sound("back");
  if (!online() || old.phase !== "connected" || now.phase !== "connected") return;

  if (now.active && old.active && now.input !== old.input) sound(now.input ? "mute" : "unmute");
  const quiet = now.output; // "闭听" silences everything but the own mute key
  if (now.here === old.here && now.here && !quiet) {
    const came = [...now.ids].some((id) => !old.ids.has(id) && id !== selfId());
    const went = [...old.ids].some((id) => !now.ids.has(id));
    if (came) sound("join");
    else if (went) sound("leave");
    if ([...now.streams].some((id) => !old.streams.has(id))) sound("share");
  }
  for (const n of s.notices.filter((x) => x.id > old.notice)) {
    if (n.kind !== "poke") continue;
    if (!quiet) sound("poke");
    notify(`${n.from} 戳了你一下`, n.text || "", n.uid);
  }
  const called = (s.chat ?? []).findLast((m) => m.id > old.said && !m.self && !m.old && m.kind === "channel" && isForMe(m.text, myName(), allNames()));
  if (called) {
    if (!quiet) sound("call");
    notify(`${called.from} ${splitQuote(called.text).quote?.name ? "回复了你" : "叫你"}`, previewText(called.text), CHANNEL);
  }
  for (const c of s.conversations ?? []) {
    const m = c.messages.at(-1);
    if (!m || m.self || m.kind === "poke" || m.ts <= (old.last.get(c.uid) ?? 0) || Date.now() - m.ts > 60_000) continue;
    if (!quiet) sound("message");
    notify(c.name || "私聊", previewText(m.text), c.uid);
  }
}

/** A tapped notification on the phone, called by MainActivity.java. */
window.__ots3Open = open;
