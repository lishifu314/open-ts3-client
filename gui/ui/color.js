// Colour arithmetic and the colour picker. No state of the app in here.
import { h, ic } from "./core.js";

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const isHex = (v) => /^#[0-9a-f]{6}$/i.test(v);

export function toRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** Hue 0-360, saturation and lightness 0-100. */
export function toHsl(hex) {
  const [r, g, b] = toRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const hue = !d ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(hue * 60 + 360) % 360, s * 100, l * 100];
}

export function hslHex(hue, s, l) {
  const sat = clamp(s, 0, 100) / 100;
  const light = clamp(l, 0, 100) / 100;
  const a = sat * Math.min(light, 1 - light);
  const part = (n) => {
    const k = (n + (((hue % 360) + 360) % 360) / 30) % 12;
    return Math.round(255 * (light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${part(0)}${part(8)}${part(4)}`;
}

/** As in a paint program: x is the saturation, y the brightness. */
function toHsv(hex) {
  const [r, g, b] = toRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  return [toHsl(hex)[0], max ? (max - Math.min(r, g, b)) / max : 0, max];
}

function hsvHex(hue, s, v) {
  const l = v * (1 - s / 2);
  return hslHex(hue, l && l < 1 ? ((v - l) / Math.min(l, 1 - l)) * 100 : 0, l * 100);
}

function luminance(hex) {
  const [r, g, b] = toRgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast of white text on this colour. */
export const onWhite = (hex) => 1.05 / (luminance(hex) + 0.05);

/** The same colour, as dark as white text on it needs. */
export function underText(hex, contrast = 3.6) {
  let [hue, s, l] = toHsl(hex);
  while (onWhite(hslHex(hue, s, l)) < contrast && l > 5) l -= 1;
  return hslHex(hue, s, l);
}

/**
 * A row of ready colours and a palette for any other one.
 * presets: [{ value: "#rrggbb" or "", paint, text }]; "" is the built-in look.
 * `oninput` runs while dragging, `onchange` once a colour is settled.
 */
export function colorPicker({ value, presets, label, oninput, onchange }) {
  let [hue, s, v] = toHsv(isHex(value) ? value : "#5aa5ff");
  let current = value;
  const knob = h("i", {});
  const square = h("div", { class: "pick-square", tabindex: "0", role: "slider", "aria-label": `${label}的浓淡和明暗`, "aria-valuetext": "" }, knob);
  const hueInput = h("input", { type: "range", min: 0, max: 359, step: 1, class: "pick-hue", "aria-label": `${label}的色相` });
  const hex = h("input", { type: "text", class: "text-input pick-hex", maxLength: 7, spellcheck: "false", autocapitalize: "off", "aria-label": `${label}的色号` });
  const sample = h("span", { class: "pick-sample" });
  const dropper = window.EyeDropper ? h("button", { class: "round flat", title: "从屏幕上吸取颜色", "aria-label": "从屏幕上吸取颜色", onclick: async () => {
    try { settle((await new window.EyeDropper().open()).sRGBHex); } catch { /* cancelled */ }
  } }, ic("eyedropper", 20)) : null;
  const palette = h("div", { class: "palette", hidden: true }, square, h("div", { class: "pick-row" }, sample, hueInput), h("div", { class: "pick-row" }, hex, dropper));
  const other = h("button", { class: "swatch other", role: "radio", title: "自定义", "aria-label": `${label}自定义`, onclick: () => { palette.hidden = !palette.hidden; if (!palette.hidden) draw(); } }, ic("palette:fill", 20));
  const swatches = presets.map((p) => h("button", { class: "swatch", role: "radio", title: p.text, "aria-label": `${label}${p.text}`, vars: { "--c": p.paint ?? p.value }, onclick: () => { palette.hidden = true; settle(p.value); } }));

  function draw() {
    const color = hsvHex(hue, s, v);
    square.style.setProperty("--hue", hslHex(hue, 100, 50));
    knob.style.left = `${s * 100}%`;
    knob.style.top = `${(1 - v) * 100}%`;
    knob.style.background = color;
    sample.style.background = color;
    square.setAttribute("aria-valuetext", color);
    hueInput.value = Math.round(hue);
    if (document.activeElement !== hex) hex.value = color;
    presets.forEach((p, i) => swatches[i].setAttribute("aria-checked", String(p.value === current)));
    const own = Boolean(current) && !presets.some((p) => p.value === current);
    other.setAttribute("aria-checked", String(own));
    other.style.setProperty("--c", own ? current : "");
  }
  function preview() { current = hsvHex(hue, s, v); draw(); oninput(current); }
  function settle(next) {
    current = next;
    if (isHex(next)) { const [h2, s2, v2] = toHsv(next); if (s2 > 0 && v2 > 0) hue = h2; s = s2; v = v2; }
    draw();
    oninput(next);
    onchange(next);
  }

  const drag = (e) => {
    const r = square.getBoundingClientRect();
    s = clamp((e.clientX - r.left) / r.width, 0, 1);
    v = 1 - clamp((e.clientY - r.top) / r.height, 0, 1);
    preview();
  };
  let dragging = false;
  square.addEventListener("pointerdown", (e) => { dragging = true; square.setPointerCapture(e.pointerId); drag(e); });
  square.addEventListener("pointermove", (e) => { if (dragging) drag(e); });
  for (const type of ["pointerup", "pointercancel"]) square.addEventListener(type, () => { if (dragging) { dragging = false; onchange(current); } });
  square.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[e.key];
    if (!step) return;
    e.preventDefault();
    s = clamp(s + step[0], 0, 1);
    v = clamp(v + step[1], 0, 1);
    preview();
    onchange(current);
  });
  hueInput.addEventListener("input", () => { hue = Number(hueInput.value); preview(); });
  hueInput.addEventListener("change", () => onchange(current));
  hex.addEventListener("input", () => { const text = hex.value.trim().replace(/^#?/, "#"); if (isHex(text)) settle(text.toLowerCase()); });
  hex.addEventListener("blur", draw);
  draw();
  const node = h("div", { class: "colors" }, h("div", { class: "swatches", role: "radiogroup", "aria-label": label }, swatches, other), palette);
  node.set = (next) => { current = next; if (isHex(next)) [hue, s, v] = toHsv(next); draw(); };
  return node;
}
