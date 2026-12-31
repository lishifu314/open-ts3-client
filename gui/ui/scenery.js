// What the page stands in front of: the colours of the cover that plays, and the
// snow crystal that grows while a song runs. Both are drawn once in a while on
// small canvases. No masks and no filters over something that moves: older
// phones flicker with those.
import { S, h } from "./core.js";
import { isHex } from "./color.js";

const image = (src) => new Promise((done, failed) => { const img = new Image(); img.onload = () => done(img); img.onerror = failed; img.src = src; });

/* ---------------- colours of the cover ---------------- */

const WASH = 48; // px each way: it is only colour
let wash = null;
let washed = "";

/** The cover, so blurred that only its light is left, fading out downwards. "" takes it away. */
export async function paintWash(cover) {
  if (cover === washed) return;
  washed = cover;
  if (!wash) {
    wash = h("canvas", { class: "wash", width: WASH, height: WASH });
    document.querySelector(".wall").prepend(wash);
  }
  if (!cover) return void wash.classList.remove("on");
  let img;
  try { img = await image(`/api/song-cover?key=${cover}`); } catch { if (washed === cover) wash.classList.remove("on"); return; }
  if (washed !== cover) return;
  const tiny = document.createElement("canvas");
  tiny.width = tiny.height = 5;
  const t = tiny.getContext("2d");
  t.imageSmoothingQuality = "high";
  // In steps: a single jump from a large picture to five pixels would pick a few of them by chance.
  const half = document.createElement("canvas");
  half.width = half.height = 40;
  half.getContext("2d").drawImage(img, 0, 0, 40, 40);
  t.drawImage(half, 0, 0, 5, 5);
  // White words stand on it: a bright cover is taken down until they can be read.
  const px = t.getImageData(0, 0, 5, 5).data;
  let light = 0;
  for (let i = 0; i < px.length; i += 4) light += (0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]) / 255 / 25;
  t.fillStyle = `rgba(8, 14, 30, ${Math.max(0.08, 1 - 0.4 / Math.max(light, 0.4)).toFixed(2)})`;
  t.fillRect(0, 0, 5, 5);
  const g = wash.getContext("2d");
  g.globalCompositeOperation = "copy";
  g.imageSmoothingQuality = "high";
  g.drawImage(tiny, 0.5, 0.5, 4, 4, 0, 0, WASH, WASH);
  g.globalCompositeOperation = "destination-in";
  const fade = g.createLinearGradient(0, 0, 0, WASH);
  for (const [at, a] of [[0, 1], [0.35, 0.82], [0.7, 0.3], [1, 0]]) fade.addColorStop(at, `rgba(0, 0, 0, ${a})`);
  g.fillStyle = fade;
  g.fillRect(0, 0, WASH, WASH);
  wash.classList.add("on");
}

/* ---------------- a crystal that grows ---------------- */

const loaded = new Map();
const picture = (name) => { if (!loaded.has(name)) loaded.set(name, image(`media/crystal-${name}.webp`)); return loaded.get(name); };

/**
 * `name`: seat | fern. `from`: how much of its radius the thing in the middle hides.
 * show(p) draws it grown so far as p, from 0 to 1; what is still to come is faint.
 */
export function crystal(name, from = 0.3) {
  const node = h("canvas", { class: `crystal crystal-${name}`, "aria-hidden": "true" });
  const layer = document.createElement("canvas");
  let img = null;
  let grown = 0;
  let drawn = "";
  picture(name).then((x) => { img = x; draw(); }).catch(() => {});
  const color = () => (isHex(S.state?.settings.snowColor) ? S.state.settings.snowColor : "");
  function draw() {
    const size = Math.round(node.clientWidth * Math.min(2, devicePixelRatio || 1));
    if (!img || !size) return;
    const tone = color();
    const key = `${size} ${tone} ${Math.round(grown * 240)}`;
    if (key === drawn) return;
    drawn = key;
    if (node.width !== size) { node.width = node.height = size; layer.width = layer.height = size; }
    const l = layer.getContext("2d");
    l.globalCompositeOperation = "copy";
    l.drawImage(img, 0, 0, size, size);
    l.globalCompositeOperation = "source-in";
    const ink = l.createLinearGradient(0, 0, size, size);
    ink.addColorStop(0, tone || "#ffffff");
    ink.addColorStop(0.55, tone || "#e4efff");
    ink.addColorStop(1, tone || "#b9d5fb");
    l.fillStyle = ink;
    l.fillRect(0, 0, size, size);
    const g = node.getContext("2d");
    g.clearRect(0, 0, size, size);
    g.globalAlpha = 0.3;
    g.drawImage(layer, 0, 0);
    g.globalAlpha = 1;
    if (grown <= 0) return;
    const r = (size / 2) * (from + (1 - from) * grown);
    const soft = size * 0.03;
    l.globalCompositeOperation = "destination-in";
    const reach = l.createRadialGradient(size / 2, size / 2, Math.max(0, r - soft), size / 2, size / 2, r + soft);
    reach.addColorStop(0, "#000");
    reach.addColorStop(1, grown >= 1 ? "#000" : "rgba(0, 0, 0, 0)");
    l.fillStyle = reach;
    l.fillRect(0, 0, size, size);
    g.drawImage(layer, 0, 0);
  }
  new ResizeObserver(draw).observe(node);
  return { node, show(p) { grown = Math.max(0, Math.min(1, p || 0)); draw(); } };
}
