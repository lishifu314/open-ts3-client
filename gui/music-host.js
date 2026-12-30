// Puts the song-request site on screen as a separate native view.
//
// Not an <iframe>: the site sends X-Frame-Options: DENY and keeps its login in
// a SameSite=Lax cookie, so inside a frame it would be blank or forget the
// login. The shell (Electron main process / Android MusicPanel) owns a second
// web view and only gets a rectangle from this page. That view runs the site
// with its own storage and has no access to this page or the local API.

function electronHost(bridge, onStatus) {
  bridge.onStatus(onStatus);
  return {
    show: (_url, rect) => bridge.show(rect), // the main process reads the URL from the settings
    hide: () => bridge.hide(),
    reload: () => bridge.reload(),
  };
}

function androidHost(bridge, onStatus) {
  window.__ots3Music = (phase, detail) => onStatus({ phase, detail });
  const px = (v) => v * window.devicePixelRatio * (window.visualViewport?.scale ?? 1); // CSS px -> view px, with 界面大小
  return {
    show: (url, r) => bridge.musicShow(url, px(r.x), px(r.y), px(r.width), px(r.height)),
    hide: () => bridge.musicHide(),
    reload: () => bridge.musicReload(),
  };
}

export class MusicHost {
  /** onStatus({phase: "idle"|"loading"|"ready"|"error", detail}) */
  constructor({ slot, onStatus }) {
    this.slot = slot;
    this.status = { phase: "idle", detail: "" };
    this.onStatus = onStatus;
    this.wanted = false;
    this.url = "";
    this.last = "";
    const update = (status) => {
      this.status = { phase: status?.phase ?? "idle", detail: status?.detail ?? "" };
      this._apply();
      this.onStatus(this.status);
    };
    if (window.desktop?.music) this.host = electronHost(window.desktop.music, update);
    else if (window.OTS3Shell?.musicShow) this.host = androidHost(window.OTS3Shell, update);
    else this.host = null; // plain browser: the page offers a link instead
    new ResizeObserver(() => this._apply()).observe(slot);
    window.addEventListener("resize", () => this._apply());
  }

  get available() {
    return Boolean(this.host);
  }

  /** Show or hide the site; safe to call on every render. */
  set({ visible, url }) {
    this.wanted = Boolean(visible && url);
    this.url = url || "";
    this._apply();
  }

  reload() {
    this.status = { phase: "loading", detail: "" };
    this.onStatus(this.status);
    this.host?.reload();
    this._apply();
  }

  _apply() {
    if (!this.host) return;
    const r = this.slot.getBoundingClientRect();
    // On an error the native view would cover the message and the retry button.
    const show = this.wanted && this.status.phase !== "error" && r.width > 0 && r.height > 0;
    const rect = { x: r.x, y: r.y, width: r.width, height: r.height };
    const key = show ? JSON.stringify([this.url, rect]) : "hidden";
    if (key === this.last) return;
    this.last = key;
    if (show) this.host.show(this.url, rect);
    else this.host.hide();
  }
}
