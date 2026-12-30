// Pictures from the chat and stickers from the server, kept on this device: a
// chat is opened again and again, and every download costs commands on the
// server and data on the phone.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { takeFile } from "./file-store.mjs";

export const MAX_PICTURE_BYTES = 12 * 1024 * 1024;
const MAX_KEPT_BYTES = 160 * 1024 * 1024;
const AT_ONCE = 3; // downloads: more would hold up our other commands

export class Pictures {
  #jobs = new Map(); // key -> { wanted, promise }
  #running = 0;
  #waiting = [];
  #kept = null; // bytes on disk, once counted

  constructor(dir, { maxBytes = MAX_KEPT_BYTES } = {}) {
    this.dir = dir;
    this.maxBytes = maxBytes;
  }

  /**
   * The bytes of a channel file. `version` changes when the file does (its size
   * and date): without it nothing is kept. Several who ask at once share one
   * download, and one that nobody waits for any more is not started.
   */
  get(client, { channelID, file, version = "", options = {} }, signal = null) {
    const key = `${client.serverCapabilities?.serverUID ?? ""}|${channelID}|${file}|${version}`;
    let job = this.#jobs.get(key);
    if (job) job.wanted += 1;
    else {
      job = { wanted: 1 };
      this.#jobs.set(key, job);
      job.promise = this.#fetch(job, client, { channelID, file, options, kept: version ? path.join(this.dir, createHash("sha256").update(key).digest("hex").slice(0, 40)) : null })
        .finally(() => this.#jobs.delete(key));
    }
    signal?.addEventListener("abort", () => { job.wanted -= 1; }, { once: true });
    return job.promise;
  }

  async #fetch(job, client, { channelID, file, options, kept }) {
    if (kept) {
      try {
        const data = await fs.readFile(kept);
        const now = new Date();
        fs.utimes(kept, now, now).catch(() => {}); // the longest unused go first
        return data;
      } catch { /* not here yet */ }
    }
    if (this.#running >= AT_ONCE) await new Promise((resolve) => { this.#waiting.push(resolve); });
    else this.#running += 1;
    try {
      if (!job.wanted) throw new Error("不需要了");
      const data = await takeFile(client, BigInt(channelID), file, { ...options, maxSize: MAX_PICTURE_BYTES });
      if (kept) this.#keep(kept, data).catch(() => { /* only a cache */ });
      return data;
    } finally {
      const next = this.#waiting.shift();
      if (next) next(); // takes over our place
      else this.#running -= 1;
    }
  }

  async #keep(file, data) {
    await fs.mkdir(this.dir, { recursive: true });
    const temp = `${file}.tmp`;
    await fs.writeFile(temp, data);
    await fs.rename(temp, file);
    if (this.#kept === null) this.#kept = (await this.#files()).reduce((sum, f) => sum + f.size, 0);
    else this.#kept += data.length;
    if (this.#kept <= this.maxBytes) return;
    const files = (await this.#files()).sort((a, b) => a.used - b.used);
    this.#kept = files.reduce((sum, f) => sum + f.size, 0);
    for (const f of files) {
      if (this.#kept <= this.maxBytes * 0.8) break;
      await fs.rm(f.file, { force: true });
      this.#kept -= f.size;
    }
  }

  async #files() {
    const names = await fs.readdir(this.dir).catch(() => []);
    const all = await Promise.all(names.map(async (name) => {
      const file = path.join(this.dir, name);
      const stat = await fs.stat(file).catch(() => null);
      return stat && { file, size: stat.size, used: stat.mtimeMs };
    }));
    return all.filter(Boolean);
  }
}
