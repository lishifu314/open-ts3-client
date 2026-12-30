// The small window over games: gui/overlay.html, always on top, and the mouse
// goes through it. A game in exclusive full screen draws over every window, so
// it shows only in borderless or windowed mode.
import { BrowserWindow, screen } from "electron";

const WIDTH = 300;
const HEIGHT = 580;

export class OverlayWindow {
  constructor({ url }) {
    this.url = url;
    this.win = null;
    this.corner = "";
  }

  /** Follow the settings; called on every change of the state. */
  update({ overlay, overlayCorner }, online) {
    if (overlay === "off" || !online) return this.close();
    if (!this.win) this._open();
    if (this.corner !== overlayCorner) this._place(overlayCorner);
  }

  sourceId() { return this.win?.getMediaSourceId() ?? ""; }

  close() {
    const { win } = this;
    this.win = null;
    this.corner = "";
    if (win && !win.isDestroyed()) win.destroy();
  }

  _open() {
    const win = new BrowserWindow({
      width: WIDTH, height: HEIGHT, show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
      skipTaskbar: true, hasShadow: false, fullscreenable: false, alwaysOnTop: true, title: "TS3 语音悬浮窗",
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    this.win = win;
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, "screen-saver");
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.once("ready-to-show", () => { if (!win.isDestroyed()) win.showInactive(); });
    win.on("closed", () => { if (this.win === win) { this.win = null; this.corner = ""; } });
    win.loadURL(`${this.url.replace(/\/+$/, "")}/overlay.html`).catch(() => this.close());
  }

  _place(corner) {
    this.corner = corner;
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    const tall = Math.min(HEIGHT, height);
    this.win.setBounds({ x: corner.endsWith("r") ? x + width - WIDTH : x, y: corner.startsWith("b") ? y + height - tall : y, width: WIDTH, height: tall });
  }
}
