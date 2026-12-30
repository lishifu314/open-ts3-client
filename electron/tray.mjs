// The icon next to the clock, while "关掉窗口后继续运行" is on.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Menu, Tray } from "electron";

const ICON = path.join(path.dirname(fileURLToPath(import.meta.url)), "tray.png"); // and tray@1.5x, tray@2x

export class TrayIcon {
  constructor({ show, toggleMute, quit }) {
    this.actions = { show, toggleMute, quit };
    this.tray = null;
    this.shown = "";
  }

  update({ on, title, voice, muted }) {
    if (!on) return this.close();
    if (!this.tray) {
      this.tray = new Tray(ICON);
      this.tray.on("click", this.actions.show);
    }
    const key = JSON.stringify([title, voice, muted]);
    if (key === this.shown) return;
    this.shown = key;
    this.tray.setToolTip(title);
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: "打开", click: this.actions.show },
      { label: "闭麦", type: "checkbox", checked: muted, enabled: voice, click: this.actions.toggleMute },
      { type: "separator" },
      { label: "退出", click: this.actions.quit },
    ]));
  }

  close() {
    this.tray?.destroy();
    this.tray = null;
    this.shown = "";
  }
}
