// Phones: a finger moves from page to page, and from a conversation back to its
// list. The page under the finger and the one beside it move together; pages lie
// directly on the snow, so one could not cover the other.
import { S, isPhone, render } from "./core.js";
import { overlayOpen } from "./overlay.js";
import { setPage, showChat } from "./shell.js";
import { closeStickers } from "./stickers.js";

const $ = (id) => document.getElementById(id);
const PAGES = { channels: "listChannels", private: "listPrivate", music: "musicView", me: "mePage" };
const START = 12; // px before it counts as a swipe
const FAR = 0.34; // of the width: let go here and it goes on by itself
const FAST = 0.35; // px a millisecond
const SETTLE_MS = 230;
/** What needs the sideways movement for itself. */
const OWN = "input, textarea, .slider, .segmented, .people-strip, .bottom, .stage, .send-btn";

let touch = null; // a finger that may become a swipe
let slide = null; // { from, to, side, run, x0 }: what is moving now
let swallow = 0; // the click after a swipe is not a tap

/** The pages that can be reached now, in the order of the tabs. */
const order = () => [...$("tabs").querySelectorAll(".tab")].filter((tab) => !tab.hidden && !tab.disabled).map((tab) => tab.dataset.page);
const nodeOf = (page) => (page === "channels" && $("app").dataset.online === "false" ? $("login") : $(PAGES[page]));

/** What comes in when the finger goes this way (1 is to the right), or null. */
function next(way) {
  const { page, chatOpen } = S.local;
  if (chatOpen) return way > 0 ? { page, from: [$("chatView")], to: [nodeOf(page), document.querySelector(".bottom")], run: () => { closeStickers(); showChat(false); } } : null;
  const pages = order();
  const target = pages[pages.indexOf(page) - way];
  return target ? { page: target, from: [nodeOf(page)], to: [nodeOf(target)], run: () => setPage(target) } : { from: [nodeOf(page)], to: [], run: null };
}

const move = (nodes, x) => { for (const node of nodes) node.style.translate = `${x}px 0`; };

function place(x) {
  const width = innerWidth;
  move(slide.from, x);
  move(slide.to, x - slide.way * width);
}

function begin(way) {
  const found = next(way);
  if (!found) return false;
  document.activeElement?.blur?.();
  slide = { ...found, way };
  for (const node of slide.to) node.classList.add("beside");
  S.local.sliding = found.page ?? S.local.page; // drawn from now on: see renderAll
  render();
  return true;
}

function clear() {
  for (const node of [...slide.from, ...slide.to]) { node.style.translate = ""; node.classList.remove("beside", "settling"); }
  slide = null;
  S.local.sliding = "";
}

/** Let go: on to the next page, or back to where it was. */
function finish(go) {
  const done = slide;
  for (const node of [...done.from, ...done.to]) node.classList.add("settling");
  place(go ? done.way * innerWidth : 0);
  setTimeout(() => {
    if (slide !== done) return;
    clear();
    if (go) done.run(); else render();
  }, SETTLE_MS);
}

function down(e) {
  if (e.pointerType !== "touch") return;
  if (!e.isPrimary) { touch = null; return; } // two fingers are no swipe
  if (slide || !isPhone() || !S.state || S.local.panelOpen || overlayOpen() || e.target.closest(OWN)) return;
  touch = { id: e.pointerId, x: e.clientX, y: e.clientY, way: 0, last: e.clientX, at: e.timeStamp, speed: 0 };
}

function moved(e) {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.x;
  if (!touch.way) {
    const dy = Math.abs(e.clientY - touch.y);
    if (dy > 10 && dy > Math.abs(dx)) { touch = null; return; }
    if (Math.abs(dx) < START || Math.abs(dx) < dy * 1.4) return;
    const way = Math.sign(dx);
    if (!begin(way)) { touch = null; return; } // to the left in a conversation: answers a message
    touch.way = way;
    $("app").setPointerCapture?.(touch.id);
  }
  const dt = e.timeStamp - touch.at;
  if (dt > 0) touch.speed = touch.speed * 0.4 + ((e.clientX - touch.last) / dt) * 0.6;
  touch.last = e.clientX;
  touch.at = e.timeStamp;
  const pulled = Math.max(0, (dx - touch.way * START) * touch.way);
  place(touch.way * (slide.run ? pulled : pulled * 0.25)); // nothing further that way: it only gives a little
}

function up(e) {
  if (!touch || e.pointerId !== touch.id) return;
  const { way, last, x, speed, at } = touch;
  touch = null;
  if (!way || !slide) return;
  swallow = Date.now() + 350;
  const resting = e.timeStamp - at > 90;
  const fast = resting ? 0 : speed * way;
  const go = e.type === "pointerup" && Boolean(slide.run) && fast > -FAST && (fast > FAST || (last - x) * way > innerWidth * FAR);
  finish(go);
}

export function wireSwipes() {
  const app = $("app");
  app.addEventListener("pointerdown", down);
  app.addEventListener("pointermove", moved);
  for (const type of ["pointerup", "pointercancel"]) app.addEventListener(type, up);
  app.addEventListener("click", (e) => { if (Date.now() < swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
}
