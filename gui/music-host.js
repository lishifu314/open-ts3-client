// Puts the song-request site on screen as a separate native view.
//
// Not an <iframe>: the site sends X-Frame-Options: DENY and keeps its login in
// a SameSite=Lax cookie, so inside a frame it would be blank or forget the
// login. The shell (Electron main process / Android MusicPanel) owns a second
// web view and only gets a rectangle from this page. That view runs the site
// with its own storage and has no access to this page or the local API.
//
// Such a view cannot keep up with a page that a finger moves, and waking the
// site takes a moment. So on the phone the page holds a picture of it: that is
// what moves, and the site itself takes its place once the page lies still.

const SETTLE_MS = 140; // who only passes by does not wake it
const WARM_MS = 3000; // after the start, once nothing moves
const CALM_MS = 1500;

function electronHost(bridge, onStatus) {
  bridge.onStatus(onStatus);
  return {
    show: (_url, rect) => bridge.show(rect), // the main process reads the URL from the settings
    hide: () => bridge.hide(),
    reload: () => bridge.reload(),
  };
}

/** CSS px -> view px, with 界面大小 */
const px = (v) => v * window.devicePixelRatio * (window.visualViewport?.scale ?? 1);

function androidHost(bridge, onStatus, onPicture) {
  window.__ots3Music = (phase, detail) => onStatus({ phase, detail });
  window.__ots3MusicPicture = onPicture;
  const four = (r) => [px(r.x), px(r.y), px(r.width), px(r.height)];
  return {
    show: (url, r) => bridge.musicShow(url, ...four(r)),
    hide: () => bridge.musicHide(),
    reload: () => bridge.musicReload(),
    // Only with MusicPanel.java of 0.8.2 and later.
    prepare: bridge.musicPrepare && ((url) => bridge.musicPrepare(url)),
    warm: bridge.musicWarm && ((url, r) => bridge.musicWarm(url, ...four(r))),
    picture: bridge.musicPicture && (() => bridge.musicPicture()),
  };
}

export class MusicHost {
  #place = "away";
  #url = "";
  #last = "hidden";
  #settle = 0;
  #warm = 0;
  #touched = 0; // when a finger last came down
  #picture = null; // { node, width }: the site as it looked last
  #number = 0;
  #failedAway = false;

  /** onStatus({phase: "idle"|"loading"|"ready"|"error", detail}); moving(): whether the pages move now. */
  constructor({ slot, onStatus, moving = () => false }) {
    Object.assign(this, { slot, onStatus, moving, status: { phase: "idle", detail: "" } });
    const update = (status) => {
      this.status = { phase: status?.phase ?? "idle", detail: status?.detail ?? "" };
      if (this.status.phase === "error") this.#failedAway = this.#place !== "here";
      this.#apply();
      this.onStatus(this.status);
    };
    if (window.desktop?.music) this.host = electronHost(window.desktop.music, update);
    else if (window.OTS3Shell?.musicShow) this.host = androidHost(window.OTS3Shell, update, (n, width) => this.#take(n, width));
    else this.host = null; // plain browser: the page offers a link instead
    new ResizeObserver(() => this.#apply()).observe(slot);
    window.addEventListener("resize", () => this.#apply());
    document.addEventListener("touchstart", () => {
      this.#touched = Date.now();
      if (this.#last !== "hidden") this.host?.picture?.(); // it may be about to leave
    }, { passive: true, capture: true });
  }

  get available() {
    return Boolean(this.host);
  }

  /** place: "here", "moving" (here, but a finger moves the page), "away" or under something. Safe to call on every render. */
  set({ place, url }) {
    if (url && url !== this.#url) {
      this.host?.prepare?.(url);
      clearTimeout(this.#warm);
      if (this.host?.warm) this.#warm = setTimeout(() => this.#warmUp(), WARM_MS);
    }
    this.#place = url ? place : "away";
    this.#url = url || "";
    if (this.#place === "here" && this.#failedAway) return void this.reload(); // nobody saw that it failed
    this.#apply();
  }

  reload() {
    this.#failedAway = false;
    this.status = { phase: "loading", detail: "" };
    this.onStatus(this.status);
    this.host?.reload();
    this.#apply();
  }

  /** Opens the site while nobody looks, so that it is there at once later. */
  #warmUp() {
    if (this.#last !== "hidden" || !this.#url) return;
    if (document.hidden || this.moving() || Date.now() - this.#touched < CALM_MS) {
      this.#warm = setTimeout(() => this.#warmUp(), CALM_MS);
      return;
    }
    const r = this.slot.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) this.host.warm(this.#url, r);
  }

  /** A new picture from the shell. The old one stays until this one can be drawn. */
  async #take(number, width) {
    this.#number = number;
    const node = new Image();
    node.className = "music-picture";
    node.alt = "";
    node.decoding = "sync";
    node.src = `/music-picture.jpg?n=${number}`;
    try { await node.decode(); } catch { return; }
    if (number !== this.#number) return;
    this.#picture?.node.remove();
    this.#picture = { node, width };
    this.slot.prepend(node);
    this.#apply();
  }

  #apply() {
    if (!this.host) return;
    const r = this.slot.getBoundingClientRect();
    const failed = this.status.phase === "error";
    const fits = Boolean(this.#picture) && !failed && Math.abs(this.#picture.width - px(r.width)) <= 2; // not after the phone was turned
    if (this.#picture) this.#picture.node.hidden = !fits;
    this.slot.dataset.phase = this.status.phase;
    const shown = this.#last !== "hidden";
    // On an error the native view would cover the message and the retry button.
    // Without a picture the site itself has to follow the finger.
    const show = !failed && r.width > 0 && r.height > 0 && (this.#place === "here" || (this.#place === "moving" && shown && !fits));
    if (show && !shown && fits) {
      this.#settle ||= setTimeout(() => { this.#settle = 0; this.#give(r); }, SETTLE_MS);
      return;
    }
    clearTimeout(this.#settle);
    this.#settle = 0;
    this.#give(show ? r : null);
  }

  #give(r) {
    if (r) r = this.slot.getBoundingClientRect();
    const rect = r && { x: r.x, y: r.y, width: r.width, height: r.height };
    const key = rect ? JSON.stringify([this.#url, rect]) : "hidden";
    if (key === this.#last) return;
    this.#last = key;
    if (rect) this.host.show(this.#url, rect);
    else this.host.hide();
  }
}
