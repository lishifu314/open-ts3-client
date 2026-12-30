#!/usr/bin/env node
// Prepare the Android project (android/) before building it in Android Studio:
//
//   1. android/libnode/  Node.js for Mobile Apps 18.20.4 (prebuilt libnode.so +
//      headers), taken from the npm package nodejs-mobile-react-native (MIT).
//      Downloaded once with `npm pack` (no install scripts run) and cached.
//   2. android/app/libs/ and android/app/src/main/jniLibs/  Google's WebRTC for
//      Android (M92, built by Jitsi), for sharing the phone's screen, from the npm
//      package react-native-webrtc.
//   3. android/app/src/main/assets/nodejs-project/  the Node backend the app
//      runs on the phone: src/, gui/, the Android entry script and the
//      production node_modules from package-lock.json.
//
// nodejs-mobile's libnode.so is built without ICU (--with-intl=none): there is
// no Intl object, and a RegExp with a Unicode property escape such as
// /\p{Cc}/u is a SyntaxError when the module is parsed. Step 3 therefore
// rewrites the property escapes it knows into explicit code point ranges and
// fails if any other one is left in the backend code.
//
//   npm run android:prepare              (ABIs: arm64-v8a, x86_64)
//   npm run android:prepare -- --abi arm64-v8a,armeabi-v7a,x86_64

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ANDROID = path.join(ROOT, "android");
const LIBNODE = path.join(ANDROID, "libnode");
const WEBRTC_JAR = path.join(ANDROID, "app", "libs", "libwebrtc.jar");
const JNI_LIBS = path.join(ANDROID, "app", "src", "main", "jniLibs");
const CACHE = path.join(ANDROID, ".cache");
const ASSETS = path.join(ANDROID, "app", "src", "main", "assets", "nodejs-project");
const NODEJS_MOBILE = { name: "nodejs-mobile-react-native", version: "18.20.4", size: "100 MB" };
const WEBRTC_PACKAGE = {
  name: "react-native-webrtc", version: "1.92.2", size: "35 MB",
  integrity: "sha512-eq8otVRvLBD/kSM53SPymyrI7sq06/qejwhiLQKVlUsxaXTKPf3C5lktXsnw5OGZUmVk7y5rH+8ZJ3k+422t6g==",
};
const WEBRTC_LIBRARY = "libjingle_peerconnection_so.so";
const DEFAULT_ABIS = ["arm64-v8a", "x86_64"];
const KNOWN_ABIS = ["arm64-v8a", "armeabi-v7a", "x86_64"];

function parseArgs(argv) {
  const args = { abis: DEFAULT_ABIS, skipLibnode: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--abi") args.abis = String(argv[++i]).split(",").map((s) => s.trim()).filter(Boolean);
    else if (argv[i] === "--skip-libnode") args.skipLibnode = true;
  }
  for (const abi of args.abis) {
    if (!KNOWN_ABIS.includes(abi)) throw new Error(`不支持的 ABI: ${abi}（可选 ${KNOWN_ABIS.join(", ")}）`);
  }
  return args;
}

/* ---------------- minimal tar reader (ustar + pax + GNU long names) ---------------- */

function readString(buf, start, len) {
  const end = buf.indexOf(0, start);
  return buf.toString("utf8", start, end === -1 || end > start + len ? start + len : end);
}

function readOctal(buf, start, len) {
  const s = readString(buf, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function parsePax(data) {
  const out = {};
  let off = 0;
  while (off < data.length) {
    const space = data.indexOf(0x20, off);
    if (space === -1) break;
    const len = parseInt(data.toString("utf8", off, space), 10);
    if (!len) break;
    const record = data.toString("utf8", space + 1, off + len - 1);
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    off += len;
  }
  return out;
}

/** Call onEntry(name, type, data) for every entry of an uncompressed tar buffer. */
export function readTar(buf, onEntry) {
  let off = 0;
  let longName = null;
  let pax = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    const prefix = readString(header, 345, 155);
    let name = readString(header, 0, 100);
    if (prefix) name = `${prefix}/${name}`;
    const dataStart = off + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
    if (type === "x") { pax = parsePax(data); continue; }
    if (type === "g") continue;
    if (type === "L") { longName = readString(data, 0, data.length); continue; }
    if (pax?.path) name = pax.path;
    if (longName) name = longName;
    pax = null;
    longName = null;
    onEntry(name, type, data);
  }
}

/** Call onEntry(name, data) for every file of a zip or jar. Throws on what these jars do not use, like zip64. */
export function readZip(buf, onEntry) {
  const end = buf.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("不是 zip 文件");
  let at = buf.readUInt32LE(end + 16);
  for (let left = buf.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("zip 目录损坏");
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error(`zip 压缩方式 ${method} 不支持`);
    onEntry(name, method === 8 ? zlib.inflateRawSync(data) : data);
  }
}

/** The package as npm has it, downloaded once. */
function fetchPackage({ name, version, size, integrity }) {
  fs.mkdirSync(CACHE, { recursive: true });
  const tgz = path.join(CACHE, `${name}-${version}.tgz`);
  if (!fs.existsSync(tgz)) {
    console.log(`[android] 下载 ${name}@${version}（约 ${size}，只需一次）…`);
    const result = spawnSync(npmCommand(), ["pack", `${name}@${version}`, "--pack-destination", CACHE, "--silent"], {
      cwd: ROOT,
      stdio: ["ignore", "inherit", "inherit"],
      shell: process.platform === "win32",
    });
    if (result.status !== 0 || !fs.existsSync(tgz)) throw new Error("npm pack 失败，请检查网络或 npm 配置");
  }
  const packed = fs.readFileSync(tgz);
  if (integrity && `sha512-${crypto.createHash("sha512").update(packed).digest("base64")}` !== integrity) {
    fs.rmSync(tgz);
    throw new Error(`${name} 下载得不完整，再运行一次`);
  }
  return zlib.gunzipSync(packed);
}

/* ---------------- 1. libnode ---------------- */

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function haveLibnode(abis) {
  return fs.existsSync(path.join(LIBNODE, "include", "node", "node.h"))
    && abis.every((abi) => fs.existsSync(path.join(LIBNODE, "bin", abi, "libnode.so")));
}

function fetchLibnode(abis) {
  if (haveLibnode(abis)) {
    console.log(`[android] libnode 已存在（${abis.join(", ")}），跳过下载`);
    return;
  }
  const tar = fetchPackage(NODEJS_MOBILE);
  console.log("[android] 解压 libnode …");
  const wanted = [`package/android/libnode/include/`, ...abis.map((abi) => `package/android/libnode/bin/${abi}/`)];
  let files = 0;
  fs.rmSync(LIBNODE, { recursive: true, force: true });
  readTar(tar, (name, type, data) => {
    if (type !== "0" && type !== "\0") return;
    if (name === "package/LICENSE") {
      fs.mkdirSync(LIBNODE, { recursive: true });
      fs.writeFileSync(path.join(LIBNODE, "LICENSE-nodejs-mobile.txt"), data);
      return;
    }
    if (!wanted.some((prefix) => name.startsWith(prefix))) return;
    const rel = name.slice("package/android/libnode/".length);
    if (rel.includes("..")) return;
    const dest = path.join(LIBNODE, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    files += 1;
  });
  if (!haveLibnode(abis)) throw new Error("解压后没有找到 libnode.so 或 node.h，包结构可能已变化");
  console.log(`[android] libnode 就绪：${files} 个文件，ABI ${abis.join(", ")}`);
}

/* ---------------- 2. WebRTC ---------------- */

function haveWebrtc(abis) {
  return fs.existsSync(WEBRTC_JAR) && abis.every((abi) => fs.existsSync(path.join(JNI_LIBS, abi, WEBRTC_LIBRARY)));
}

function fetchWebrtc(abis) {
  if (haveWebrtc(abis)) {
    console.log(`[android] WebRTC 已存在（${abis.join(", ")}），跳过下载`);
    return;
  }
  const tar = fetchPackage(WEBRTC_PACKAGE);
  console.log("[android] 解压 WebRTC …");
  fs.mkdirSync(path.dirname(WEBRTC_JAR), { recursive: true });
  readTar(tar, (name, type, data) => {
    if (name === "package/android/libs/libwebrtc.jar") fs.writeFileSync(WEBRTC_JAR, data);
    if (name !== "package/android/libs/libjingle_peerconnection.so.jar") return;
    readZip(data, (file, library) => {
      const abi = abis.find((x) => file === `lib/${x}/${WEBRTC_LIBRARY}`);
      if (!abi) return;
      fs.mkdirSync(path.join(JNI_LIBS, abi), { recursive: true });
      fs.writeFileSync(path.join(JNI_LIBS, abi, WEBRTC_LIBRARY), library);
    });
  });
  if (!haveWebrtc(abis)) throw new Error("解压后没有找到 WebRTC 的文件，包结构可能已变化");
  console.log(`[android] WebRTC 就绪，ABI ${abis.join(", ")}`);
}

/* ---------------- 3. Node project assets ---------------- */

const SKIP_FILE = /(\.map|\.ts|\.d\.mts|\.d\.cts|\.tsbuildinfo)$/i;
const SKIP_DIR = new Set(["test", "tests", "__tests__", "docs", "example", "examples", ".github"]);

function copyTree(src, dest, { filter = () => true } = {}) {
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIR.has(entry.name)) continue;
      count += copyTree(from, to, { filter });
    } else if (entry.isFile() && filter(entry.name) && !SKIP_FILE.test(entry.name)) {
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(from, to);
      count += 1;
    }
  }
  return count;
}

function productionPackages() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  return Object.entries(lock.packages ?? {})
    .filter(([key, meta]) => key.startsWith("node_modules/") && !meta.dev && !key.slice(13).includes("node_modules/"))
    .map(([key]) => key);
}

/** aapt silently drops dotfiles and directories starting with "_" from assets. */
function assertPackagable(dir) {
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.name.startsWith(".") || (entry.isDirectory() && entry.name.startsWith("_"))) {
        throw new Error(`资源里有 Android 打包会丢弃的名字：${path.relative(dir, p)}`);
      }
      if (entry.isDirectory()) walk(p);
    }
  };
  walk(dir);
}

/* ---------------- no-ICU rewrite ---------------- */

// General categories as code point ranges (Unicode 15, fixed by definition).
const PROPERTY_RANGES = {
  Cc: "\\x00-\\x1f\\x7f-\\x9f",
  Control: "\\x00-\\x1f\\x7f-\\x9f",
  Cs: "\\ud800-\\udfff",
  Surrogate: "\\ud800-\\udfff",
};
const PROPERTY_ESCAPE = /\\([pP])\{([A-Za-z_=]+)\}/g;
const BACKEND_SOURCE = /\.(?:m|c)?js$/i;

/** True when position `index` of `line` is inside a regex character class [...]. */
function insideCharacterClass(line, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = line[i];
    if (ch !== "[" && ch !== "]") continue;
    let slashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === "\\"; j -= 1) slashes += 1;
    if (slashes % 2 === 1) continue; // \[ or \] is a literal bracket
    return ch === "[";
  }
  return false;
}

/**
 * Replace \p{Cc} / \p{Cs} (and \P{..} outside a class) with explicit ranges so the
 * regex also compiles on a V8 without ICU. Returns the new code, the number of
 * escapes replaced and the ones it cannot replace.
 */
export function rewritePropertyEscapes(code) {
  let replaced = 0;
  const unsupported = [];
  const lines = code.split("\n").map((line, lineIndex) => line.replace(PROPERTY_ESCAPE, (match, kind, name, offset) => {
    const ranges = PROPERTY_RANGES[name.replace(/^(?:General_Category|gc)=/, "")];
    const inClass = insideCharacterClass(line, offset);
    if (!ranges || (kind === "P" && inClass)) {
      unsupported.push({ line: lineIndex + 1, escape: match });
      return match;
    }
    replaced += 1;
    if (kind === "P") return `[^${ranges}]`;
    return inClass ? ranges : `[${ranges}]`;
  }));
  return { code: lines.join("\n"), replaced, unsupported };
}

/** Rewrite every backend .js/.mjs/.cjs under `dir`; throw if an escape is left over. */
function patchForNoIntl(dir) {
  const problems = [];
  const intlUsers = [];
  let patchedFiles = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!BACKEND_SOURCE.test(entry.name)) continue;
      const before = fs.readFileSync(p, "utf8");
      const rel = path.relative(ASSETS, p).replaceAll("\\", "/");
      if (/\bIntl\s*\./.test(before)) intlUsers.push(rel);
      if (!/\\[pP]\{/.test(before)) continue;
      const { code, replaced, unsupported } = rewritePropertyEscapes(before);
      for (const u of unsupported) problems.push(`${rel}:${u.line} ${u.escape}`);
      if (replaced > 0) {
        fs.writeFileSync(p, code);
        const check = spawnSync(process.execPath, ["--check", p], { encoding: "utf8" });
        if (check.status !== 0) throw new Error(`改写 ${rel} 后语法检查失败：${check.stderr.trim()}`);
        patchedFiles += 1;
      }
    }
  };
  walk(dir);
  if (problems.length) {
    throw new Error(`手机上的 Node 没有 ICU，下列正则写法会在加载时报错，需要先处理：\n  ${problems.join("\n  ")}`);
  }
  if (intlUsers.length) console.warn(`[android] 注意：这些文件用到 Intl，手机上的 Node 没有 Intl：${intlUsers.join(", ")}`);
  return patchedFiles;
}

function hashTree(dir) {
  const hash = crypto.createHash("sha256");
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else {
        hash.update(path.relative(dir, p).replaceAll("\\", "/"));
        hash.update(fs.readFileSync(p));
      }
    }
  };
  walk(dir);
  return hash.digest("hex").slice(0, 16);
}

function buildAssets() {
  fs.rmSync(ASSETS, { recursive: true, force: true });
  fs.mkdirSync(ASSETS, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  fs.writeFileSync(path.join(ASSETS, "package.json"), `${JSON.stringify({
    name: "open-ts3-client-android",
    version: pkg.version,
    private: true,
    type: "module",
    main: "main.mjs",
    repository: pkg.repository, // where new versions are: src/gui/updates.mjs
  }, null, 2)}\n`);
  fs.copyFileSync(path.join(ANDROID, "node", "main.mjs"), path.join(ASSETS, "main.mjs"));
  let files = 2;
  const own = path.join(ROOT, "defaults.local.json"); // see src/gui/store.mjs
  if (fs.existsSync(own)) { fs.copyFileSync(own, path.join(ASSETS, "defaults.local.json")); files += 1; }
  files += copyTree(path.join(ROOT, "src"), path.join(ASSETS, "src"), { filter: (n) => /\.(mjs|wasm)$/.test(n) });
  files += copyTree(path.join(ROOT, "gui"), path.join(ASSETS, "gui"));
  for (const rel of productionPackages()) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) throw new Error(`缺少依赖 ${rel}，请先运行 npm install`);
    files += copyTree(src, path.join(ASSETS, rel));
  }
  assertPackagable(ASSETS);
  // gui/ runs in the WebView, which has ICU; only the Node side needs the rewrite.
  const patched = patchForNoIntl(path.join(ASSETS, "src")) + patchForNoIntl(path.join(ASSETS, "node_modules"));
  if (patched) console.log(`[android] 已为无 ICU 的 Node 改写 ${patched} 个文件里的 Unicode 属性正则`);
  const stamp = `${pkg.version}-${hashTree(ASSETS)}`;
  fs.writeFileSync(path.join(ASSETS, "assets-version.txt"), stamp);
  console.log(`[android] Node 后端资源：${files} 个文件，版本 ${stamp}`);
  return stamp;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.skipLibnode) {
      fetchLibnode(args.abis);
      fetchWebrtc(args.abis);
    }
    buildAssets();
    fs.writeFileSync(path.join(ANDROID, "abi-filters.txt"), args.abis.join(","));
    console.log("[android] 完成。现在用 Android Studio 打开 android/ 目录并构建 APK。");
  } catch (error) {
    console.error(`[android] 失败：${error.message}`);
    process.exit(1);
  }
}
