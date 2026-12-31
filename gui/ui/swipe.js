// Phones: a finger moves from page to page, and from a conversation back to its
// list. Both are scrollers of the browser that stop at each page (#pager and
// #stack in index.html), so it is as smooth as any list: the finger holds the
// page itself, and nothing here has to keep up. This file only tells where they
// came to rest, brings them to where the program wants them, and moves the mark
// behind the tabs along.
import { S, isPhone, render } from "./core.js";
import { setPage, showChat } from "./shell.js";
import { closeStickers } from "./stickers.js";

const $ = (id) => document.getElementById(id);
const REST_MS = 120; // without a movement for so long: it lies still
const AIM_MS = 1200; // a movement of ours takes less than that

/**
 * One of the two scrollers. `rest(i)` when it lies still, `move(place)` while it
 * does not. Sent to a page further away, it takes the pages between out of the
 * row until it is there (`passed`): one step instead of a run past all of them.
 */
class Sideways {
  #aim = null; // where we send it, null while a finger decides
  #until = 0;
  #touched = false;
  #timer = 0;
  #at = 0; // where it lay the last time
  #forced = false;
  #row = null; // numbers of the pages that are left while others are taken out

  constructor(node, { rest, move = () => {}, passed = null }) {
    Object.assign(this, { node, rest, move, passed, sliding: false });
    for (const [type, on] of [["touchstart", true], ["touchend", false], ["touchcancel", false]]) {
      node.addEventListener(type, (e) => {
        this.#touched = on || e.touches.length > 0;
        if (on) this.#aim = null;
        else if (this.sliding) this.#wait();
      }, { passive: true });
    }
    node.addEventListener("scroll", () => {
      if (!this.sliding && !this.#touched && this.#aim === null && Math.abs(this.place - this.#at) < 0.003) return; // only the row has changed
      this.sliding = true;
      note();
      this.move(this.place, this.#aim === null);
      this.#wait();
    }, { passive: true });
    node.addEventListener("scrollend", () => this.#rested());
  }

  /** 1.5: halfway between the second and the third page. */
  get place() {
    const at = this.node.clientWidth ? this.node.scrollLeft / this.node.clientWidth : 0;
    if (!this.#row) return at;
    const [from, to] = [this.#row[Math.floor(at)] ?? 0, this.#row[Math.ceil(at)] ?? this.#row.at(-1)];
    return from + (to - from) * (at % 1);
  }

  go(i, smooth) {
    if (!this.node.clientWidth) return;
    this.#whole();
    if (Math.abs(this.place - i) < 0.003) return;
    const slowly = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.#aim = i;
    this.#until = Date.now() + AIM_MS;
    this.#forced = false;
    if (slowly) {
      if (this.passed && Math.abs(i - this.place) > 1.5) this.#pass(Math.round(this.place), i);
      this.sliding = true; // from now on, not only from the first movement
      note();
      this.#wait();
    }
    this.#to(i, slowly);
  }

  #to(i, slowly = false) {
    this.node.scrollTo({ left: (this.#row ? this.#row.indexOf(i) : i) * this.node.clientWidth, behavior: slowly ? "smooth" : "instant" });
  }

  #pass(from, to) {
    const pages = [...this.node.children].filter((page) => !page.hidden);
    const between = (i) => i > Math.min(from, to) && i < Math.max(from, to);
    for (const [i, page] of pages.entries()) page.toggleAttribute("data-passed", between(i));
    this.#row = pages.map((_, i) => i).filter((i) => !between(i));
    this.#to(from);
    this.passed(this.#row);
  }

  /** All pages back in the row, without a movement that could be seen. */
  #whole() {
    if (!this.#row) return;
    const i = Math.round(this.place);
    for (const page of this.node.children) page.removeAttribute("data-passed");
    this.#row = null;
    this.#to(i);
    this.passed(null);
  }

  #wait() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#rested(), REST_MS);
  }

  #rested() {
    if (!this.sliding) return;
    const i = Math.round(this.place);
    const onTheWay = this.#aim !== null && i !== this.#aim && Date.now() < this.#until;
    if (this.#touched || onTheWay || Math.abs(this.place - i) > 0.02) return void this.#wait();
    if (this.#aim !== null && i !== this.#aim && !this.#forced) { // the browser did not want to move
      this.#forced = true;
      this.#to(this.#aim);
      return void this.#wait();
    }
    clearTimeout(this.#timer);
    this.#aim = null;
    this.sliding = false;
    this.#at = i;
    this.#whole();
    note();
    this.rest(i);
  }
}

let pager = null;
let stack = null;
/** While something moves, news from the server wait: see take() in app.js. */
const note = () => { S.local.sliding = Boolean(pager?.sliding || stack?.sliding); };

/** The pages that can be reached now, in the order of the tabs. */
const tabs = () => [...$("tabs").querySelectorAll(".tab")].filter((tab) => !tab.hidden && !tab.disabled);

/* ---------------- the mark behind the tabs ---------------- */

let places = []; // where the mark is at each page, in px
let row = null; // the pages it passes: all, or those that are left
let ride = null; // the browser moves it with the pages, without waiting for us

function layMark(list) {
  const mark = $("tabPill");
  places = list.map((tab) => tab.offsetLeft);
  mark.style.setProperty("--tab", `${list[0]?.offsetWidth ?? 0}px`);
  rideAlong();
}

function rideAlong() {
  const stops = row ? row.map((i) => places[i]) : places;
  ride?.cancel();
  ride = window.ScrollTimeline && stops.length > 1
    ? $("tabPill").animate(stops.map((x) => ({ translate: `${x}px 0` })), { timeline: new ScrollTimeline({ source: pager.node, axis: "x" }), fill: "both" }) : null;
  moveMark();
}

function moveMark() {
  const i = Math.max(0, Math.min(places.length - 1, pager.place));
  const [from, to] = [places[Math.floor(i)] ?? 0, places[Math.ceil(i)] ?? 0];
  $("tabPill").style.translate = `${from + (to - from) * (i % 1)}px 0`;
}

/* ---------------- what the program wants ---------------- */

let laid = "";
let page = "";
let open = false;

/** After every drawing: the page and the conversation that should be seen. */
export function renderPages() {
  if (!isPhone()) { laid = ""; return; }
  const list = tabs();
  const names = list.map((tab) => tab.dataset.page);
  const key = `${names} ${pager.node.clientWidth} ${$("tabs").offsetWidth}`;
  const fresh = key !== laid; // turned, connected, or just started: no movement, it is simply there
  laid = key;
  if (fresh || page !== S.local.page) pager.go(Math.max(0, names.indexOf(S.local.page)), !fresh && !(open && S.local.chatOpen));
  if (fresh || open !== S.local.chatOpen) stack.go(S.local.chatOpen ? 1 : 0, !fresh);
  page = S.local.page;
  open = S.local.chatOpen;
  if (fresh) layMark(list);
}

export function wireSwipes({ moved }) {
  pager = new Sideways($("pager"), {
    move(place, byHand) {
      if (!ride) moveMark();
      if (byHand) for (const [i, tab] of tabs().entries()) tab.toggleAttribute("aria-current", i === Math.round(place));
      moved();
    },
    rest(i) {
      const name = tabs()[i]?.dataset.page;
      if (!isPhone() || !name || name === S.local.page) return void render();
      page = name; // it is there already
      setPage(name);
    },
    passed(left) {
      row = left;
      rideAlong();
    },
  });
  stack = new Sideways($("stack"), {
    move(_place, byHand) {
      if (byHand && document.activeElement?.closest?.("#chatView")) document.activeElement.blur(); // the keyboard goes
    },
    rest(i) {
      if (!isPhone()) return;
      open = i === 1;
      if (!open) { closeStickers(); S.local.chatThere = false; }
      if (S.local.chatOpen !== open) showChat(open);
      else render();
    },
  });
}
