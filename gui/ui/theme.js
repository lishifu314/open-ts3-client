// Colours, snow and size of the interface, from the settings.
import { hslHex, isHex, onWhite, toHsl, toRgb, underText } from "./color.js";
import { isPhone } from "./core.js";

const root = document.documentElement;
const put = (vars) => { for (const [name, value] of Object.entries(vars)) { if (value === null) root.style.removeProperty(name); else root.style.setProperty(name, value); } };

/** The wallpaper pattern: one colour with a little life in it, or the built-in mix. */
function snow(color) {
  if (!isHex(color)) return put({ "--snow-paint": null });
  const [hue, s, l] = toHsl(color);
  const near = (turn, light) => hslHex(hue + turn, s, Math.min(96, l + light));
  return put({ "--snow-paint": `radial-gradient(70% 45% at 8% 6%, ${near(0, 12)} 0%, transparent 75%), radial-gradient(75% 60% at 100% 38%, ${near(s > 5 ? 12 : 0, -6)} 0%, transparent 78%), radial-gradient(95% 60% at 30% 104%, ${near(s > 5 ? -12 : 0, -4)} 0%, transparent 80%), linear-gradient(${color}, ${color})` });
}

/** The base colour under the title bar buttons, which are drawn by the system. */
export const DEFAULT_BASE = "#04070d";

/** Always dark, however bright the chosen colour: all text here is light. */
function back(color) {
  if (!isHex(color)) { put({ "--back": null, "--base": null, "--tone": null, "--sa": null }); return DEFAULT_BASE; }
  const [hue, s, l] = toHsl(color);
  const glow = hslHex(hue, Math.min(s, 78), Math.min(30, Math.max(9, l)));
  const base = hslHex(hue, Math.min(s, 60), 3.4);
  put({
    "--back": `radial-gradient(120% 60% at 50% 108%, ${glow} 0%, ${hslHex(hue, Math.min(s, 62), 7)} 46%, ${base} 100%)`,
    "--base": base, "--tone": String(Math.round(hue)), "--sa": (Math.min(s, 70) / 58).toFixed(2),
  });
  return base;
}

const ACCENT = ["--acc-a", "--acc-b", "--acc-hi", "--acc-lo", "--acc-rgb", "--acc-ice", "--acc-link", "--acc-strip", "--acc-turn"];

/** Buttons, own messages, switches and whoever is talking. */
function accent(color) {
  if (!isHex(color)) return put(Object.fromEntries(ACCENT.map((name) => [name, null])));
  const main = underText(color, 3.4); // white text stays readable on it
  const [hue, s, l] = toHsl(main);
  const deep = hslHex(hue, s, l - 9);
  return put({
    "--acc-a": main, "--acc-b": deep, "--acc-hi": hslHex(hue - 8, Math.min(100, s + 8), Math.min(74, l + 13)), "--acc-lo": hslHex(hue + 8, s, Math.max(14, l - 17)),
    "--acc-rgb": toRgb(main).join(", "), "--acc-ice": hslHex(hue, Math.min(100, s + 10), 84), "--acc-link": hslHex(hue, Math.min(100, s + 10), 79),
    "--acc-strip": `linear-gradient(100deg, ${underText(hslHex(hue - 18, s, l), 4)}, ${underText(deep, 4)} 55%, ${underText(hslHex(hue + 18, s, l - 8), 4)})`,
    "--acc-turn": `${Math.round(hue - 204)}deg`,
  });
}

/* ---------------- size ---------------- */

/** Phones: the page is laid out narrower or wider and then fitted to the screen. Fingers cannot zoom it. */
let phonePercent = 100;

function phoneScale(percent) {
  phonePercent = percent;
  const width = window.OTS3Shell?.viewWidth?.() || window.outerWidth || screen.width;
  // No "user-scalable=no" with a size of our own: Android's web view takes it as "scale 1, whatever else is said".
  const locked = (s) => `initial-scale=${s}, minimum-scale=${s}, maximum-scale=${s}`;
  const plain = `width=device-width, ${locked(1)}, user-scalable=no, viewport-fit=cover`;
  const scale = percent / 100;
  const meta = document.querySelector("meta[name=viewport]");
  const content = scale === 1 || !width ? plain : `width=${Math.round(width / scale)}, ${locked(scale)}, viewport-fit=cover`;
  if (meta.content === content) return;
  meta.content = content;
  // A web view that ignores the scale would cut the page off or leave a stripe: then keep the plain size.
  if (content !== plain) setTimeout(() => { if (meta.content === content && window.visualViewport && Math.abs(root.clientWidth / visualViewport.width - 1) > 0.01) meta.content = plain; }, 900);
}

window.addEventListener("resize", () => { if (phonePercent !== 100) phoneScale(phonePercent); }); // turned to its side

/* ---------------- falling snow ---------------- */

const FRAME_MS = 1000 / 30;
const SPRITE = 96; // px, drawn once for each shape and then only turned and scaled
let canvas = null;
let timer = 0;
let flakes = [];

/** Six-armed crystals, [branches as [place on the arm, length], what the tip has]. */
const CRYSTALS = [
  { twigs: [[0.42, 0.3], [0.68, 0.22]], tip: "none", heart: 0.16 },
  { twigs: [[0.55, 0.34]], tip: "diamond", heart: 0.2 },
  { twigs: [[0.3, 0.2], [0.52, 0.27], [0.74, 0.18]], tip: "none", heart: 0 },
  { twigs: [[0.6, 0.26]], tip: "dot", heart: 0.26 },
  { twigs: [[0.36, 0.24], [0.62, 0.32]], tip: "dot", heart: 0 },
];

function crystal({ twigs, tip, heart }, tone) {
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = SPRITE;
  const g = sprite.getContext("2d");
  const r = SPRITE / 2 - 7;
  g.translate(SPRITE / 2, SPRITE / 2);
  g.strokeStyle = g.fillStyle = `rgb(${tone})`;
  g.shadowColor = `rgba(${tone}, .8)`;
  g.shadowBlur = 5;
  g.lineWidth = 4.6;
  g.lineCap = g.lineJoin = "round";
  for (let i = 0; i < 6; i += 1) {
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -r * (tip === "diamond" ? 0.76 : 1));
    for (const [at, length] of twigs) for (const side of [-1, 1]) { g.moveTo(0, -r * at); g.lineTo(side * r * length * 0.87, -r * (at + length * 0.5)); }
    if (tip === "diamond") { g.moveTo(0, -r * 0.76); g.lineTo(r * 0.1, -r * 0.88); g.lineTo(0, -r); g.lineTo(-r * 0.1, -r * 0.88); g.closePath(); }
    if (heart) { g.moveTo(0, -r * heart); g.lineTo(r * heart * 0.866, -r * heart * 0.5); }
    g.stroke();
    if (tip === "dot") { g.beginPath(); g.arc(0, -r, 3.6, 0, 6.2832); g.fill(); }
    g.rotate(Math.PI / 3);
  }
  return sprite;
}

function fall(on, color) {
  const want = on && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!want) {
    cancelAnimationFrame(timer);
    canvas?.remove();
    canvas = null;
    return;
  }
  const tone = toRgb(isHex(color) ? color : "#dcefff").join(", ");
  if (canvas?.dataset.tone === tone) return;
  const sprites = CRYSTALS.map((shape) => crystal(shape, tone));
  if (canvas) { canvas.dataset.tone = tone; canvas.sprites = sprites; return; }
  canvas = document.createElement("canvas");
  canvas.className = "falling";
  canvas.dataset.tone = tone;
  canvas.sprites = sprites;
  document.querySelector(".wall").append(canvas);
  const g = canvas.getContext("2d");
  // Near ones are larger, brighter and faster; each swings and turns at its own pace.
  const flake = (y) => {
    const near = Math.random() ** 1.6;
    return {
      x: Math.random(), y, r: 5 + near * 11, speed: 0.022 + near * 0.05, alpha: 0.3 + near * 0.55, shape: Math.floor(Math.random() * CRYSTALS.length),
      sway: Math.random() * 6.28, pace: 0.4 + Math.random() * 0.6, wide: 0.008 + Math.random() * 0.018, turn: Math.random() * 6.28, spin: (Math.random() - 0.5) * 0.9,
    };
  };
  flakes = Array.from({ length: isPhone() ? 24 : 54 }, () => flake(Math.random() * 1.1 - 0.05));
  let last = 0;
  const step = (now) => {
    if (!canvas) return;
    timer = requestAnimationFrame(step); // stops by itself while the window is hidden
    if (now - last < FRAME_MS) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const scale = Math.min(2, devicePixelRatio);
    const w = Math.round(innerWidth * scale);
    const height = Math.round(innerHeight * scale);
    if (canvas.width !== w || canvas.height !== height) { canvas.width = w; canvas.height = height; }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, height);
    for (const f of flakes) {
      f.y += f.speed * dt;
      f.sway += dt * f.pace;
      f.turn += dt * f.spin;
      if (f.y > 1.04) Object.assign(f, flake(-0.04));
      const size = f.r * scale;
      const [cos, sin] = [Math.cos(f.turn), Math.sin(f.turn)];
      g.setTransform(cos, sin, -sin, cos, (f.x + Math.sin(f.sway) * f.wide) * w, f.y * height);
      g.globalAlpha = f.alpha;
      g.drawImage(canvas.sprites[f.shape], -size, -size, size * 2, size * 2);
    }
    g.globalAlpha = 1;
  };
  timer = requestAnimationFrame(step);
}

/* ---------------- all of it ---------------- */

let applied = "";

/** `s` are the settings; the appearance dialog passes changed copies while a slider moves. */
export function applyTheme(s) {
  const key = JSON.stringify([s.snow, s.snowColor, s.backColor, s.accentColor, s.snowfall, s.uiScale]);
  if (key === applied) return;
  applied = key;
  put({ "--snow": String((s.snow ?? 46) / 100) });
  snow(s.snowColor);
  const base = back(s.backColor);
  accent(s.accentColor);
  fall(s.snowfall, s.snowColor);
  if (window.desktop?.setLook) window.desktop.setLook({ base, scale: (s.uiScale ?? 100) / 100 });
  else phoneScale(s.uiScale ?? 100);
}

export const SNOW_COLORS = [
  { value: "", text: "冰蓝渐变", paint: "linear-gradient(135deg, #a5dbff, #12b0ea 55%, #5f86ee)" },
  { value: "#ffffff", text: "雪白" }, { value: "#b79bff", text: "淡紫" }, { value: "#ff9ec7", text: "樱粉" },
  { value: "#ffd37a", text: "暖金" }, { value: "#5fe3d0", text: "青绿" }, { value: "#ff7b7b", text: "红" },
];
export const BACK_COLORS = [
  { value: "", text: "深海蓝", paint: "linear-gradient(180deg, #04070d, #0d2148)" },
  { value: "#17191e", text: "墨黑" }, { value: "#2a1650", text: "夜紫" }, { value: "#47132a", text: "酒红" },
  { value: "#0d3b2e", text: "松绿" }, { value: "#3d2515", text: "暖棕" }, { value: "#2a3442", text: "钢灰" },
];
export const ACCENT_COLORS = [
  { value: "", text: "蓝", paint: "linear-gradient(180deg, #4088ea, #2a66c9)" },
  { value: "#7c5cff", text: "紫" }, { value: "#d9508f", text: "粉" }, { value: "#d9485a", text: "红" },
  { value: "#c96a1f", text: "橙" }, { value: "#24895a", text: "绿" }, { value: "#1a86a0", text: "青" },
];
export const readable = (hex) => !isHex(hex) || onWhite(hex) >= 3.4;
