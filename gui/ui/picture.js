// A picture from the chat over the whole window. Two fingers or the wheel make it
// larger where they are, a double tap goes there and back, a finger moves it. As
// long as it is not larger, a pull up or down puts it away. A tap hides the bar.
import { h, ic, isPhone } from "./core.js";
import { onPhone, openElsewhere, saveFile } from "./file-view.js";
import { openDialog } from "./overlay.js";

const DOUBLE_MS = 280;
const NEAR = 28; // px between two taps that belong together
const AWAY = 110; // px of pulling that put it away
const GLIDE_MS = 110; // how much further it goes at the speed it had

const clamp = (v, low, high) => Math.min(high, Math.max(low, v));

export function openPicture({ src, href, name, size, date }) {
  const img = h("img", { src, alt: name, draggable: "false" });
  const pane = h("div", { class: "picture-pane" }, img);
  const dialog = openDialog({
    title: name, cls: "picture-view", width: 1400,
    action: h("button", { class: "round", title: "保存", "aria-label": "保存图片", onclick: () => saveFile({ name, href, size, date }) }, ic("download-simple", 21)),
    body: pane,
  });
  movable(pane, img, { close: () => dialog.close(), bare: () => dialog.node.classList.toggle("bare") });
}

/** A video from the chat, with the player of the browser. */
export function openVideo({ src, href, name, size, date }) {
  const note = h("p", { class: "video-note" }, "正在打开…");
  const video = h("video", { src, controls: true, autoplay: true, playsinline: true });
  const words = (text) => { note.textContent = text; note.hidden = !text; };
  video.addEventListener("loadeddata", () => words(""));
  // Full screen lies on its side, on a phone: nothing for a picture that stands.
  video.addEventListener("loadedmetadata", () => { if (video.videoHeight > video.videoWidth) video.setAttribute("controlslist", "nofullscreen"); });
  video.addEventListener("waiting", () => words("正在下载…"));
  for (const type of ["playing", "canplay", "seeked"]) video.addEventListener(type, () => words(""));
  video.addEventListener("error", () => {
    const strange = video.error?.code === 4;
    words(!strange ? "没放成，返回再点一次试试" : onPhone() ? "这段视频这里放不了" : "这段视频放不了，点右上角存下来看");
    if (strange && onPhone()) note.append(h("button", { class: "pill primary", onclick: () => openElsewhere({ name, href, size, date }) }, "用别的软件打开"));
  });
  openDialog({
    title: name, cls: "picture-view video-view", width: 1400,
    action: h("button", { class: "round", title: "保存", "aria-label": "保存视频", onclick: () => saveFile({ name, href, size, date }) }, ic("download-simple", 21)),
    body: h("div", { class: "video-pane" }, video, note),
    onClose: () => { video.pause(); video.removeAttribute("src"); video.load(); }, // and the download ends
  });
}

function movable(pane, img, { close, bare }) {
  let [k, x, y] = [1, 0, 0]; // how large, and how far its middle is from the middle of the pane
  const fingers = new Map(); // pointer -> [x, y], from the middle of the pane
  let start = null; // where this movement began
  let tapped = null; // the last tap: { at, x, y, timer }
  let trail = []; // the last positions, for the speed
  let [wide, high] = [1, 1]; // its size while k is 1: as large as it fits, but a tiny one is not blown up

  const fit = () => {
    const [w, h] = [img.naturalWidth || 1, img.naturalHeight || 1];
    const by = Math.min(pane.clientWidth / w, pane.clientHeight / h, 2);
    [wide, high] = [w * by, h * by];
    Object.assign(img.style, { width: `${wide}px`, height: `${high}px` });
  };

  /** Twice its own pixels, and three times what fits. */
  const most = () => Math.max(3, (img.naturalWidth / (wide * devicePixelRatio)) * 2);
  const draw = (gently = false) => {
    img.classList.toggle("gently", gently);
    img.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    const pulled = k <= 1 ? Math.min(1, Math.abs(y) / 420) : 0;
    pane.closest(".dlg").style.setProperty("--dim", String(1 - pulled * 0.75));
  };
  const room = () => [Math.max(0, (wide * k - pane.clientWidth) / 2), Math.max(0, (high * k - pane.clientHeight) / 2)];
  /** Back to where it may lie: no gap at an edge while it is larger than the window. */
  const settle = () => {
    k = clamp(k, 1, most());
    const [rx, ry] = room();
    [x, y] = [clamp(x, -rx, rx), clamp(y, -ry, ry)];
    draw(true);
  };
  /** This size, with the point under (px, py) staying there. */
  const zoom = (next, px, py) => {
    [x, y] = [px - ((px - x) * next) / k, py - ((py - y) * next) / k];
    k = next;
  };

  const middle = () => {
    const all = [...fingers.values()];
    const [cx, cy] = [all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length];
    return { cx, cy, wide: all.length > 1 ? Math.hypot(all[0][0] - all[1][0], all[0][1] - all[1][1]) : 0 };
  };
  const begin = () => { start = fingers.size ? { ...middle(), k, x, y, count: fingers.size } : null; trail = []; };
  const place = (e) => {
    const r = pane.getBoundingClientRect();
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
  };

  pane.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault();
    try { pane.setPointerCapture(e.pointerId); } catch { /* it is gone already */ }
    if (!fingers.size) pane.dataset.moved = "";
    fingers.set(e.pointerId, place(e));
    if (fingers.size > 1) pane.dataset.moved = "1";
    begin();
  });
  pane.addEventListener("pointermove", (e) => {
    if (!fingers.has(e.pointerId) || !start) return;
    fingers.set(e.pointerId, place(e));
    const now = middle();
    if (!pane.dataset.moved && Math.hypot(now.cx - start.cx, now.cy - start.cy) < 8) return;
    pane.dataset.moved = "1";
    if (start.count > 1) {
      const next = clamp(start.k * (now.wide / Math.max(1, start.wide)), 0.6, most() * 1.3);
      k = next;
      [x, y] = [now.cx - ((start.cx - start.x) * next) / start.k, now.cy - ((start.cy - start.y) * next) / start.k];
    } else if (k > 1.01) {
      [x, y] = [start.x + now.cx - start.cx, start.y + now.cy - start.cy];
      const [rx, ry] = room(); // beyond an edge it follows only half
      [x, y] = [x, y].map((v, i) => { const end = [rx, ry][i]; const over = Math.abs(v) - end; return over > 0 ? Math.sign(v) * (end + over / 2) : v; });
    } else y = now.cy - start.cy;
    trail.push([performance.now(), now.cx, now.cy]);
    if (trail.length > 6) trail.shift();
    draw();
  });

  const up = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size) return void begin(); // the other finger goes on
    const { moved } = pane.dataset;
    const single = start?.count === 1;
    const [t0, x0, y0] = trail[0] ?? [];
    const dt = trail.length > 1 ? performance.now() - t0 : 0;
    const speed = dt ? [(trail.at(-1)[1] - x0) / dt, (trail.at(-1)[2] - y0) / dt] : [0, 0]; // px a millisecond
    start = null;
    if (e.type === "pointercancel") return void settle();
    if (!moved) return void tap(...place(e));
    if (single && k <= 1.01 && (Math.abs(y) > AWAY || (Math.abs(speed[1]) > 0.8 && Math.abs(y) > 24))) {
      y += Math.sign(y) * pane.clientHeight;
      draw(true);
      return void setTimeout(close, 170);
    }
    if (single && k > 1.01) [x, y] = [x + speed[0] * GLIDE_MS, y + speed[1] * GLIDE_MS];
    settle();
  };
  pane.addEventListener("pointerup", up);
  pane.addEventListener("pointercancel", up);

  function tap(px, py) {
    const now = performance.now();
    if (tapped && now - tapped.at < DOUBLE_MS && Math.hypot(px - tapped.x, py - tapped.y) < NEAR) {
      clearTimeout(tapped.timer);
      tapped = null;
      if (k > 1.05) k = 1;
      else {
        // Filling the window is a good first step; a wide picture needs more than a tall one.
        const fill = Math.max(pane.clientWidth / wide, pane.clientHeight / high);
        zoom(clamp(Math.max(2, fill), 1, most()), px, py);
      }
      return void settle();
    }
    const outside = Math.abs(px - x) > (wide * k) / 2 || Math.abs(py - y) > (high * k) / 2;
    tapped = { at: now, x: px, y: py, timer: setTimeout(() => { if (outside && !isPhone()) close(); else bare(); }, DOUBLE_MS) };
  }

  pane.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoom(clamp(k * Math.exp(-e.deltaY / 320), 1, most()), ...place(e));
    const [rx, ry] = room();
    [x, y] = [clamp(x, -rx, rx), clamp(y, -ry, ry)];
    draw();
  }, { passive: false });
  img.addEventListener("load", () => { fit(); settle(); });
  new ResizeObserver(() => { fit(); settle(); }).observe(pane); // turned
}
