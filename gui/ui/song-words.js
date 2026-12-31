// The lyrics: they follow the song, word by word where somebody has written down
// when each one is sung, and a little snowflake hops along on the words.
import { h, ic } from "./core.js";
import { littleFlake } from "./crystals.js";
import { hop, landings, lineAt, minutes, steadyClock } from "./song-time.js";

const HANDS_OFF_MS = 4000; // after scrolling by hand they stay where they are for so long
const EARLY_S = 0.28; // the line grows before it is sung, so that the flake lands on it at its full size
const FRAME_MS = 12;
const EDGE = 0.17; // of the height: there the lines fade out. Where only three show it is more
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
  let clock = steadyClock();
  let middles = null; // of each line, from the top of all of them

  /** All of it, with one's own finger; or three lines that only show. */
  const roomy = () => getComputedStyle(pane).overflowY !== "hidden";
  for (const type of ["touchmove", "wheel"]) pane.addEventListener(type, () => { if (roomy()) touchedAt = Date.now(); }, { passive: true });
  pane.addEventListener("click", (e) => { if (!roomy()) { e.stopPropagation(); open(); } }, true);
  new ResizeObserver(() => { for (const spot of spots) spot.x = undefined; middles = null; active = -2; if (pane.clientHeight) { step(); fade(); } }).observe(pane);
  pane.addEventListener("scroll", fade, { passive: true });

  /** Towards the edges the lines grow faint. By hand, and not with a mask over all of it: with something moving below, that has to be drawn anew for every frame, and older phones flicker. */
  function fade() {
    const all = pane.clientHeight;
    if (!all || !nodes.length) return;
    middles ??= nodes.map(({ node }) => node.offsetTop + node.offsetHeight / 2);
    const edge = all * (all < 170 ? 0.3 : EDGE);
    const top = pane.scrollTop;
    nodes.forEach(({ node }, i) => {
      const x = Math.max(0, Math.min(1, Math.min(middles[i] - top, top + all - middles[i]) / edge));
      const value = x >= 1 ? "" : (x * x * (3 - 2 * x)).toFixed(2);
      if (node.style.opacity !== value) node.style.opacity = value;
    });
  }

  function show(next, phase) {
    lines = next;
    nodes = []; times = []; spots = [];
    middles = null;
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
      return { node, words };
    });
    const starts = lines.map((line) => (line.words?.length ? line.words.map((w) => w[0]) : line.text ? [line.time] : []));
    for (const [line, word] of landings(starts)) { times.push(starts[line][word]); spots.push({ line, word: lines[line].words?.length ? word : -1 }); }
    pane.replaceChildren(flake, ...nodes.map((x) => x.node));
    step();
    fade();
  }

  function measure(spot) {
    if (spot.x !== undefined) return spot;
    const { node, words } = nodes[spot.line];
    const on = words[spot.word] ?? node.firstChild;
    return Object.assign(spot, { x: node.offsetLeft + on.offsetLeft + on.offsetWidth / 2, y: node.offsetTop + on.offsetTop + 3 });
  }

  function moveFlake(place) {
    flake.hidden = !kept.flake || !spots.length;
    if (flake.hidden) return;
    const { from, to, p, high, length, turn, flat, bob } = hop(times, place);
    const a = measure(spots[from]);
    const b = measure(spots[to]);
    const words = spots[from].word >= 0;
    const up = high * (7 + 24 * length + Math.min(26, Math.abs(b.y - a.y) * 0.25)) + (words ? 0 : bob * 7); // no words to hop on: a hop on the spot
    const x = a.x + (b.x - a.x) * p;
    const y = a.y + (b.y - a.y) * p - up;
    flake.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${(1 + flat).toFixed(3)}, ${(1 - flat).toFixed(3)}) rotate(${(words ? turn : p * 60).toFixed(2)}deg)`;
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
    const place = clock(now(), performance.now(), playing) + kept.shift;
    const at = lineAt(lines, place + EARLY_S);
    if (at !== active) {
      const first = active === -2;
      const before = nodes[active];
      if (before?.words.length) { // all of it white, and from there it grows dim: not at once
        for (const word of before.words) { word.classList.add("sung"); word.style.removeProperty("--p"); }
        void getComputedStyle(before.words.at(-1)).color;
        for (const word of before.words) word.classList.remove("sung");
      }
      before?.node.classList.remove("now");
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
