// What the music bot is playing, from the song-request site of the 点歌 page.
//
// The site is a tsmusicbot (github.com/ZHANGTIANYAO1/teamspeak-music-bot): it
// pushes its state over a WebSocket and takes orders as POST requests. We come
// as a guest, as anybody does who opens the site without an account, so no
// password is ever needed here. What a guest may do is the site's decision.
import net from "node:net";
import { createHash } from "node:crypto";
import WebSocket from "ws";
import { imageType } from "./file-store.mjs";

const TIMEOUT_MS = 12_000;
const RETRY_MS = [3_000, 10_000, 30_000, 120_000, 300_000];
const NO_GUESTS_RETRY_MS = 10 * 60_000;
const PING_MS = 30_000;
/** The site says where a song is only when something happens: ask now and then. */
const RESYNC_MS = 12_000;
const AFTER_CHANGE_MS = 700; // the first answer after a change may be from before the sound runs
const MAX_QUEUE = 200;
const MAX_LYRICS = 30;
const MAX_COVERS = 40; // pictures kept in memory
const MAX_COVER_KEYS = 2000;
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const MODES = ["seq", "loop", "random", "rloop"];
const NOTHING = Object.freeze({ pause: false, next: false, prev: false, seek: false, volume: false, mode: false });

const text = (value, max = 200) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const number = (value, otherwise = 0) => (Number.isFinite(Number(value)) ? Number(value) : otherwise);

/** What the answer of /api/session/me allows. */
export function rightsOf(me) {
  if (me?.role === "admin") return Object.fromEntries(Object.keys(NOTHING).map((key) => [key, true]));
  if (me?.role === "guest") {
    const g = me.guest ?? {};
    return { ...NOTHING, pause: Boolean(g.transport), seek: Boolean(g.transport), volume: Boolean(g.transport), next: Boolean(g.skip), mode: Boolean(g.playMode) };
  }
  const all = Boolean(me?.capabilities?.includes?.("player.control"));
  return Object.fromEntries(Object.keys(NOTHING).map((key) => [key, all]));
}

/** NetEase and QQ keep every size of a cover: a small one is enough here. */
export function coverAddress(raw, origin) {
  let url;
  try { url = new URL(raw, origin); } catch { return ""; }
  if (!/^https?:$/.test(url.protocol)) return "";
  if (/(^|\.)music\.126\.net$/.test(url.hostname) && !url.searchParams.has("param")) url.searchParams.set("param", "500y500");
  // Another machine at home is none of the site's business.
  const local = net.isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0 || url.hostname === "localhost";
  if (local && url.hostname !== new URL(origin).hostname) return "";
  return url.href;
}

export class SongSite {
  #cookies = new Map();
  #generation = 0;
  #socket = null;
  #retry = null;
  #ping = null;
  #resync = null;
  #attempt = 0;
  #covers = new Map(); // key -> { url, data?, type?, job? }
  #lyrics = new Map(); // song -> promise of the lines

  constructor({ onChange = () => {}, onLog = () => {} } = {}) {
    this.onChange = onChange;
    this.onLog = onLog;
    this.origin = "";
    this.phase = "off"; // "off" | "connecting" | "on" | "guests" (it takes no guests) | "none" (no such site)
    this.bots = new Map(); // id -> what the page sees of a bot
    this.can = { ...NOTHING };
  }

  /** Follow the site at this address, or nothing for "". */
  open(address) {
    let origin = "";
    try { if (address) origin = new URL(address).origin; } catch { /* no address */ }
    if (origin === this.origin) return;
    this.close();
    if (!origin) return;
    this.origin = origin;
    this.#connect();
  }

  close() {
    this.#generation += 1;
    clearTimeout(this.#retry);
    clearInterval(this.#resync);
    this.#attempt = 0;
    this.#cookies.clear();
    this.#dropSocket();
    this.#covers.clear();
    this.#lyrics.clear();
    this.origin = "";
    this.bots.clear();
    this.can = { ...NOTHING };
    this.#set("off");
  }

  /** Whether any bot has a song now, playing or waiting. */
  get sounds() {
    return [...this.bots.values()].some((bot) => bot.song);
  }

  state() {
    return { phase: this.phase, can: { ...this.can }, bots: [...this.bots.values()] };
  }

  /* ---------------- connection ---------------- */

  #set(phase) {
    this.phase = phase;
    this.onChange();
  }

  async #connect() {
    const generation = ++this.#generation;
    const gone = () => generation !== this.#generation;
    clearTimeout(this.#retry);
    if (this.phase !== "on") this.#set("connecting");
    try {
      const me = await this.#enter();
      if (gone()) return;
      if (!me) {
        this.#set("guests");
        if (this.#attempt === 0) this.onLog("点歌站没有开游客模式，所以这里看不到正在放的歌");
        this.#attempt += 1;
        this.#later(NO_GUESTS_RETRY_MS);
        return;
      }
      this.can = rightsOf(me);
      this.#listen(generation);
    } catch (error) {
      if (gone()) return;
      if (error.notThisSite) {
        this.#set("none");
        this.#later(NO_GUESTS_RETRY_MS);
        return;
      }
      this.#lost();
    }
  }

  /** Our session there; a guest's when there is none. Null when the site takes no guests. */
  async #enter() {
    if (this.#cookies.size) {
      const me = await this.#ask("/api/session/me").catch((error) => { if (error.status === 401) return null; throw error; });
      if (me) return me;
      this.#cookies.clear();
    }
    const site = await this.#ask("/api/session/needs-setup");
    if (typeof site?.needsSetup !== "boolean") throw Object.assign(new Error("不是点歌机器人的网站"), { notThisSite: true });
    if (site.guestAllowed === false) return null;
    try {
      await this.#ask("/api/session/guest", {});
    } catch (error) {
      if (error.status === 403 || error.status === 404) return null; // an older version has no guests at all
      throw error;
    }
    return this.#ask("/api/session/me");
  }

  #listen(generation) {
    const socket = new WebSocket(`${this.origin.replace(/^http/, "ws")}/ws`, { headers: { Cookie: this.#cookieLine() }, origin: this.origin, handshakeTimeout: TIMEOUT_MS, perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });
    this.#dropSocket();
    this.#socket = socket;
    let alive = true;
    socket.on("message", (data) => {
      if (socket !== this.#socket) return;
      alive = true;
      let message;
      try { message = JSON.parse(String(data)); } catch { return; }
      this.#take(message);
    });
    socket.on("pong", () => { alive = true; });
    socket.on("error", () => { /* close follows */ });
    socket.on("close", () => {
      if (socket !== this.#socket || generation !== this.#generation) return;
      this.#dropSocket();
      this.#lost();
    });
    this.#ping = setInterval(() => {
      if (!alive) return void socket.terminate();
      alive = false;
      try { socket.ping(); } catch { /* closing */ }
    }, PING_MS);
    this.#ping.unref?.();
    clearInterval(this.#resync);
    this.#resync = setInterval(() => { for (const bot of this.bots.values()) if (bot.playing) this.#locate(bot.id); }, RESYNC_MS);
    this.#resync.unref?.();
  }

  #dropSocket() {
    clearInterval(this.#ping);
    const socket = this.#socket;
    this.#socket = null;
    if (!socket) return;
    socket.on("error", () => {}); // cut off while still connecting
    socket.terminate();
  }

  #lost() {
    clearInterval(this.#resync);
    if (this.#attempt > 1) this.bots.clear(); // a short gap is not worth showing
    this.#set("connecting");
    this.#later(RETRY_MS[Math.min(this.#attempt, RETRY_MS.length - 1)]);
    this.#attempt += 1;
  }

  #later(ms) {
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => this.#connect(), ms);
    this.#retry.unref?.();
  }

  /* ---------------- requests ---------------- */

  #cookieLine() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async #ask(path, body = undefined) {
    const res = await fetch(`${this.origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      // The site takes orders only from its own pages: it looks at the origin.
      headers: { Accept: "application/json", Origin: this.origin, ...(this.#cookies.size ? { Cookie: this.#cookieLine() } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    for (const line of res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")].filter(Boolean)) {
      const [, name, value] = /^\s*([^=;\s]+)=([^;]*)/.exec(line) ?? [];
      if (name && value) this.#cookies.set(name, value);
      else if (name) this.#cookies.delete(name);
    }
    const answer = await res.json().catch(() => null);
    if (!res.ok || answer === null) {
      const notThisSite = answer === null && (res.status === 404 || res.ok || res.status < 400);
      throw Object.assign(new Error(text(answer?.error) || `点歌站返回 ${res.status}`), { status: res.status, notThisSite });
    }
    return answer;
  }

  /* ---------------- what it says ---------------- */

  #take(message) {
    if (message.type === "init" && Array.isArray(message.bots)) {
      this.#attempt = 0;
      const known = new Set(message.bots.map((bot) => bot?.id));
      for (const id of this.bots.keys()) if (!known.has(id)) this.bots.delete(id);
      for (const status of message.bots) this.#put(status);
      this.#set("on");
      for (const bot of this.bots.values()) this.#fill(bot.id);
    } else if (message.type === "botRemoved") {
      this.bots.delete(message.botId);
      this.onChange();
    } else if (message.status) {
      const before = this.bots.get(message.botId)?.song?.key;
      const bot = this.#put(message.status, message.queue);
      this.onChange();
      if (bot?.playing && bot.song?.key !== before) setTimeout(() => this.#locate(bot.id), AFTER_CHANGE_MS).unref?.();
    }
  }

  #song(raw) {
    if (!raw?.id && !raw?.name) return null;
    const platform = text(raw.platform, 20);
    const id = text(raw.id, 300);
    return {
      key: `${platform}:${id}`, id, platform,
      name: text(raw.name), artist: text(raw.artist), album: text(raw.album), by: text(raw.requestedBy, 60),
      duration: Math.max(0, number(raw.duration)), cover: this.#cover(raw.coverUrl),
    };
  }

  #put(status, queue = null) {
    const id = text(status?.id, 100);
    if (!id) return null;
    const song = this.#song(status.currentSong);
    const before = this.bots.get(id);
    const bot = {
      id,
      name: text(status.name, 80),
      connected: Boolean(status.connected),
      playing: Boolean(status.playing) && !status.paused,
      paused: Boolean(status.paused),
      song,
      // A song may be played only in part (30 s to try it).
      duration: song ? Math.max(0, number(status.effectiveDuration) || song.duration) : 0,
      elapsed: Math.max(0, number(status.elapsed)),
      at: Date.now(),
      volume: Math.min(100, Math.max(0, number(status.volume, 100))),
      mode: MODES.includes(status.playMode) ? status.playMode : "seq",
      queue: Array.isArray(queue) ? queue.slice(0, MAX_QUEUE).map((raw) => this.#song(raw)).filter(Boolean) : before?.queue ?? [],
    };
    this.bots.set(id, bot);
    return bot;
  }

  /** The list of songs comes only with changes: ask for it at the start. */
  async #fill(id) {
    try {
      const { queue, status } = await this.#ask(`/api/player/${encodeURIComponent(id)}/queue`);
      if (!this.bots.has(id) || !status) return;
      this.#put(status, queue);
      this.onChange();
    } catch { /* it comes with the next change */ }
  }

  /** Where in the song it really is. */
  async #locate(id) {
    try {
      const asked = Date.now();
      const { elapsed } = await this.#ask(`/api/player/${encodeURIComponent(id)}/elapsed`);
      const bot = this.bots.get(id);
      if (!bot || !Number.isFinite(elapsed) || bot.at > asked) return; // something newer came meanwhile
      const at = asked + (Date.now() - asked) / 2;
      const off = Math.abs(elapsed - (bot.elapsed + (bot.playing ? (at - bot.at) / 1000 : 0)));
      this.bots.set(id, { ...bot, elapsed, at });
      if (off > 0.15) this.onChange();
    } catch { /* later */ }
  }

  /* ---------------- orders ---------------- */

  async order(id, what, value) {
    const bot = this.bots.get(String(id));
    if (!bot) throw new Error("点歌机器人不在线");
    if (!Object.hasOwn(NOTHING, what)) throw new Error("没有这个操作");
    const at = `/api/player/${encodeURIComponent(bot.id)}`;
    const calls = {
      pause: () => this.#ask(`${at}/${value ? "pause" : "resume"}`, {}),
      next: () => this.#ask(`${at}/next`, {}),
      prev: () => this.#ask(`${at}/prev`, {}),
      seek: () => this.#ask(`${at}/seek`, { position: Math.max(0, number(value)) }),
      volume: () => this.#ask(`${at}/volume`, { volume: Math.min(100, Math.max(0, Math.round(number(value)))) }),
      mode: () => this.#ask(`${at}/mode`, { mode: MODES.includes(value) ? value : "seq" }),
    };
    try {
      await calls[what]();
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        this.#ask("/api/session/me").then((me) => { this.can = rightsOf(me); this.onChange(); }).catch(() => {});
        throw new Error("点歌站现在不让游客这样做");
      }
      throw error.name === "TimeoutError" ? new Error("点歌站没有回应") : error;
    }
    if (what === "seek") {
      this.bots.set(bot.id, { ...this.bots.get(bot.id), elapsed: Math.max(0, number(value)), at: Date.now() });
      this.onChange();
      setTimeout(() => this.#locate(bot.id), AFTER_CHANGE_MS).unref?.(); // it starts again from there
    }
  }

  /** Lines of { time, text, translation }, for a song that is or was in a list. */
  lyrics(key) {
    const known = this.#lyrics.get(key);
    if (known) return known;
    const at = String(key).indexOf(":");
    const platform = String(key).slice(0, at);
    const id = String(key).slice(at + 1);
    if (at < 1 || !id || !this.origin) return Promise.resolve([]);
    const job = this.#ask(`/api/music/lyrics/${encodeURIComponent(id)}?platform=${encodeURIComponent(platform)}`).then(({ lyrics }) => (Array.isArray(lyrics) ? lyrics : [])
      .map((line) => ({ time: number(line?.time, -1), text: text(line?.text), translation: text(line?.translation) }))
      .filter((line) => line.time >= 0).sort((a, b) => a.time - b.time).slice(0, 600));
    this.#lyrics.set(key, job);
    job.catch(() => this.#lyrics.delete(key));
    if (this.#lyrics.size > MAX_LYRICS) this.#lyrics.delete(this.#lyrics.keys().next().value);
    return job;
  }

  /* ---------------- covers ---------------- */

  /** The page may load pictures only from us: it gets a key, and asks for it below. */
  #cover(raw) {
    const url = raw ? coverAddress(String(raw), this.origin) : "";
    if (!url) return "";
    const key = createHash("sha256").update(url).digest("hex").slice(0, 24);
    if (!this.#covers.has(key)) this.#covers.set(key, { url });
    if (this.#covers.size > MAX_COVER_KEYS) this.#covers.delete(this.#covers.keys().next().value);
    return key;
  }

  async cover(key) {
    const entry = this.#covers.get(key);
    if (!entry) return null;
    entry.used = Date.now();
    entry.job ??= this.#fetchCover(entry.url).catch((error) => { entry.job = null; throw error; });
    const picture = await entry.job;
    const loaded = [...this.#covers.values()].filter((c) => c.job).sort((a, b) => (a.used ?? 0) - (b.used ?? 0));
    for (const old of loaded.slice(0, Math.max(0, loaded.length - MAX_COVERS))) old.job = null;
    return picture;
  }

  async #fetchCover(url) {
    const own = new URL(url).origin === this.origin;
    const res = await fetch(url, { headers: own && this.#cookies.size ? { Cookie: this.#cookieLine() } : {}, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`封面取不到（${res.status}）`);
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_COVER_BYTES) throw new Error("封面太大");
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    const type = imageType(data);
    if (!type) throw new Error("封面不是图片");
    return { data, type };
  }
}
