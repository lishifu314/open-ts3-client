// The buttons of the song page. Their symbols are cut from ice: white at the top,
// blue at the foot, with frost growing up from there. The bar of "next" is the arm
// of a snowflake, the bars of "pause" are icicles. The big one is a clear ring in
// front of a large flake, as the microphone has it.
import { h } from "./core.js";

const draw = (markup) => { const box = document.createElement("template"); box.innerHTML = markup; return box.content.firstElementChild; };
const n = (x) => Math.round(x * 100) / 100;

/** A branch from x, y in the direction `angle` (0: up), with pairs of twigs: [how far along, how long]. */
function branch(x, y, length, angle, twigs = [[0.4, 0.34], [0.66, 0.24]]) {
  const step = (px, py, d, a) => [px + Math.sin((a * Math.PI) / 180) * d, py - Math.cos((a * Math.PI) / 180) * d];
  const line = (from, to) => `M${from.map(n).join(" ")}L${to.map(n).join(" ")}`;
  return line([x, y], step(x, y, length, angle)) + twigs.map(([along, long]) => {
    const from = step(x, y, length * along, angle);
    return line(from, step(...from, length * long, angle - 55)) + line(from, step(...from, length * long, angle + 55));
  }).join("");
}
const star = (x, y, radius, twigs = []) => [0, 60, 120, 180, 240, 300].map((side) => branch(x, y, radius, side, twigs)).join("");

/** A small flake: on the lyrics. */
export const littleFlake = () => draw(`<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><defs><radialGradient id="flake-glow"><stop offset=".1" stop-color="#86cfff" stop-opacity=".75"/><stop offset=".5" stop-color="#7cc8ff" stop-opacity=".3"/><stop offset="1" stop-color="#7cc8ff" stop-opacity="0"/></radialGradient></defs><circle cx="12" cy="12" r="19" fill="url(#flake-glow)" stroke="none"/><path d="${star(12, 12, 10.2, [[0.52, 0.36]])}"/></svg>`);

/* ---------------- the symbols ---------------- */

/** A triangle to the right with soft corners. */
function wedge(left, right, top, bottom, q = 1.6) {
  const y = (top + bottom) / 2;
  return `M${left + q} ${top}Q${left} ${top - 0.4} ${left} ${top + q}V${bottom - q}Q${left} ${bottom + 0.4} ${left + q} ${bottom}Q${left + q + 0.4} ${bottom - 0.1} ${left + q + 1} ${bottom - 0.5}L${right - 1.2} ${y + 1.5}Q${right} ${y + 0.7} ${right} ${y}Q${right} ${y - 0.7} ${right - 1.2} ${y - 1.5}L${left + q + 1} ${top + 0.5}Q${left + q + 0.4} ${top + 0.1} ${left + q} ${top}Z`;
}
/** Round at the top, a tip at the foot. */
const icicle = (x, wide, top, bottom) => `M${x} ${top + wide / 2}a${wide / 2} ${wide / 2} 0 0 1 ${wide} 0V${bottom - wide * 0.9}Q${x + wide} ${bottom - wide * 0.2} ${x + wide / 2} ${bottom}Q${x} ${bottom - wide * 0.2} ${x} ${bottom - wide * 0.9}Z`;
const SPEAKER = "M3 10.2Q3 8.8 4.4 8.8H6.8L10.6 5.4Q12.4 4 12.4 6.2V17.8Q12.4 20 10.6 18.6L6.8 15.2H4.4Q3 15.2 3 13.8Z";
const LOOP = "M4.4 11.4V10.6A4.2 4.2 0 0 1 8.6 6.4H17.8M15.2 3.6 18 6.4 15.2 9.2M19.6 12.6V13.4A4.2 4.2 0 0 1 15.4 17.6H6.2M8.8 14.8 6 17.6 8.8 20.4";

/** ice: filled. frost: on it. lines: beside it; fine: thinner ones. */
const SYMBOLS = {
  play: { ice: wedge(7.2, 20, 4.2, 19.8), frost: branch(7.2, 20.2, 9, 40) + branch(12.6, 18.4, 4.6, 14) + branch(6.8, 13.6, 4.4, 64) },
  pause: { ice: icicle(5.2, 5, 3.4, 20.8) + icicle(13.8, 5, 3.4, 20.8), frost: branch(6.4, 21, 8.4, 8) + branch(9.9, 17.4, 4, -30) + branch(15, 21, 8.4, 8) + branch(18.5, 17.4, 4, -30) },
  next: { ice: wedge(3.6, 15.2, 5, 19, 1.5), frost: branch(3.4, 19.4, 7.8, 42) + branch(8.6, 17.6, 3.8, 16), lines: branch(19, 19.2, 14.4, 0, [[0.2, 0.2], [0.62, 0.2]]) },
  seq: { lines: "M10.4 6H20M10.4 12H20M10.4 18H20", fine: star(5.2, 6, 2.2) + star(5.2, 12, 2.2) + star(5.2, 18, 2.2) },
  loop: { lines: LOOP, fine: star(12, 12, 2.7) },
  rloop: { lines: LOOP, fine: "M11.1 10.7 12.6 9.8V14.2" },
  random: { lines: "M3.4 7.2H5.6C9.6 7.2 11.6 16.8 15.8 16.8H20M17.4 14 20.2 16.8 17.4 19.6M3.4 16.8H5.6C7.2 16.8 8.4 15.2 9.4 13.4M13 9.4C13.8 8 14.7 7.2 15.8 7.2H20M17.4 4.4 20.2 7.2 17.4 10" },
  loud: { ice: SPEAKER, lines: "M15.6 9.4A4 4 0 0 1 15.6 14.6M18.2 6.8A7.6 7.6 0 0 1 18.2 17.2" },
  quiet: { ice: SPEAKER, lines: "M15.6 9.4A4 4 0 0 1 15.6 14.6" },
  mute: { ice: SPEAKER, lines: "M16 9.6 20.8 14.4M20.8 9.6 16 14.4" },
};
let count = 0;
export function symbol(name, size = 28) {
  count += 1;
  const { ice, frost, lines, fine } = SYMBOLS[name === "prev" ? "next" : name];
  const ink = `ink-${count}`;
  return draw(`<svg class="ice-symbol" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">
    <defs><linearGradient id="${ink}" gradientUnits="userSpaceOnUse" x1="7" y1="2" x2="13" y2="22"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#f1f9ff"/><stop offset="1" stop-color="#a6d6ff"/></linearGradient>${frost ? `<clipPath id="${ink}-c"><path d="${ice}"/></clipPath>` : ""}</defs>
    <g${name === "prev" ? ` transform="matrix(-1 0 0 1 24 0)"` : ""} fill="none" stroke-linecap="round" stroke-linejoin="round">${ice ? `<path d="${ice}" fill="url(#${ink})"/>` : ""}${frost ? `<path d="${frost}" clip-path="url(#${ink}-c)" stroke="#5aa6f2" stroke-opacity=".7" stroke-width=".48"/>` : ""}
    ${lines ? `<path d="${lines}" stroke="url(#${ink})" stroke-width="1.75"/>` : ""}${fine ? `<path d="${fine}" stroke="url(#${ink})" stroke-width="1.2"/>` : ""}</g></svg>`);
}

/* ---------------- the buttons ---------------- */

/** `turn(true)`: the flake behind it turns. Not by CSS: that stands still when the phone saves its battery. */
export function playButton(onclick) {
  const flake = h("i", { class: "ice-flake" });
  const ring = h("span", { class: "ice-ring" });
  const node = h("button", { class: "ice-button big", onclick }, flake, ring);
  let turning = null;
  node.show = (playing) => {
    ring.replaceChildren(symbol(playing ? "pause" : "play", 42));
    node.setAttribute("aria-label", playing ? "暂停，所有人一起停" : "接着放");
  };
  node.turn = (on) => {
    if (!turning) { if (!on) return; turning = flake.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 48_000, iterations: Infinity }); }
    if (on && turning.playState !== "running") turning.play(); else if (!on && turning.playState === "running") turning.pause();
  };
  return node;
}

export function iceButton(label, name, onclick, size = 27) {
  const node = h("button", { class: "ice-button", title: label, "aria-label": label, onclick }, symbol(name, size));
  node.show = (other) => node.replaceChildren(symbol(other, size));
  return node;
}
