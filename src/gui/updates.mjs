// Is there a newer version? The releases of the repository named in package.json
// say so; .github/workflows/release.yml makes them. Nothing is installed by
// itself: the page shows what is new, and only when asked the file comes here
// and is handed to the system, which asks as well.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FIRST_MS = 9_000;
const EVERY_MS = 12 * 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;
const MAX_NOTES = 4000;
const MAX_FILE = 600 * 1024 * 1024;
const STALL_MS = 30_000; // nothing came for so long
const TRIES = 6;
const TELL_MS = 250;
const ENDINGS = { android: "-android.apk", win32: "-windows.exe" };

/** "owner/name" from the repository field, or "". */
export function repositoryOf(pkg) {
  const url = typeof pkg?.repository === "string" ? pkg.repository : pkg?.repository?.url ?? "";
  return /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? "";
}

/** Whether version `a` is newer than `b`: "0.10.0" is newer than "0.9.9". */
export function isNewer(a, b) {
  const parts = (v) => String(v).replace(/^v/, "").split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export function readPackage() {
  try { return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")); } catch { return {}; }
}

export class Updates {
  #timer = null;
  #stop = null; // ends the download that runs

  constructor({ pkg = readPackage(), platform = process.platform, dir = "", onChange = () => {} } = {}) {
    this.dir = dir;
    this.repository = repositoryOf(pkg);
    this.version = String(pkg.version ?? "");
    this.platform = platform;
    this.onChange = onChange;
    this.found = null; // { version, notes, url, page, size, file: { phase, done, name, why } }
  }

  /** Look now and then from now on, or stop doing so. */
  follow(on) {
    clearTimeout(this.#timer);
    this.#timer = null;
    if (on && this.repository && this.version) this.#next(FIRST_MS);
  }

  #next(ms) {
    this.#timer = setTimeout(() => {
      this.check().catch(() => { /* offline, or GitHub cannot be reached: next time */ });
      this.#next(EVERY_MS);
    }, ms);
    this.#timer.unref?.();
  }

  /** What is newer than this version, or null. */
  async check() {
    if (!this.repository) throw new Error("这一版不知道去哪里找新版本");
    let res;
    try {
      res = await fetch(`https://api.github.com/repos/${this.repository}/releases/latest`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "open-ts3-client" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      throw new Error("连不上 GitHub，过一会儿再试", { cause: error });
    }
    if (res.status === 404) return this.#set(null); // nothing has been published yet
    if (!res.ok) throw new Error(`GitHub 返回 ${res.status}，过一会儿再试`);
    const release = await res.json();
    if (!release?.tag_name || !isNewer(release.tag_name, this.version)) return this.#set(null);
    const page = `https://github.com/${this.repository}/releases/latest`;
    const ending = ENDINGS[this.platform];
    const asset = ending ? (release.assets ?? []).find((item) => String(item?.name).endsWith(ending)) : null;
    const url = String(asset?.browser_download_url ?? "");
    const ours = url.startsWith(`https://github.com/${this.repository}/releases/download/`);
    this.hash = ours ? /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1] ?? "" : "";
    if (this.found?.version === String(release.tag_name).replace(/^v/, "") && this.found.file) return this.found; // it is on its way or here
    return this.#set({
      version: String(release.tag_name).replace(/^v/, "").slice(0, 40),
      notes: String(release.body ?? "").replace(/\r/g, "").split(/^### 怎么装/m)[0].trim().slice(0, MAX_NOTES),
      url: ours ? url : page,
      size: ours ? Number(asset.size) || 0 : 0,
      page,
      file: null,
    });
  }

  /** Where the file is once it is complete, or "". */
  get ready() {
    const { file } = this.found ?? {};
    return file?.phase === "ready" ? path.join(this.dir, file.name) : "";
  }

  /** Fetch the file for this device. Returns at once; `found.file` tells how far it is. */
  download() {
    const { found } = this;
    if (!found?.size || !this.hash || !this.dir) throw new Error("这个新版本要用浏览器下载");
    if (["loading", "ready"].includes(found.file?.phase)) return;
    const name = `open-ts3-client-${found.version.replace(/[^\w.-]/g, "")}${ENDINGS[this.platform]}`;
    const stop = new AbortController();
    this.#stop = stop;
    this.#tell({ phase: "loading", done: 0, name });
    this.#fetch(found, name, stop.signal).then(
      () => this.#tell({ phase: "ready", done: found.size, name }),
      (error) => { if (!stop.signal.aborted) this.#tell({ phase: "failed", done: 0, name, why: error.message }); },
    );
  }

  cancel() {
    this.#stop?.abort();
    this.#stop = null;
    if (this.found?.file?.phase === "loading") this.#tell(null);
  }

  #tell(file) {
    if (!this.found) return;
    this.found = { ...this.found, file };
    this.onChange();
  }

  /** What has come stays when the connection breaks: the next try goes on from there. */
  async #fetch(found, name, stopped) {
    const { hash } = this;
    fs.mkdirSync(this.dir, { recursive: true });
    const part = path.join(this.dir, `${name}.part`);
    for (const old of fs.readdirSync(this.dir)) if (old !== `${name}.part` && old !== name) fs.rmSync(path.join(this.dir, old), { force: true });
    if (found.size > MAX_FILE) throw new Error("文件太大");
    const whole = path.join(this.dir, name);
    if (fs.existsSync(whole)) fs.renameSync(whole, part); // from an earlier run: only the check is left
    let last = null;
    for (let i = 0; i < TRIES; i += 1) {
      if (i) await new Promise((done) => { setTimeout(done, Math.min(1000 * 2 ** i, 15_000)); });
      if (stopped.aborted) return;
      let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (have > found.size) { fs.rmSync(part); have = 0; }
      try {
        if (have < found.size) await this.#pull(found, part, have, stopped);
        if (fs.statSync(part).size < found.size) continue;
        const sum = createHash("sha256");
        for await (const piece of fs.createReadStream(part)) sum.update(piece);
        const good = sum.digest("hex") === hash;
        if (good) return void fs.renameSync(part, whole);
        fs.rmSync(part);
      } catch (error) {
        if (stopped.aborted) return;
        last = error;
        continue;
      }
      throw new Error("下载的文件是坏的，已经删掉了，再试一次");
    }
    throw new Error("从 GitHub 下载断断续续，没下完。过一会儿再试，会接着下", { cause: last });
  }

  async #pull(found, part, have, stopped) {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    const end = () => stall.abort();
    stopped.addEventListener("abort", end, { once: true });
    const out = [];
    try {
      const res = await fetch(found.url, { headers: { "User-Agent": "open-ts3-client", ...(have ? { Range: `bytes=${have}-` } : {}) }, signal: stall.signal });
      if (res.status !== 200 && res.status !== 206) throw new Error(`GitHub 返回 ${res.status}`);
      const file = fs.openSync(part, res.status === 206 ? "a" : "w");
      out.push(file);
      let done = res.status === 206 ? have : 0;
      let told = 0;
      for await (const piece of res.body) {
        fs.writeSync(file, piece);
        done += piece.length;
        if (done > found.size) throw new Error("文件比说好的大");
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), STALL_MS);
        if (Date.now() - told > TELL_MS) { told = Date.now(); this.#tell({ ...this.found.file, done }); }
      }
    } finally {
      clearTimeout(timer);
      stopped.removeEventListener("abort", end);
      for (const file of out) fs.closeSync(file);
    }
  }

  #set(found) {
    this.cancel();
    const same = JSON.stringify(found) === JSON.stringify(this.found);
    this.found = found;
    if (!same) this.onChange();
    return found;
  }
}
