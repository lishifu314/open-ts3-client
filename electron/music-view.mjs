// The song-request site as a second Chromium view on top of the window.
//
// A view and not an <iframe>: the site refuses framing (X-Frame-Options: DENY)
// and its login cookie is SameSite=Lax. It gets its own persistent session, so
// the login survives restarts, and no preload: it cannot reach the local GUI
// API, the microphone or Node.

import { WebContentsView, session, shell } from "electron";

const PARTITION = "persist:music";
const BACKGROUND = "#04070d";
const ERR_ABORTED = -3; // superseded navigation, not a failure

const isWeb = (url) => /^https?:\/\//i.test(url);

function originOf(url) {
  try { return new URL(url).origin; } catch { return ""; }
}

export class MusicView {
  constructor({ win, getUrl }) {
    this.win = win;
    this.getUrl = getUrl;
    this.view = null;
    this.loaded = ""; // address from the settings that the view was opened with
    this.failed = false;
  }

  show(rect) {
    const url = this.getUrl();
    if (!url || this.win.isDestroyed()) return;
    if (!this.view) this._create();
    const zoom = this.win.webContents.getZoomFactor(); // page px -> window px
    const bound = (v) => Math.max(0, Math.round(Number(v) * zoom) || 0);
    this.view.setBounds({ x: bound(rect?.x), y: bound(rect?.y), width: bound(rect?.width), height: bound(rect?.height) });
    this.view.setVisible(true);
    if (this.loaded !== url) this._load(url);
  }

  hide() {
    this.view?.setVisible(false);
    if (this.view?.webContents.isFocused()) this.win.webContents.focus();
  }

  reload() {
    const url = this.getUrl();
    if (url && this.view) this._load(url);
  }

  destroy() {
    const view = this.view;
    this.view = null;
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }

  _load(url) {
    this.loaded = url;
    this.failed = false;
    this._status("loading");
    this.view.webContents.loadURL(url).catch(() => { /* did-fail-load reports it */ });
  }

  _fail(detail) {
    this.failed = true;
    this._status("error", detail);
  }

  _status(phase, detail = "") {
    if (!this.win.isDestroyed()) this.win.webContents.send("music:status", { phase, detail });
  }

  _create() {
    const ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);

    this.view = new WebContentsView({
      webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    });
    this.view.setBackgroundColor(BACKGROUND);
    this.view.setBorderRadius?.(18); // as .music-slot in the page
    this.win.contentView.addChildView(this.view);

    const wc = this.view.webContents;
    // Links to other sites open in the system browser.
    wc.setWindowOpenHandler(({ url }) => {
      if (isWeb(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      if (originOf(url) === originOf(this.loaded)) return;
      event.preventDefault();
      if (isWeb(url)) shell.openExternal(url);
    });
    wc.on("did-navigate", (_event, _url, status) => {
      if (status >= 500) this._fail(`网站返回 ${status}`);
    });
    wc.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) this._fail(description || `错误 ${code}`);
    });
    wc.on("did-finish-load", () => { if (!this.failed) this._status("ready"); });
    wc.on("render-process-gone", (_event, details) => {
      if (details.reason !== "clean-exit") this._fail("页面意外退出");
    });
  }
}
