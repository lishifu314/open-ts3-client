// The small windows over games, always on top, and the mouse goes through them:
// who is talking (gui/overlay.html) and the lyrics (gui/lyrics.html). A game in
// exclusive full screen draws over every window, so they show only in
// borderless or windowed mode.
import { BrowserWindow, screen } from "electron";

export class OverlayWindow {
  /** `place(area)` gives the bounds for a spot on the screen: { spot: (area) => bounds }. */
  constructor({ url, page, title, places }) {
    this.url = `${url.replace(/\/+$/, "")}/${page}`;
    this.title = title;
    this.places = places;
    this.win = null;
    this.spot = "";
  }

  /** Show it at this spot; "" closes it. Called on every change of the state. */
  show(spot) {
    if (!spot || !this.places[spot]) return this.close();
    if (!this.win) this._open(spot);
    if (this.spot !== spot) this._place(spot);
  }

  sourceId() { return this.win?.getMediaSourceId() ?? ""; }

  close() {
    const { win } = this;
    this.win = null;
    this.spot = "";
    if (win && !win.isDestroyed()) win.destroy();
  }

  _open(spot) {
    const win = new BrowserWindow({
      ...this._bounds(spot), show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
      skipTaskbar: true, hasShadow: false, fullscreenable: false, alwaysOnTop: true, title: this.title,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    this.win = win;
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, "screen-saver");
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.once("ready-to-show", () => { if (!win.isDestroyed()) win.showInactive(); });
    win.on("closed", () => { if (this.win === win) { this.win = null; this.spot = ""; } });
    win.loadURL(this.url).catch(() => this.close());
  }

  _bounds(spot) {
    const { x, y, width, height } = this.places[spot](screen.getPrimaryDisplay().workArea);
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  }

  _place(spot) {
    this.spot = spot;
    this.win.setBounds(this._bounds(spot));
  }
}

const TALK = { width: 300, height: 580 };
const corner = (right, bottom) => ({ x, y, width, height }) => {
  const tall = Math.min(TALK.height, height);
  return { x: right ? x + width - TALK.width : x, y: bottom ? y + height - tall : y, width: TALK.width, height: tall };
};
/** For who is talking: the corners of the screen. */
export const CORNERS = { tl: corner(false, false), tr: corner(true, false), bl: corner(false, true), br: corner(true, true) };

const line = (bottom) => ({ x, y, width, height }) => {
  const wide = Math.min(1100, width * 0.8);
  return { x: x + (width - wide) / 2, y: bottom ? y + height - 150 : y + 10, width: wide, height: 140 };
};
/** For the lyrics: in the middle, above or below. */
export const LINES = { top: line(false), bottom: line(true) };
