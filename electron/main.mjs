// Electron main process for open-ts3-client.
//
// It owns one GuiController (all connection/voice/audio resources) and a
// loopback HTTP + SSE server (src/gui/gui-server.mjs), then loads that local
// URL in a BrowserWindow. The renderer is the static frontend in ../gui and
// talks to the controller only over the local HTTP API — no Node access in
// the page, nodeIntegration stays off and contextIsolation on.
//
// Two instances on one machine (for the two-client acceptance test) are
// supported: pass a different OTS3_CONFIG_FILE (and, in the UI, a different
// identity file + nickname) so each instance keeps its own saved servers and
// identity. The HTTP port auto-falls-back when busy, so a fixed port is fine.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeTheme, Notification, session, shell } from "electron";

import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { readPackage } from "../src/gui/updates.mjs";
import { GlobalMute } from "./global-mute.mjs";
import { SoundKeys } from "./sound-keys.mjs";
import { MusicView } from "./music-view.mjs";
import { CORNERS, LINES, OverlayWindow } from "./overlay-window.mjs";
import { ScreenSource } from "./screen-source.mjs";
import { TrayIcon } from "./tray.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(__dirname, "preload.cjs");
const ICON = path.join(__dirname, "icon.png");
const TITLE_BAR = 34; // px, as .titlebar in gui/styles.css
const SYMBOLS = "#a3b5ca";

const PORT = Number(process.env.OTS3_GUI_PORT) || 38473;
const CONFIG_FILE = process.env.OTS3_CONFIG_FILE || null;

// The GUI plays voice through Web Audio: let it start without a click first.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

// Windows takes the name and icon of notifications from this.
app.setAppUserModelId(app.isPackaged ? "com.opents3.client" : process.execPath);

// Started again while it sits in the tray: show that window. A second client on
// purpose has its own OTS3_CONFIG_FILE and does not ask.
const first = Boolean(CONFIG_FILE) || app.requestSingleInstanceLock();
if (!first) app.quit();
app.on("second-instance", () => showWindow());

/** What the local GUI needs: microphone, choosing the speaker, screen share, notifications, copying text. */
const GUI_PERMISSIONS = new Set(["media", "speaker-selection", "display-capture", "notifications", "fullscreen", "clipboard-sanitized-write"]);

function isGuiOrigin(url) {
  if (!guiServer) return false;
  try {
    return new URL(url).origin === new URL(guiServer.url).origin;
  } catch {
    return false;
  }
}

function installPermissionHandlers() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const origin = details?.requestingUrl ?? "";
    const audioOnly = permission !== "media" || !details?.mediaTypes || details.mediaTypes.every((t) => t === "audio");
    callback(GUI_PERMISSIONS.has(permission) && audioOnly && isGuiOrigin(origin));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => (
    GUI_PERMISSIONS.has(permission) && isGuiOrigin(requestingOrigin)
  ));
  ses.setDisplayMediaRequestHandler((request, callback) => {
    if (isGuiOrigin(request.securityOrigin)) sources.answer(request, callback);
    else callback({});
  });
}

let controller = null;
let guiServer = null;
let win = null;
let music = null;
let globalMute = null;
let soundKeys = null;
let overlay = null;
let lyrics = null;
let tray = null;
let shuttingDown = false;
let quitting = false; // closing the window really closes it
let toldAboutTray = false;
const sources = new ScreenSource({ skip: () => [overlay?.sourceId(), lyrics?.sourceId()] });

function appVersion() {
  return readPackage().version || app.getVersion(); // started from its folder, Electron would tell its own
}

async function startBackend() {
  controller = new GuiController({
    store: CONFIG_FILE ? new AppStore(CONFIG_FILE) : new AppStore(),
    appVersion: appVersion(),
  });
  guiServer = await createGuiServer({ controller, host: "127.0.0.1", port: PORT });
  controller.resume().catch((error) => controller.addLog("warn", `自动连接：${error.message}`)); // back to the last channel
  return guiServer.url;
}

function showWindow() {
  if (!win) { if (guiServer) createWindow(guiServer.url); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quit() {
  quitting = true;
  app.quit();
}

/** Copying and pasting with the keyboard, and nothing that zooms: the size is a setting. */
function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { label: "编辑", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "窗口", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { role: "togglefullscreen" }] },
  ]));
}

/** Tray and overlay follow the settings and the connection. */
function followState() {
  if (shuttingDown || !controller) return;
  const { settings } = controller;
  tray?.update({ on: settings.closeToTray, title: controller.client ? `TS3 语音 - ${controller.activeProfile?.name || "已连接"}` : "TS3 语音", voice: Boolean(controller.voice), muted: controller.inputMuted });
  const online = Boolean(win) && controller.phase === "connected";
  overlay?.show(online && settings.overlay !== "off" ? settings.overlayCorner : "");
  lyrics?.show(online && settings.lyrics !== "off" && controller.songSite.sounds ? settings.lyrics : "");
}

function createWindow(url) {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#04070d",
    // The page draws the title bar; Windows keeps its own three buttons on it.
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? {} : { titleBarOverlay: { color: "#04070d", symbolColor: SYMBOLS, height: TITLE_BAR } }),
    icon: ICON,
    title: CONFIG_FILE ? `open-ts3-client · ${path.basename(CONFIG_FILE)}` : "TS3 语音",
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // External links open in the system browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, target) => {
    if (!target.startsWith(url)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    }
  });

  // A transient Chromium network-service crash can make the first load fail
  // and leave a blank window. Retry main-frame loads with a short backoff.
  let loadAttempt = 0;
  const loadUrl = () => {
    if (!win || win.isDestroyed()) return;
    win.loadURL(url).catch(() => { /* did-fail-load drives the retry */ });
  };
  win.webContents.on("did-fail-load", (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // ERR_ABORTED (for example a superseded navigation)
    if (loadAttempt >= 10) {
      console.error(`[electron] 页面加载失败（${errorCode}），已重试 ${loadAttempt} 次`);
      return;
    }
    loadAttempt += 1;
    setTimeout(loadUrl, 500);
  });
  win.webContents.on("did-finish-load", () => { loadAttempt = 0; });
  loadUrl();
  win.webContents.on("did-finish-load", () => { win?.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {}); });
  win.on("close", (event) => {
    if (quitting || shuttingDown || !tray?.tray) return;
    event.preventDefault();
    win.hide();
    if (toldAboutTray || !Notification.isSupported()) return;
    toldAboutTray = true;
    new Notification({ title: "TS3 语音还在运行", body: "点右下角托盘里的图标打开，右键可以退出。", icon: ICON, silent: true }).show();
  });
  music = new MusicView({ win, getUrl: () => controller?.settings.musicUrl ?? "" });
  win.on("closed", () => {
    music?.destroy();
    music = null;
    win = null;
    overlay?.close(); // or they would keep the app open
    lyrics?.close();
  });
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  globalMute?.close();
  soundKeys?.close();
  overlay?.close();
  lyrics?.close();
  tray?.close();
  try { await controller?.close(); } catch { /* best effort */ }
  try { await guiServer?.close(); } catch { /* best effort */ }
}

/** Only the local GUI page may move the song-request view. */
const fromGui = (event) => Boolean(win && event.sender === win.webContents && isGuiOrigin(event.senderFrame?.url ?? ""));
ipcMain.on("music:show", (event, rect) => { if (fromGui(event)) music?.show(rect); });
ipcMain.on("music:hide", (event) => { if (fromGui(event)) music?.hide(); });
ipcMain.on("music:reload", (event) => { if (fromGui(event)) music?.reload(); });

/** The mute key that also works in games. Only while voice is on, as in the page. */
function pressGlobalMute() {
  if (!controller?.voice) return;
  controller.setMute({ input: !controller.inputMuted }).catch((error) => controller.addLog("warn", `全局闭麦失败：${error.message}`));
}
ipcMain.handle("mute-key:set", (event, name) => (fromGui(event) && globalMute ? globalMute.set(String(name ?? "").slice(0, 60)) : false));

/** A key of the sound board: plays its sound, or stops it when it is still out. */
function pressSound(key) {
  if (!controller?.voice) return;
  const at = key.indexOf("/");
  const done = controller.sounding?.key === key ? controller.action("sound-stop") : controller.action("sound-play", { from: key.slice(0, at), file: key.slice(at + 1) });
  done.catch((error) => controller.addLog("warn", `音效没放出来：${error.message}`));
}
ipcMain.handle("sound-keys:set", (event, keys) => (fromGui(event) && soundKeys ? soundKeys.set(keys) : []));

ipcMain.handle("share:sources", (event) => (fromGui(event) ? sources.list() : []));
ipcMain.handle("share:pick", (event, id, audio) => { if (fromGui(event)) sources.pick(String(id), audio); });
ipcMain.on("window:focus", (event) => { if (fromGui(event)) showWindow(); });
ipcMain.on("window:look", (event, look) => {
  if (!fromGui(event)) return;
  const scale = Math.min(1.4, Math.max(0.8, Number(look?.scale) || 1));
  const base = /^#[0-9a-f]{6}$/i.test(look?.base) ? look.base : "#04070d";
  win.webContents.setZoomFactor(scale);
  win.setBackgroundColor(base);
  if (process.platform !== "darwin") win.setTitleBarOverlay({ color: base, symbolColor: SYMBOLS, height: Math.round(TITLE_BAR * scale) });
});

ipcMain.handle("app:info", () => ({ version: appVersion(), platform: process.platform, packaged: app.isPackaged }));
ipcMain.handle("update:install", async (event) => {
  const file = fromGui(event) ? controller?.updates.ready : "";
  if (!file) return "安装包不见了，重新下载一次";
  const why = await shell.openPath(file);
  if (!why) setTimeout(quit, 800); // it cannot replace what is running
  return why;
});

app.whenReady().then(async () => {
  if (!first) return;
  try {
    const url = await startBackend();
    installPermissionHandlers();
    nativeTheme.themeSource = "dark"; // native menus and the save dialog match the window
    globalMute = new GlobalMute({ globalShortcut, onPress: pressGlobalMute });
    const muteKey = controller.settings.globalMuteKey;
    if (muteKey && !globalMute.set(muteKey)) controller.addLog("warn", `全局闭麦的快捷键 ${muteKey} 被别的软件占了，去 设置 里的 快捷键 换一个。`);
    soundKeys = new SoundKeys({ globalShortcut, onPress: pressSound });
    const lost = soundKeys.set(controller.settings.soundKeys);
    if (lost.length) controller.addLog("warn", `音效板有 ${lost.length} 个快捷键被别的软件占了，去音效板里换一个。`);
    installMenu();
    overlay = new OverlayWindow({ url, page: "overlay.html", title: "TS3 语音悬浮窗", places: CORNERS });
    lyrics = new OverlayWindow({ url, page: "lyrics.html", title: "TS3 语音歌词", places: LINES });
    tray = new TrayIcon({ show: showWindow, toggleMute: pressGlobalMute, quit });
    controller.subscribe(followState);
    followState();
    createWindow(url);
  } catch (error) {
    console.error("[electron] 启动失败:", error);
    app.quit();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && guiServer) createWindow(guiServer.url);
  });
});

app.on("window-all-closed", async () => {
  await shutdown();
  app.quit();
});

app.on("before-quit", (event) => {
  quitting = true;
  if (shuttingDown) return;
  event.preventDefault();
  shutdown().finally(() => app.exit(0));
});
