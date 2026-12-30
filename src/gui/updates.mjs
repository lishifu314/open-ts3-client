// Is there a newer version? The releases of the repository named in package.json
// say so; .github/workflows/release.yml makes them. Nothing is installed by
// itself: the page shows what is new and links to the file for this device.
import fs from "node:fs";

const FIRST_MS = 9_000;
const EVERY_MS = 12 * 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;
const MAX_NOTES = 4000;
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

  constructor({ pkg = readPackage(), platform = process.platform, onChange = () => {} } = {}) {
    this.repository = repositoryOf(pkg);
    this.version = String(pkg.version ?? "");
    this.platform = platform;
    this.onChange = onChange;
    this.found = null; // { version, notes, url, page }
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
    const file = ending && (release.assets ?? []).find((asset) => String(asset?.name).endsWith(ending))?.browser_download_url;
    return this.#set({
      version: String(release.tag_name).replace(/^v/, "").slice(0, 40),
      notes: String(release.body ?? "").replace(/\r/g, "").split(/^### 怎么装/m)[0].trim().slice(0, MAX_NOTES),
      url: String(file ?? "").startsWith("https://github.com/") ? file : page,
      page,
    });
  }

  #set(found) {
    const same = JSON.stringify(found) === JSON.stringify(this.found);
    this.found = found;
    if (!same) this.onChange();
    return found;
  }
}
