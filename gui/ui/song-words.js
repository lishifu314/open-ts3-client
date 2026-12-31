// The lyrics: they follow the song, word by word where somebody has written down
// when each one is sung, and a little snowflake hops along on the words.
import { h, ic } from "./core.js";
import { littleFlake } from "./crystals.js";
import { hop, lineAt, minutes } from "./song-time.js";

const HANDS_OFF_MS = 4000; // after scrolling by hand they stay where they are for so long
const EARLY_S = 0.28; // the line grows before it is sung, so that the flake lands on it at its full size
const FRAME_MS = 12;
const NOTES = { loading: "正在找歌词…", failed: "歌词没取到" };

const kept = { flake: true, shift: 0 };
try { Object.assign(kept, JSON.parse(localStorage.getItem("lyrics") ?? "{}")); } catch { /* as it is */ }
export const lyricsChoice = () => ({ ...kept });
export function chooseLyrics(patch) {
  Object.assign(kept, patch);
  try { localStorage.setItem("lyrics", JSON.stringify(kept)); } catch { /* only for now */ }
}

/** `jump(seconds)`: everybody goes there. `open()`: a tap while there is only a little of it. `now()`: seconds into the song. */
export function lyricsPane({ jump, open, now }) {
  const pane = h("div", { class: "song-words" });
  const flake = h("span", { class: "word-flake", "aria-hidden": "true" }, littleFlake());
  let lines = [];
  let nodes = []; // for each line: { node, words: [span, …] }
  let times = []; // when the flake comes down …
  let spots = []; // … and where: { line, word, x, y }, x and y measured when needed
  let active = -2;
  let lit = null; // { line, word } that is being filled
  let touchedAt = 0;
  let playing = false;
  let frame = 0;
  let drawn = 0;

  /** All of it, with one's own finger; or three lines that only show. */
  const roomy = () => getComputedStyle(pane).overflowY !== "hidden";
  for (const type of ["touchmove", "wheel"]) pane.addEventListener(type, () => { if (roomy()) touchedAt = Date.now(); }, { passive: true });
  pane.addEventListener("click", (e) => { if (!roomy()) { e.stopPropagation(); open(); } }, true);
  new ResizeObserver(() => { for (const spot of spots) spot.x = undefined; active = -2; if (pane.clientHeight) step(); }).observe(pane);

  function show(next, phase) {
    lines = next;
    nodes = []; times = []; spots = [];
    active = -2;
    lit = null;
    touchedAt = 0;
    if (!lines.length) return void pane.replaceChildren(h("p", { class: "song-none" }, NOTES[phase] ?? (phase ? "这首没有歌词" : "")));
    nodes = lines.map((line, i) => {
      const words = (line.words ?? []).map(([, , text]) => h("i", {}, text));
      const node = h("div", { class: "word" }, h("span", {}, words.length ? words : line.text || "…"), line.translation ? h("small", {}, line.translation) : null);
      // Everybody jumps along: so not by a stray touch, but by a button that comes with it.
      node.addEventListener("click", () => {
        const had = node.querySelector(".word-go");
        for (const old of pane.querySelectorAll(".word-go")) old.remove();
        if (!had) node.append(h("button", { class: "pill word-go", onclick: (e) => { e.stopPropagation(); e.currentTarget.remove(); touchedAt = 0; jump(line.time); } }, ic("play:fill", 14), `从 ${minutes(line.time)} 放`));
      });
      if (words.length) line.words.forEach(([time], word) => { times.push(time); spots.push({ line: i, word }); });
      else if (line.text) { times.push(line.time); spots.push({ line: i, word: -1 }); }
      return { node, words };
    });
    pane.replaceChildren(flake, ...nodes.map((x) => x.node));
    step();
  }

  function measure(spot) {
    if (spot.x !== undefined) return spot;
    const { node, words } = nodes[spot.line];
    const on = words[spot.word] ?? node.firstChild;
    const first = spot.word < 0;
    // Before the line when there are no words to hop on, else on the middle of the word.
    if (first) { const range = document.createRange(); range.selectNodeContents(on); const own = node.getBoundingClientRect(); const r = range.getClientRects()[0] ?? own; const k = own.width / node.offsetWidth || 1; Object.assign(spot, { x: node.offsetLeft + (r.left - own.left) / k - 13, y: node.offsetTop + (r.top - own.top) / k + r.height / k / 2 + 9 }); return spot; }
    return Object.assign(spot, { x: node.offsetLeft + on.offsetLeft + on.offsetWidth / 2, y: node.offsetTop + on.offsetTop + 3 });
  }

  function moveFlake(place) {
    flake.hidden = !kept.flake || !spots.length;
    if (flake.hidden) return;
    const { from, to, p, rest, length = 0 } = hop(times, place);
    const a = measure(spots[from]);
    const b = measure(spots[to]);
    const loose = spots[from].word < 0;
    const beat = loose && playing ? Math.abs(Math.sin((place * Math.PI) / 0.7)) : 0; // no words to hop on: a hop on the spot
    const high = p ? (8 + 22 * length + Math.min(26, Math.abs(b.y - a.y) * 0.25)) * 4 * p * (1 - p) : beat * 7;
    const x = a.x + (b.x - a.x) * p;
    const y = a.y + (b.y - a.y) * p - high;
    const flat = !p && !loose && rest < 0.12 ? 1 - 0.22 * Math.sin((rest / 0.12) * Math.PI) : 1;
    const sway = !p && !loose && playing ? Math.sin(rest * 5) * 14 * Math.min(1, rest) : 0;
    const angle = (from + p) * 60 + sway; // it looks the same after each sixth of a turn
    flake.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(2 - flat).toFixed(3)}, ${flat.toFixed(3)}) rotate(${angle.toFixed(1)}deg)`;
  }

  function fill(place) {
    const words = lines[active]?.words;
    if (!words?.length) { lit = null; return; }
    let at = -1;
    while (at + 1 < words.length && words[at + 1][0] <= place) at += 1;
    if (lit?.line !== active || lit.word !== at) {
      nodes[active].words.forEach((node, i) => { if (i !== at) { node.style.removeProperty("--p"); node.classList.toggle("sung", i < at); } else node.classList.remove("sung"); });
      lit = { line: active, word: at };
    }
    if (at >= 0) nodes[active].words[at].style.setProperty("--p", `${Math.round(Math.min(1, (place - words[at][0]) / Math.max(0.05, words[at][1])) * 116)}%`);
  }

  /** Once: everything to where the song is. */
  function step() {
    if (!lines.length || !pane.clientHeight) return;
    const place = now() + kept.shift;
    const at = lineAt(lines, place + EARLY_S);
    if (at !== active) {
      const first = active === -2;
      const before = nodes[active];
      before?.node.classList.remove("now");
      for (const word of before?.words ?? []) { word.classList.remove("sung"); word.style.removeProperty("--p"); }
      if (first) for (const { node } of nodes) node.classList.remove("now");
      nodes[at]?.node.classList.add("now");
      active = at;
      const target = nodes[Math.max(0, at)]?.node;
      if (target && Date.now() - touchedAt > HANDS_OFF_MS) pane.scrollTo({ top: target.offsetTop - pane.clientHeight / 2 + target.offsetHeight / 2, behavior: first ? "instant" : "smooth" });
    }
    fill(place);
    moveFlake(place);
  }

  function run(when) {
    frame = 0;
    if (!playing) return;
    if (when - drawn >= FRAME_MS) { drawn = when; step(); }
    frame = requestAnimationFrame(run);
  }

  return {
    node: pane, show, step,
    /** Whether the song runs and the page is in sight. */
    run(on) {
      if (playing !== on) { playing = on; if (on) { if (!frame) frame = requestAnimationFrame(run); } else { cancelAnimationFrame(frame); frame = 0; } }
      if (!on) step();
    },
    follow() { touchedAt = 0; active = -2; step(); },
  };
}
