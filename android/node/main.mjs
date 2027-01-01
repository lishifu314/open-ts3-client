// Entry point of the Node backend inside the Android app (nodejs-mobile 18.20.4).
// Started by NodeRuntime.java through JNI with HOME/TMPDIR set to the app's
// private storage. It runs the same GuiController + loopback HTTP/SSE/WebSocket
// server as the desktop app; the WebView loads the URL written to gui-url.txt.
//
// nodejs-mobile is built without ICU: no Intl, and no /\p{..}/u regexes
// (scripts/android-prepare.mjs rewrites the ones in the dependencies).
//
// Any error before the server answers is written to node-error.txt, which the
// app shows on screen. Never call process.exit() here: in an embedded Node it
// calls exit() and would kill the whole Android app with it.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const home = process.env.HOME || process.cwd();
const urlFile = path.join(home, "gui-url.txt");
const errorFile = path.join(home, "node-error.txt");
let step = "启动";
let ready = false;
let failed = false;

function runtimeInfo() {
  return [
    `Node ${process.version} ${process.platform}/${process.arch}`,
    `ICU ${process.versions.icu ?? "无"}`,
    `Intl ${typeof Intl === "object" ? "有" : "无"}`,
    `WebAssembly ${typeof WebAssembly === "object" ? "有" : "无"}`,
  ].join("，");
}

/** Node 18 leaves the file out of a module's SyntaxError; find it for a bad regex. */
function locateRegexError(error) {
  const m = /Invalid regular expression: \/(.+)\/[a-z]*: /.exec(error?.message ?? "");
  if (!(error instanceof SyntaxError) || !m) return "";
  const root = path.dirname(fileURLToPath(import.meta.url));
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(?:m|c)?js$/.test(entry.name)) {
        const lines = fs.readFileSync(p, "utf8").split("\n");
        lines.forEach((line, i) => { if (line.includes(m[1])) hits.push(`${path.relative(root, p)}:${i + 1}`); });
      }
    }
  };
  try {
    walk(path.join(root, "src"));
    walk(path.join(root, "node_modules"));
  } catch { /* best effort */ }
  return hits.length ? `\n位置：${hits.slice(0, 5).join("，")}` : "";
}

function startupFailed(error) {
  process.exitCode = 1;
  if (failed) return; // keep the first error: later ones are usually its echoes
  failed = true;
  const detail = `${error?.stack ?? String(error)}${locateRegexError(error)}`;
  console.error(`[node] 启动失败（${step}）：${detail}`);
  try {
    fs.writeFileSync(errorFile, `步骤：${step}\n${detail}\n\n${runtimeInfo()}\n`);
  } catch { /* the log above still has it */ }
}

for (const file of [urlFile, errorFile]) {
  try { fs.rmSync(file, { force: true }); } catch { /* first start */ }
}

process.on("uncaughtException", (error) => {
  if (!ready) return startupFailed(error);
  console.error(`[node] uncaughtException: ${error?.stack ?? error}`);
});
process.on("unhandledRejection", (error) => {
  if (!ready) return startupFailed(error);
  console.error(`[node] unhandledRejection: ${error?.stack ?? error}`);
});

console.log(`[node] 运行环境：${runtimeInfo()}`);

try {
  step = "加载 src/gui/controller.mjs";
  const { GuiController } = await import("./src/gui/controller.mjs");
  step = "加载 src/gui/gui-server.mjs";
  const { createGuiServer } = await import("./src/gui/gui-server.mjs");
  step = "加载 src/gui/native-playback.mjs";
  const { NativePlaybackServer } = await import("./src/gui/native-playback.mjs");
  step = "加载 src/gui/store.mjs";
  const { AppStore } = await import("./src/gui/store.mjs");

  step = "读取设置";
  const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  const store = new AppStore(path.join(home, ".open-ts3-client", "gui-config.json"));
  // Optional: without it the WebView plays the audio, as on the desktop.
  let nativePlayback = null;
  try {
    nativePlayback = await new NativePlaybackServer({ file: path.join(home, "playback.sock") }).listen();
  } catch (error) {
    nativePlayback = null;
    console.error(`[node] 原生播放不可用，改用网页播放：${error?.message ?? error}`);
  }
  const controller = new GuiController({
    store,
    nativePlayback,
    platform: "android",
    appVersion: pkg.version,
    loadAudio: false, // no ffmpeg on Android: audio goes through the WebView
  });
  // The phone has no ffmpeg/ffplay: always use the WebView's microphone and speaker.
  if (controller.settings.audioBackend !== "browser") {
    controller.settings = store.updateSettings({ ...controller.settings, audioBackend: "browser" });
  }
  // Echo cancellation puts Android into call mode, which lowers the quality of
  // both directions. Turn it off once; after that the user's choice is kept.
  const audioDefaults = path.join(home, ".open-ts3-client", "android-audio-v2");
  if (!fs.existsSync(audioDefaults)) {
    controller.settings = store.updateSettings({
      ...controller.settings,
      browserProcessing: { ...controller.settings.browserProcessing, echoCancellation: false },
    });
    controller._configureBridge();
    fs.writeFileSync(audioDefaults, "");
  }
  controller.audio = { platform: "android", devices: [], note: "Android 使用系统麦克风和扬声器。", loading: false, error: null };

  step = "启动本地界面服务";
  const server = await createGuiServer({ controller, host: "127.0.0.1", port: 38473 });
  fs.writeFileSync(urlFile, server.url);
  ready = true;
  // The first request makes Node unpack its HTTP client, which holds everything up
  // for up to half a second on a phone. Now, not in the middle of a song.
  fetch("data:,").catch(() => {});
  controller.resume().catch((error) => console.error(`[node] 自动连接：${error?.message ?? error}`)); // back to the last channel
  console.log(`[node] open-ts3-client ${pkg.version} at ${server.url}`);
} catch (error) {
  startupFailed(error);
}

// Node keeps running for the life of the app process; nodejs-mobile cannot
// restart node::Start, so nothing here ever exits on purpose.
