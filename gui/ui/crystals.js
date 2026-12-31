// The little flake that hops on the lyrics, and the buttons of the song page. Only
// what everybody stops and starts is made of ice; the others are plain signs.
import { h, ic } from "./core.js";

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

/* ---------------- the buttons ---------------- */

const SIGNS = {
  play: "play:fill", pause: "pause:fill", prev: "skip-back:fill", next: "skip-forward:fill", seq: "queue", loop: "repeat", rloop: "repeat-once", random: "shuffle",
  loud: "speaker-high", quiet: "speaker-high", mute: "speaker-slash",
};

export function playButton(onclick) {
  const node = h("button", { class: "ice-button big", onclick });
  node.show = (playing) => {
    node.replaceChildren(ic(playing ? "pause:fill" : "play:fill", 33));
    node.setAttribute("aria-label", playing ? "暂停，所有人一起停" : "接着放");
  };
  return node;
}

export function iceButton(label, name, onclick, size = 25) {
  const node = h("button", { class: `ice-button${["prev", "next"].includes(name) ? "" : " side"}`, title: label, "aria-label": label, onclick }, ic(SIGNS[name], size));
  node.show = (other) => node.replaceChildren(ic(SIGNS[other], size));
  return node;
}
