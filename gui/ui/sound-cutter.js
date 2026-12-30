// Cuts a sound for the board out of a music or video file: a picture of its
// loudness with two edges to pull, listening, a name and a sign.
import { S, bytes, h, ic } from "./core.js";
import { attempt, group, hint, openDialog, segmented, slider, toast } from "./overlay.js";

const RATE = 48_000;
const MAX_SECONDS = 15;
const MIN_SECONDS = 0.1;
const WINDOW = 30; // seconds that the picture shows at once
const MAX_BYTES = 80 * 1024 * 1024;
const GRAB = 26; // px around an edge
const SIGNS = ["😂", "🤣", "😭", "😱", "😡", "🥰", "🤡", "👍", "🎉", "🔥", "💀", "🐔", "🐶", "🐷", "🎵", "❓"];

const secondsText = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

async function decode(file) {
  if (file.size > MAX_BYTES) throw new Error(`文件有 ${bytes(file.size)}，要小于 ${bytes(MAX_BYTES)}`);
  try {
    return await new OfflineAudioContext(2, RATE, RATE).decodeAudioData(await file.arrayBuffer());
  } catch { throw new Error("打不开这个文件，换成 MP3、WAV、M4A 或者 MP4 试试"); }
}

/** The loudest sample of each hundredth of a second. */
function peaksOf(sound) {
  const step = RATE / 100;
  const out = new Float32Array(Math.ceil(sound.length / step));
  for (let c = 0; c < sound.numberOfChannels; c += 1) {
    const side = sound.getChannelData(c);
    for (let i = 0; i < side.length; i += 1) { const at = (i / step) | 0; const v = Math.abs(side[i]); if (v > out[at]) out[at] = v; }
  }
  return out;
}

/** From the first sound to where it falls silent, or as much as fits. */
export function firstCut(peaks, duration) {
  const top = peaks.reduce((a, b) => Math.max(a, b), 0);
  const first = peaks.findIndex((v) => v > top * 0.04);
  if (first < 0) return [0, Math.min(duration, MAX_SECONDS)];
  let last = peaks.length - 1;
  while (last > first && peaks[last] < top * 0.02) last -= 1;
  const from = Math.max(0, first / 100 - 0.03);
  return [from, Math.max(from + MIN_SECONDS, Math.min(duration, last / 100 + 0.1, from + (duration > MAX_SECONDS ? 5 : MAX_SECONDS)))];
}

/** 16-bit samples of the cut; one channel when both are the same. */
function samplesOf(sound, from, to) {
  const start = Math.round(from * RATE);
  const count = Math.min(sound.length, Math.round(to * RATE)) - start;
  const left = sound.getChannelData(0);
  const right = sound.numberOfChannels > 1 ? sound.getChannelData(1) : left;
  let channels = 1;
  for (let i = start; i < start + count; i += 1) if (Math.abs(left[i] - right[i]) > 0.001) { channels = 2; break; }
  const out = new Int16Array(count * channels);
  for (let i = 0; i < count; i += 1) for (let c = 0; c < channels; c += 1) out[i * channels + c] = Math.max(-1, Math.min(1, (c ? right : left)[start + i])) * 32767;
  return { out, channels };
}

export async function openCutter(file, { to, saved }) {
  const wait = toast(`正在读取 ${file.name}`, { stay: 0 });
  let sound;
  try { sound = await decode(file); } catch (error) { wait?.remove(); return void toast(error.message, { icon: "warning-circle:fill", tone: "bad", stay: 6000 }); }
  wait?.remove();
  const { duration } = sound;
  if (duration < MIN_SECONDS) return void toast("这个文件太短了", { tone: "bad" });
  const peaks = peaksOf(sound);
  const top = Math.max(0.02, peaks.reduce((a, b) => Math.max(a, b), 0));
  let [from, end] = firstCut(peaks, duration);
  const span = Math.min(duration, WINDOW);
  let view = Math.max(0, Math.min(duration - span, from - 2)); // where the picture starts
  let where = to === "server" ? "server" : "mine";
  let sign = SIGNS[Math.floor(Math.random() * 3)];
  let context = null;
  let source = null;
  let startedAt = 0;

  const canvas = h("canvas", { class: "cut-canvas", "aria-label": "声音的样子，拉两边选一段" });
  const times = h("p", { class: "cut-times" });
  const along = duration > span ? slider({ min: 0, max: Math.round((duration - span) * 10), value: Math.round(view * 10), label: "看哪一段", oninput: (v) => { view = v / 10; paint(); } }) : null;
  const name = h("input", { class: "text-input", maxLength: 20, value: file.name.replace(/\.[^.]*$/, "").slice(0, 12), "aria-label": "名字", placeholder: "名字" });
  const own = h("input", { class: "text-input sign-own", maxLength: 8, placeholder: "别的", "aria-label": "别的表情", oninput: () => { if (own.value.trim()) choose(own.value.trim()); } });
  const signs = h("div", { class: "sign-row", role: "radiogroup", "aria-label": "图标" }, SIGNS.map((s) => h("button", { type: "button", role: "radio", dataset: { sign: s }, onclick: () => { own.value = ""; choose(s); } }, s)), own);
  const choose = (next) => { sign = next; for (const b of signs.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.sign === sign)); };
  const hear = h("button", { class: "pill", onclick: () => (source ? stop() : start()) });

  function paint() {
    const width = canvas.clientWidth;
    if (!width) return;
    const scale = Math.min(2, devicePixelRatio);
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * scale)) { canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale); }
    const g = canvas.getContext("2d");
    const style = getComputedStyle(canvas);
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, width, height);
    const x = (s) => ((s - view) / span) * width;
    g.fillStyle = "rgba(165, 219, 255, .13)";
    g.fillRect(x(from), 0, x(end) - x(from), height);
    for (let px = 0; px < width; px += 3) {
      const a = view + (px / width) * span;
      const b = view + ((px + 3) / width) * span;
      let v = 0;
      for (let i = Math.floor(a * 100); i < Math.max(Math.floor(a * 100) + 1, b * 100); i += 1) v = Math.max(v, peaks[i] ?? 0);
      const tall = Math.max(2, (v / top) * (height - 26));
      g.fillStyle = a >= from && a < end ? style.color : "rgba(190, 210, 235, .32)";
      g.fillRect(px, (height - tall) / 2, 2, tall);
    }
    g.fillStyle = "#fff";
    for (const s of [from, end]) { g.fillRect(x(s) - 1, 0, 2, height); g.beginPath(); g.roundRect(x(s) - 5, height / 2 - 15, 10, 30, 5); g.fill(); }
    if (source) { const p = from + (context.currentTime - startedAt); if (p < end) { g.fillStyle = "rgba(255, 255, 255, .8)"; g.fillRect(x(p), 0, 1.5, height); requestAnimationFrame(paint); } }
    times.textContent = `${secondsText(from)} 到 ${secondsText(end)}，共 ${(end - from).toFixed(1)} 秒`;
  }

  function stop() {
    if (source) { source.onended = null; try { source.stop(); } catch { /* over */ } }
    source = null;
    hear.replaceChildren(ic("play:fill", 17), "听一下");
    paint();
  }

  function start() {
    context ??= new AudioContext();
    context.resume().catch(() => {});
    const sink = S.state.settings.browserOutputDeviceId;
    if (sink && context.setSinkId) context.setSinkId(sink).catch(() => {});
    source = context.createBufferSource();
    source.buffer = sound;
    source.connect(context.destination);
    source.onended = stop;
    source.start(0, from, end - from);
    startedAt = context.currentTime;
    hear.replaceChildren(ic("stop:fill", 17), "停");
    paint();
  }

  let held = null; // { what: "from" | "end" | "all", x, from, end }
  canvas.addEventListener("pointerdown", (e) => {
    const box = canvas.getBoundingClientRect();
    const px = e.clientX - box.left;
    const at = (s) => ((s - view) / span) * box.width;
    const [a, b] = [Math.abs(px - at(from)), Math.abs(px - at(end))];
    held = { what: Math.min(a, b) < GRAB ? (a < b || (a === b && px < at(from)) ? "from" : "end") : px > at(from) && px < at(end) ? "all" : "new", x: px, from, end, width: box.width };
    stop();
    if (held.what === "new") { // tapped elsewhere: the cut starts there
      const s = view + (px / box.width) * span;
      const length = end - from;
      from = Math.max(0, Math.min(duration - MIN_SECONDS, s));
      end = Math.min(duration, from + length);
      Object.assign(held, { what: "all", from, end });
    }
    canvas.setPointerCapture(e.pointerId);
    paint();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!held) return;
    const by = ((e.clientX - canvas.getBoundingClientRect().left - held.x) / held.width) * span;
    if (held.what === "from") from = Math.min(end - MIN_SECONDS, Math.max(0, end - MAX_SECONDS, held.from + by));
    else if (held.what === "end") end = Math.max(from + MIN_SECONDS, Math.min(duration, from + MAX_SECONDS, held.end + by));
    else { const length = held.end - held.from; from = Math.max(0, Math.min(duration - length, held.from + by)); end = from + length; }
    paint();
  });
  for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, () => { held = null; });

  openDialog({
    title: "添加音效", width: 560, cls: "cutter",
    body: [
      h("div", { class: "cut-box" }, canvas, along),
      h("div", { class: "cut-line" }, times, hear),
      h("div", { class: "cut-name" }, name), signs,
      group("放在", segmented([{ value: "mine", text: "只在我这里" }, { value: "server", text: "服务器，大家都能用" }], where, (v) => { where = v; }, "放在哪里")),
      hint(`最多 ${MAX_SECONDS} 秒。音量会自动调到和别的音效一样大。`),
    ],
    ok: { text: "保存", run: async () => {
      stop();
      const { out, channels } = samplesOf(sound, from, end);
      const res = await fetch(`/api/sound?${new URLSearchParams({ to: where, name: name.value, sign, channels })}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: out });
      const answer = await res.json().catch(() => ({}));
      if (!answer.ok) throw new Error(answer.error || "没有存上");
      toast(answer.already ? "本来就有了" : "加好了", { icon: "check:bold" });
      saved(where);
    } },
    onClose: () => { stop(); context?.close().catch(() => {}); },
  });
  choose(sign);
  stop();
  new ResizeObserver(() => paint()).observe(canvas);
}
