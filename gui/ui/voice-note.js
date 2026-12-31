// Spoken messages: recording one, and playing sounds right in the chat.
import { S, api, h, ic } from "./core.js";
import { fail, hint, openDialog } from "./overlay.js";
import { spokenSeconds } from "./format.js";

const MAX_SECONDS = 180;
const BARS = 34;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/* ---------------- playing ---------------- */

let playing = null; // the one sound that is heard: { audio, stop }

/** Heights that look like speech, always the same for the same file. */
function shape(name) {
  let seed = 7;
  for (const c of name) seed = (seed * 31 + c.codePointAt(0)) >>> 0;
  return Array.from({ length: BARS }, (_, i) => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const swell = 0.45 + 0.55 * Math.abs(Math.sin((i / BARS) * 9.4 + (seed % 7) * 0.12));
    return Math.max(0.16, swell * (0.35 + ((seed >>> 16) % 100) / 154));
  });
}

export function audioPreview(file, src, href) {
  const spoken = spokenSeconds(file.name);
  const bars = h("span", { class: "sound-bars", "aria-hidden": "true" }, shape(file.name).map((x) => h("i", { vars: { height: `${Math.round(x * 100)}%` } })));
  const time = h("small", {}, spoken ? clock(spoken) : "");
  const key = h("span", { class: "sound-key" }, ic("play:fill", 20));
  let mine = null;
  const all = () => spoken || (Number.isFinite(mine?.audio.duration) ? mine.audio.duration : 0);
  const show = () => {
    const at = mine?.audio.currentTime ?? 0;
    const part = all() ? at / all() : 0;
    [...bars.children].forEach((bar, i) => bar.classList.toggle("on", Boolean(mine) && i < part * BARS));
    time.textContent = mine && at > 0 ? clock(at) : all() ? clock(all()) : "";
  };
  const sign = (on) => key.replaceChildren(ic(on ? "pause:fill" : "play:fill", 20));
  const stop = () => { mine?.audio.pause(); if (playing === mine) playing = null; mine = null; sign(false); show(); };
  const toggle = () => {
    if (mine && !mine.audio.paused) { mine.audio.pause(); return void sign(false); }
    if (!mine) {
      playing?.stop();
      const audio = new Audio(src);
      mine = playing = { audio, stop };
      audio.addEventListener("timeupdate", show);
      audio.addEventListener("loadedmetadata", show);
      audio.addEventListener("ended", stop);
      audio.addEventListener("error", () => { if (!mine) return; stop(); fail(new Error("这段声音放不出来，可以长按存下来")); });
    }
    sign(true);
    mine.audio.play().catch(() => {});
  };
  bars.addEventListener("click", (e) => {
    if (!mine || !all()) return;
    e.stopPropagation();
    const r = bars.getBoundingClientRect();
    mine.audio.currentTime = Math.max(0, Math.min(0.99, (e.clientX - r.left) / r.width)) * all();
    show();
  });
  return h("span", { class: "sound", role: "button", tabindex: "0", dataset: { href }, "aria-label": spoken ? `语音，${spoken} 秒` : `播放 ${file.name}`, onclick: toggle },
    key, h("span", { class: "sound-body" }, spoken ? null : h("b", {}, file.name), bars), time);
}

/* ---------------- recording ---------------- */

const stamp = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
export const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const KINDS = [["audio/webm;codecs=opus", "webm"], ["audio/mp4", "m4a"], ["audio/ogg;codecs=opus", "ogg"]];

/** Records at once; `send(file)` when it is wanted. The channel does not hear it: our microphone is closed there meanwhile. */
export async function recordNote(send) {
  const voice = S.state.voice;
  const hush = voice.active && !voice.inputMuted;
  let stream;
  try {
    if (hush) await api("/api/mute", { input: true });
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    if (hush) api("/api/mute", { input: false }).catch(() => {});
    return void fail(new Error(error?.name === "NotAllowedError" ? "没有麦克风权限，去手机设置里打开" : error?.name === "NotFoundError" ? "没找到麦克风" : `录不了：${error?.message ?? error}`));
  }
  const [type, ending] = KINDS.find(([kind]) => MediaRecorder.isTypeSupported(kind)) ?? ["", "webm"];
  const recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 48_000 });
  const parts = [];
  recorder.addEventListener("dataavailable", (e) => { if (e.data.size) parts.push(e.data); });
  const context = new AudioContext();
  const meter = context.createAnalyser();
  meter.fftSize = 512;
  context.createMediaStreamSource(stream).connect(meter);
  const samples = new Uint8Array(meter.fftSize);
  const from = Date.now();
  const seconds = () => (Date.now() - from) / 1000;
  const time = h("b", { class: "note-time" }, "0:00");
  const bars = h("div", { class: "note-bars", "aria-hidden": "true" }, Array.from({ length: 48 }, () => h("i")));
  let done = false;
  const timer = setInterval(() => {
    meter.getByteTimeDomainData(samples);
    let peak = 0;
    for (const x of samples) peak = Math.max(peak, Math.abs(x - 128) / 128);
    const bar = bars.firstChild;
    bar.style.height = `${Math.round(6 + Math.min(1, peak * 2.2) * 94)}%`;
    bars.append(bar);
    time.textContent = clock(seconds());
    if (seconds() >= MAX_SECONDS) finish(true);
  }, 90);
  const close = () => {
    clearInterval(timer);
    for (const track of stream.getTracks()) track.stop();
    context.close().catch(() => {});
    if (hush) api("/api/mute", { input: false }).catch(() => {});
  };
  async function finish(wanted) {
    if (done) return;
    done = true;
    const length = Math.max(1, Math.round(seconds()));
    const ended = new Promise((resolve) => { recorder.addEventListener("stop", resolve, { once: true }); });
    if (recorder.state !== "inactive") { recorder.stop(); await ended; }
    close();
    dialog.close();
    if (!wanted) return;
    if (seconds() < 0.8 || !parts.length) return void fail(new Error("太短了，没发出去"));
    send(new File(parts, `语音-${stamp()}-${length}s.${ending}`, { type: (type || "audio/webm").split(";")[0] }));
  }
  const dialog = openDialog({
    title: "正在录音", width: 420, sheet: true, cls: "note",
    body: [bars, time, h("div", { class: "note-keys" }, h("button", { class: "pill", onclick: () => finish(false) }, "不要了"), h("button", { class: "round primary note-send", "aria-label": "发送", onclick: () => finish(true) }, ic("paper-plane-right:fill", 30)), h("span", { class: "note-gap" })),
      hint(hush ? "录的时候频道里听不到你，录完自动开麦。最长 3 分钟。" : "最长 3 分钟。", "center")],
    onClose: () => { finish(false); },
  });
  recorder.start(500);
}
