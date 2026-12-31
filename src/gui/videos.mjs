// Videos from the chat, for a player that wants to jump around: the TeamSpeak
// server only hands out a file from its beginning, so it is written to this
// device while it is played, and the player gets the parts that are there.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { getFile } from "./file-store.mjs";

const MAX_KEPT_BYTES = 500 * 1024 * 1024;
const PART = 256 * 1024;
const PATIENCE_MS = 20_000; // a player closes one connection and opens the next; after that nobody watches any more

const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".3gp": "video/mp4", ".webm": "video/webm",
  ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".flac": "audio/flac" };
export const videoType = (file) => TYPES[path.posix.extname(file).toLowerCase()] ?? null;

/** "bytes=5-", "bytes=5-9" or "bytes=-5" -> { start, end }; null for all of it, false when it cannot be had. */
export function readRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : false;
}

export class Videos {
  #open = new Map(); // key -> the file while it is being fetched or watched

  constructor(dir, { maxBytes = MAX_KEPT_BYTES, patienceMs = PATIENCE_MS } = {}) {
    Object.assign(this, { dir, maxBytes, patienceMs });
    this.ready = this.#clean();
  }

  /** Half files of the last time, when the program ended meanwhile. */
  async #clean() {
    for (const name of await fs.readdir(this.dir).catch(() => [])) if (name.endsWith(".part")) await fs.rm(path.join(this.dir, name), { force: true }).catch(() => {});
  }

  /**
   * Starts the download, or joins one. Resolves once the size is known.
   * Everyone calls leave() when done.
   */
  async open(client, { channelID, file, version, size, options = {} }) {
    await this.ready;
    const key = `${client.serverCapabilities?.serverUID ?? ""}|${channelID}|${file}|${version}`;
    let video = this.#open.get(key);
    if (!video) {
      video = { key, name: path.join(this.dir, createHash("sha256").update(key).digest("hex").slice(0, 40)), size: 0, have: 0, done: false, error: null, watchers: 0, waiting: new Set(), stop: new AbortController(), timer: null };
      this.#open.set(key, video);
      video.started = this.#start(video, client, { channelID, file, size, options });
    }
    video.watchers += 1;
    clearTimeout(video.timer);
    try {
      await video.started;
    } catch (error) {
      this.leave(video);
      throw error;
    }
    return video;
  }

  get isIdle() { return this.#open.size === 0; }

  leave(video) {
    video.watchers -= 1;
    if (video.watchers > 0) return;
    const end = () => {
      if (video.watchers > 0) return;
      this.#forget(video);
      video.stop.abort();
      this.#trim().catch(() => {});
    };
    clearTimeout(video.timer);
    if (video.done || video.error) end();
    else { video.timer = setTimeout(end, this.patienceMs); video.timer.unref?.(); }
  }

  /** Bytes from `at` on, at most up to `end`; waits until there are some. */
  async read(video, at, end, signal) {
    while (video.have <= at) {
      if (video.error) throw video.error;
      if (video.done) return null;
      if (signal?.aborted) return null;
      await new Promise((resolve) => {
        const go = () => { video.waiting.delete(go); signal?.removeEventListener("abort", go); resolve(); };
        video.waiting.add(go);
        signal?.addEventListener("abort", go, { once: true });
      });
    }
    const length = Math.min(PART, video.have - at, end - at + 1);
    const handle = await fs.open(video.done ? video.name : `${video.name}.part`).catch(() => fs.open(video.name)); // finished just now
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(length), 0, length, at);
      return bytesRead ? buffer.subarray(0, bytesRead) : null;
    } finally { await handle.close(); }
  }

  #forget(video) { if (this.#open.get(video.key) === video) this.#open.delete(video.key); }

  async close() {
    for (const video of this.#open.values()) { clearTimeout(video.timer); video.stop.abort(); }
    await Promise.allSettled([...this.#open.values()].map((video) => video.over));
    this.#open.clear();
  }

  async #start(video, client, { channelID, file, size, options }) {
    const kept = await fs.stat(video.name).catch(() => null);
    if (kept) {
      Object.assign(video, { size: kept.size, have: kept.size, done: true });
      const now = new Date();
      fs.utimes(video.name, now, now).catch(() => {}); // the longest unused go first
      return;
    }
    await fs.mkdir(this.dir, { recursive: true });
    const handle = await fs.open(`${video.name}.part`, "w");
    const wake = () => { for (const go of [...video.waiting]) go(); };
    await new Promise((known, failed) => {
      const dest = new WritableStream({
        async write(part) {
          await handle.write(part);
          video.have += part.byteLength;
          wake();
        },
      });
      video.over = getFile(client, channelID, file, {
        ...options, dest, signal: video.stop.signal,
        onInfo: (info) => { video.size = info.size ?? size; if (video.size > 0) known(); else failed(new Error("不知道这个文件有多大")); },
      }).then(async () => {
        await handle.close();
        if (video.have !== video.size) throw new Error("视频没有传完整");
        await fs.rename(`${video.name}.part`, video.name);
        video.done = true;
      }).catch(async (error) => {
        video.error = error;
        this.#forget(video); // the next one tries again
        await handle.close().catch(() => {});
        await fs.rm(`${video.name}.part`, { force: true }).catch(() => {});
        failed(error);
      }).finally(wake);
    });
  }

  async #trim() {
    const names = (await fs.readdir(this.dir).catch(() => [])).filter((name) => !name.endsWith(".part"));
    const files = (await Promise.all(names.map(async (name) => {
      const file = path.join(this.dir, name);
      const stat = await fs.stat(file).catch(() => null);
      return stat && { file, size: stat.size, used: stat.mtimeMs };
    }))).filter(Boolean).sort((a, b) => a.used - b.used);
    let sum = files.reduce((all, f) => all + f.size, 0);
    for (const f of files) {
      if (sum <= this.maxBytes) break;
      await fs.rm(f.file, { force: true });
      sum -= f.size;
    }
  }
}
