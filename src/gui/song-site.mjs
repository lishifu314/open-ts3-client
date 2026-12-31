// Song requests without the site's own page: what the bot plays, its list,
// searching, and orders. The site is a tsmusicbot
// (github.com/ZHANGTIANYAO1/teamspeak-music-bot) behind a page that asks for a
// password (POST /login), with a few routes of its own under /site.
//
// The page never talks to the site itself: it could neither send its cookies
// nor show its covers. It is asked only while somebody looks at the list: every
// few seconds for the song, which is little, and for the whole list, which can
// be much, only when it has changed. The password is not kept, only the
// cookie that it buys.
import net from "node:net";
import { createHash } from "node:crypto";
import { imageType } from "./file-store.mjs";
import { messagesFor, readAnswer, readPicks } from "./song-ai.mjs";
import { followLink, readShared, sameSong } from "./song-links.mjs";
import { parseLyrics } from "./song-lyrics.mjs";
import { addWords, guessWords, openKrc, readWords } from "./song-words.mjs";

const TIMEOUT_MS = 15_000;
const SEARCH_TIMEOUT_MS = 30_000; // YouTube takes its time
const POLL_MS = 2500;
const IDLE_POLL_MS = 6000; // nothing plays
const LIST_MS = 20_000; // the list may be in another order and as long as before
const RETRY_MS = [3000, 6000, 15_000, 30_000];
const FAR_MS = [4000, 20_000, 60_000]; // nobody looks at the page, only the phone shows the song: at the soonest, at the latest, and while nothing plays
const WATCH_MS = 40_000; // the page says again and again that somebody looks
const AFTER_ORDER_MS = 350;
const MAX_QUEUE = 500;
const MAX_SONGS = 5000; // that can still be asked for, as the site gave them
const MAX_LIST = 200; // songs in one list of the site
const MAX_IMPORT = 1000;
const BETWEEN_MS = 70; // when many songs are asked for one after the other
const BETWEEN_SEARCHES_MS = 350;
const BETWEEN_YOUTUBE_MS = 1200; // it turns away who asks too fast
const MAX_LYRICS = 30;
const MAX_COVERS = 80; // pictures kept in memory
const MAX_COVER_KEYS = 2000;
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const MODES = ["seq", "loop", "random", "rloop"];
export const PAGE = 20; // results at a time
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Where songs come from, in the order of the site. */
export const SOURCES = [["netease", "网易云"], ["qq", "QQ 音乐"], ["kugou", "酷狗"], ["bilibili", "哔哩哔哩"], ["youtube", "YouTube"], ["local", "本地"], ["spotify", "Spotify"]];
const sourceName = (id) => SOURCES.find(([key]) => key === id)?.[1] ?? id;

const text = (value, max = 200) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const number = (value, otherwise = 0) => (value !== null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : otherwise);
const mistake = (message, more) => Object.assign(new Error(message), more);

/** Any size of answer that lists where songs come from: names, or objects with one. */
export function readSources(answer) {
  const list = Array.isArray(answer) ? answer : answer?.enabled ?? answer?.providers ?? answer?.platforms ?? answer?.sources ?? answer?.data;
  const entries = Array.isArray(list) ? list : list && typeof list === "object" ? Object.entries(list).map(([id, v]) => (v && typeof v === "object" ? { id, ...v } : { id, enabled: v !== false })) : [];
  const found = entries.map((x) => (typeof x === "string" ? { id: x } : x))
    .filter((x) => x && x.enabled !== false && x.available !== false)
    .map((x) => {
      const id = text(x.platform ?? x.id ?? x.key ?? x.value ?? x.name, 20).toLowerCase();
      return { id, name: SOURCES.some(([key]) => key === id) ? sourceName(id) : text(x.label ?? x.title ?? x.name ?? id, 20) };
    }).filter((x) => /^[a-z0-9_-]{2,20}$/.test(x.id));
  const seen = new Set();
  return found.filter((x) => !seen.has(x.id) && seen.add(x.id));
}

/** NetEase keeps every size of a cover: a small one is enough here. */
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

/** What others say about a lyric. */
async function askFor(url, referer = "") {
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", ...(referer ? { Referer: referer } : {}) }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`逐字歌词取不到（${res.status}）`);
  return res.json();
}
/** What the site wants back when a song is asked for: its own fields, as it gave them. */
const bare = (raw) => Object.fromEntries(["id", "name", "artist", "album", "duration", "coverUrl", "platform", "bvid", "cid", "mid", "mediaId", "hash", "albumId", "vip", "m"].filter((key) => raw[key] !== undefined && raw[key] !== null).map((key) => [key, raw[key]]));

/** Those that the bot counts as nobody in particular. */
const NOBODY = /^(游客|访客|guest|serveradmin)$/i;
/** The site keeps a number with each name, for its colour. Any will do, but always the same. */
const colourOf = (name) => [...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 0) % 6;

export class SongSite {
  #cookies = new Map();
  #bot = "";
  #timer = null;
  #watched = 0; // until when somebody looks
  #following = false; // the phone shows the song outside of the app: src/gui/now-playing.mjs
  #polling = false;
  #failures = 0;
  #entering = null;
  #songs = new Map(); // key -> as the site gave it
  #covers = new Map(); // key -> { url, job?, used? }
  #lyrics = new Map(); // song -> promise of the lines
  #words = new Map(); // the same with the time of each word, or null
  wordsFrom = { netease: "https://music.163.com", kugou: "https://lyrics.kugou.com" }; // who writes them down
  #generation = 0;
  #light = true; // whether it can tell the song without the whole list
  #listed = { key: "", at: 0, queue: [] }; // the list as it was given last

  /** `saved`: { origin, cookies, bot } from the last time; `save` takes the same; `names()`: who is on our server; `me()`: our own name there. */
  constructor({ saved = null, save = () => {}, onChange = () => {}, names = () => [], me = () => "" } = {}) {
    Object.assign(this, { saved, save, onChange, names, me, origin: "" });
    this.#reset();
  }

  #reset() {
    this.phase = "off"; // "off" | "connecting" | "password" | "bot" (which one?) | "on" | "error"
    this.message = "";
    this.player = null;
    this.sources = SOURCES.slice(0, 5).map(([id, name]) => ({ id, name }));
    this.user = { role: "", name: "", free: false }; // who we are there; free: may do what guests may not
    this.finished = null; // { at, words, failed }: what became of the last one
    this.job = null; // something with many songs: { what, name, done, total, missed }
    this.source = "netease";
    this.#light = true;
    this.#listed = { key: "", at: 0, queue: [] };
  }

  /** The site at this address, or none for "". */
  open(address) {
    let origin = "";
    try { if (address) origin = new URL(address).origin; } catch { /* no address */ }
    if (origin === this.origin) return;
    this.close();
    this.origin = origin;
    if (!origin) return;
    if (this.saved?.origin === origin) {
      this.#cookies = new Map(Object.entries(this.saved.cookies ?? {}));
      this.#bot = this.saved.bot ?? "";
    }
    this.onChange();
    if (this.#following) this.#poll(1);
  }

  close() {
    this.#generation += 1;
    clearTimeout(this.#timer);
    this.#watched = 0;
    this.#failures = 0;
    this.#entering = null;
    this.#about = null;
    this.#cookies.clear();
    this.#bot = "";
    for (const map of [this.#songs, this.#covers, this.#lyrics, this.#words]) map.clear();
    this.origin = "";
    this.#reset();
    this.onChange();
  }

  state() {
    return { phase: this.phase, message: this.message, player: this.player, sources: this.sources, source: this.source, user: this.user, job: this.job, finished: this.finished };
  }

  #set(phase, message = "") {
    if (this.phase === phase && this.message === message) return;
    Object.assign(this, { phase, message });
    this.onChange();
  }

  /** Somebody looks at the page, or no longer does. */
  watch(on) {
    const before = this.#watched > Date.now();
    this.#watched = on && this.origin ? Date.now() + WATCH_MS : 0;
    if (!on) { clearTimeout(this.#timer); if (this.#following) this.#later(); return; }
    if (!before && this.origin && this.phase !== "password" && this.phase !== "bot") this.#poll();
  }

  /** Whether the song is shown somewhere outside of the page. */
  follow(on) {
    if (this.#following === on) return;
    this.#following = on;
    if (this.#watched > Date.now()) return;
    clearTimeout(this.#timer);
    if (on && this.origin && this.phase !== "password" && this.phase !== "bot") this.#poll(1);
  }

  /** The bot has another nickname: most likely another song. */
  nudge() { if (this.#following && this.#watched <= Date.now() && ["on", "error"].includes(this.phase)) this.#poll(800); }

  /** The next look when nobody is at the page: when the song should be over. */
  #later(times = 1) {
    if (!this.origin || this.phase === "password" || this.phase === "bot") return;
    const { playing, song, duration = 0, elapsed = 0, at = 0 } = this.player ?? {};
    const [soonest, latest, idle] = FAR_MS;
    const left = (duration - elapsed) * 1000 - (Date.now() - at) + 1500;
    this.#poll((!song || !playing ? idle : Math.min(latest, Math.max(soonest, duration ? left : latest))) * times);
  }

  /* ---------------- getting in ---------------- */

  #keep() {
    this.saved = { origin: this.origin, cookies: Object.fromEntries(this.#cookies), bot: this.#bot };
    this.save(this.saved);
  }

  /** With the password of the site. What it gives back is kept, the password is not. */
  async login(password) {
    if (!this.origin) throw new Error("先填点歌站的网址");
    if (!password) throw new Error("口令没填");
    const res = await this.#send("/login", { method: "POST", form: { password: String(password).slice(0, 300) } });
    await res.arrayBuffer().catch(() => {});
    if (res.status === 429) throw new Error("试得太多了，过一会儿再来");
    if (!this.#cookies.has("site_auth") && (res.status === 401 || res.status === 403 || res.status === 200 || res.status === 302 || res.status === 303)) throw new Error("口令不对");
    if (!this.#cookies.has("site_auth")) throw new Error(`点歌站返回 ${res.status}`);
    await this.#entered("口令不对");
  }

  /** The cookies of the site's own page on this phone: who is in there need not type the password again. */
  async borrow(line) {
    const found = String(line ?? "").split(";").map((part) => /^\s*([\w.-]{1,60})=([^\s;,]{1,2000})\s*$/.exec(part)).filter(Boolean);
    if (!found.some(([, name]) => name === "site_auth")) return false;
    const before = this.#cookies;
    // Not its session with the bot: ours is another one, and ending one would end both.
    this.#cookies = new Map(found.filter(([, name]) => name === "site_auth").map(([, name, value]) => [name, value]));
    try { await this.#entered(); return true; } catch (error) {
      if (error.password) { this.#cookies = before; return false; }
      throw error;
    }
  }

  async #entered(otherwise = "") {
    try {
      await this.#enter();
    } catch (error) {
      if (error.password && otherwise) throw new Error(otherwise);
      if (error.whichBot) return;
      throw error;
    }
    this.#keep();
    this.#failures = 0;
    this.#watched = Date.now() + WATCH_MS;
    this.#poll();
  }

  logout() {
    this.#cookies.clear();
    this.player = null;
    this.#keep();
    clearTimeout(this.#timer);
    this.#set("password");
  }

  /** By hand, when it cannot be found out. */
  async useBot(id) {
    const found = ID.exec(String(id ?? ""));
    if (!found) throw new Error("编号不对。它像这样：0a1b2c3d-1111-4222-…");
    this.#bot = found[0].toLowerCase();
    await this.#entered();
  }

  /** A session with the bot, a guest's if there is none yet, and which bot it is. One at a time. */
  #enter(ended = false) {
    this.#entering ??= (async () => {
      const session = [...this.#cookies.keys()].some((name) => name !== "site_auth");
      if (ended || !session || !await this.#whoami()) {
        await this.#ask("/api/session/guest", { body: {}, again: false }).catch((error) => {
          if (error.password || !error.status) throw error;
          if (error.status === 403) throw new Error("点歌站没有开访客，要用账号登录");
          // Some take orders without a session.
        });
        await this.#whoami();
      }
      if (!this.#bot) this.#bot = await this.#findBot();
    })().finally(() => { this.#entering = null; });
    return this.#entering;
  }

  /** Who we are there. False when the session has ended. */
  async #whoami() {
    const me = await this.#ask("/api/session/me", { again: false }).catch((error) => { if (error.password || error.network) throw error; return null; });
    if (!me?.role) return false;
    const user = { role: text(me.role, 20), name: text(me.username, 40), free: me.role === "admin" || Boolean(me.capabilities?.includes?.("player.control")) };
    if (JSON.stringify(user) !== JSON.stringify(this.user)) { this.user = user; this.onChange(); }
    return true;
  }

  /** With an account of the bot's own web page: an administrator, or someone who was given one. */
  async signIn(name, password) {
    if (!name || !password) throw new Error("用户名和密码都要填");
    const res = await this.#send("/api/session/login", { method: "POST", body: { username: String(name).trim(), password: String(password) } });
    const answer = await res.json().catch(() => null);
    if (res.status === 401 && text(answer?.error) === "未登录") { this.#set("password"); throw new Error("先填点歌站的口令"); }
    if (res.status === 401 || res.status === 400) throw new Error("用户名或密码不对");
    if (res.status === 429) throw new Error("试得太多了，过一会儿再来");
    if (!res.ok) throw new Error(`点歌站返回 ${res.status}`);
    await this.#whoami();
    if (!this.user.role || this.user.role === "guest") throw new Error("账号是对的，但点歌站还是把我们当访客，要看看网站的代理是不是换掉了登录");
    this.#keep();
    return { user: this.user };
  }

  async signOut() {
    await this.#ask("/api/session/logout", { body: {}, again: false }).catch(() => {});
    await this.#enter(true);
    this.#keep();
  }

  /** What an administrator can change: what guests may do, and what the bot does by itself. */
  async rules() {
    const [settings, profile] = await Promise.all([this.#ask("/api/bot/settings"), this.#ask(this.#at("/profile")).catch(() => ({}))]);
    const switches = (from) => Object.fromEntries(Object.entries(from ?? {}).filter(([key, value]) => /^\w{2,40}$/.test(key) && typeof value === "boolean"));
    return { guests: switches(settings.guestMode?.permissions), pauseWhenEmpty: settings.autoPauseOnEmpty === true, profile: switches(profile) };
  }

  async setRule(part, key, on) {
    if (!/^\w{2,40}$/.test(key)) throw new Error("没有这一项");
    if (part === "guests") await this.#ask("/api/bot/settings", { body: { guestMode: { permissions: { [key]: Boolean(on) } } } });
    else if (part === "pauseWhenEmpty") await this.#ask("/api/bot/settings", { body: { autoPauseOnEmpty: Boolean(on) } });
    else if (part === "profile") await this.#ask(this.#at("/profile"), { method: "PUT", body: { [key]: Boolean(on) } });
    else throw new Error("没有这一项");
  }

  /** The bots that the site has; or the one that its page speaks of. */
  async #findBot() {
    const answer = await this.#ask("/api/bot", { again: false }).catch((error) => { if (error.password) throw error; return null; });
    const bots = (Array.isArray(answer) ? answer : Array.isArray(answer?.bots) ? answer.bots : []).filter((bot) => ID.test(bot?.id));
    if (bots.length) {
      const here = this.names().map((name) => name.toLowerCase());
      const isHere = (bot) => Boolean(bot.name) && here.some((name) => name.includes(String(bot.name).toLowerCase()));
      return (bots.find(isHere) ?? bots.find((bot) => bot.connected) ?? bots[0]).id;
    }
    const read = async (path) => { const res = await this.#send(path); return res.ok ? (await res.text()).slice(0, 3_000_000) : ""; };
    const page = await read("/").catch(() => "");
    const scripts = [...page.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => { try { return new URL(m[1], `${this.origin}/`); } catch { return null; } }).filter((url) => url?.origin === this.origin).slice(0, 6);
    for (const source of [page, ...await Promise.all(scripts.map((url) => read(url.pathname + url.search).catch(() => "")))]) {
      // Best where it says so; otherwise the only one there is.
      const named = /(?:\/api\/player\/|\bbot(?:_?id)?["']?\s*[:=]\s*["'`])([0-9a-f-]{36})/i.exec(source)?.[1] ?? ID.exec(source)?.[0];
      if (named && ID.test(named)) return named.toLowerCase();
    }
    this.#set("bot");
    throw mistake("不知道是哪一个点歌机器人", { whichBot: true });
  }

  /* ---------------- requests ---------------- */

  async #send(path, { method = "GET", body, form, timeout = TIMEOUT_MS } = {}) {
    const generation = this.#generation;
    let res;
    try {
      res = await fetch(`${this.origin}${path}`, {
        method,
        // It takes orders only from its own pages: it looks at the origin.
        headers: {
          Accept: "application/json, text/html;q=0.8, */*;q=0.5", Origin: this.origin, Referer: `${this.origin}/`,
          ...(this.#cookies.size ? { Cookie: [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
          ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: form ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      throw mistake(error.name === "TimeoutError" ? "点歌站没有回应" : "连不上点歌站", { network: true });
    }
    if (generation !== this.#generation) throw mistake("换了点歌站", { gone: true });
    for (const line of res.headers.getSetCookie?.() ?? String(res.headers.get("set-cookie") ?? "").split(/,(?=\s*[\w.-]+=)/)) {
      const [, name, value] = /^\s*([^=;\s]+)=([^;]*)/.exec(line) ?? [];
      if (name && value) this.#cookies.set(name, value);
      else if (name) this.#cookies.delete(name);
    }
    return res;
  }

  async #ask(path, { method, body, timeout, again = true } = {}) {
    const res = await this.#send(path, { method: method ?? (body === undefined ? "GET" : "POST"), body, timeout });
    const raw = await res.text();
    let answer = null;
    try { answer = raw ? JSON.parse(raw) : {}; } catch { /* a page */ }
    if (res.status === 401 || (res.status >= 300 && res.status < 400 && /login/i.test(res.headers.get("location") ?? ""))) {
      const says = text(answer?.error);
      // "未登录" is the site's own door; the bot behind it says "unauthenticated".
      if (says === "unauthenticated" && again) {
        await this.#enter(true);
        return this.#ask(path, { method, body, timeout, again: false });
      }
      if (says !== "unauthenticated") {
        clearTimeout(this.#timer);
        this.#set("password");
        throw mistake("点歌站要口令", { password: true, status: 401 });
      }
    }
    if (!res.ok || answer === null) {
      const says = text(answer?.error ?? answer?.message);
      const words = res.status === 403 ? (this.user.role === "guest" || !this.user.role ? "点歌站不让访客这样做" : "这个账号没有这个权限") : res.status === 429 ? "点得太快了，等一下" : says || `点歌站返回 ${res.status}`;
      throw mistake(words, { status: res.status });
    }
    return answer;
  }

  #at(path) { return `/api/player/${encodeURIComponent(this.#bot)}${path}`; }

  /* ---------------- what it plays ---------------- */

  #poll(soon = 0) {
    clearTimeout(this.#timer);
    if (soon) { this.#timer = setTimeout(() => this.#poll(), soon); this.#timer.unref?.(); return; }
    this.#look();
  }

  async #look() {
    if (this.#polling || !this.origin) return;
    const generation = this.#generation;
    this.#polling = true;
    let next = POLL_MS;
    try {
      if (!this.#bot) { if (this.phase !== "on") this.#set("connecting"); await this.#enter(); this.#keep(); }
      let asked = Date.now();
      let status = await this.#glance();
      let at = (asked + Date.now()) / 2;
      const { currentSong: song, queueSize } = status ?? {};
      const key = JSON.stringify([song?.platform, song?.id, song?.url, queueSize]);
      if (!status || key !== this.#listed.key || Date.now() - this.#listed.at > LIST_MS) {
        asked = Date.now();
        const answer = await this.#ask(this.#at("/queue"));
        status = answer.status ?? answer;
        at = (asked + Date.now()) / 2;
        const { currentSong: playing } = status;
        this.#listed = { key: JSON.stringify([playing?.platform, playing?.id, playing?.url, status.queueSize]), at: Date.now(), queue: Array.isArray(answer.queue) ? answer.queue : Array.isArray(answer.queue?.songs) ? answer.queue.songs : [] };
      }
      let elapsed = number(status.elapsed, NaN);
      if (!Number.isFinite(elapsed) && status.currentSong) {
        const from = Date.now();
        elapsed = number((await this.#ask(this.#at("/elapsed"))).elapsed);
        at = (from + Date.now()) / 2;
      }
      if (generation !== this.#generation) return;
      this.#take(status, elapsed || 0, at);
      this.#failures = 0;
      if (!this.#about) this.#about = this.#lookAround(); // once
      if (!this.player?.song) next = IDLE_POLL_MS;
    } catch (error) {
      if (generation !== this.#generation || error.gone) return;
      if (error.password || error.whichBot) return;
      if (error.status === 404) { this.#bot = ""; } // that bot is gone: look for it again
      next = RETRY_MS[Math.min(this.#failures, RETRY_MS.length - 1)];
      this.#failures += 1;
      if (this.#failures > 1 || !this.player) this.#set("error", error.message);
    } finally {
      this.#polling = false;
    }
    if (this.#watched > Date.now()) this.#poll(next); else if (this.#following) this.#later(this.#failures ? 3 : 1);
  }

  /** The song without the list, as the site's list of bots has it. Null when it does not say. */
  async #glance() {
    if (!this.#light || !this.player) return null;
    const answer = await this.#ask("/api/bot").catch((error) => { if (error.status && !error.password) return null; throw error; });
    const status = (Array.isArray(answer?.bots) ? answer.bots : []).find((bot) => bot?.id === this.#bot);
    if (!status || !("currentSong" in status) || !Number.isFinite(status.queueSize)) { this.#light = false; return null; }
    return status;
  }

  #about = null;
  /** Where one can search, and where the site does so by itself. */
  async #lookAround() {
    if (!this.user.role) await this.#whoami().catch(() => {});
    const [sources, chosen] = await Promise.all([this.#ask("/api/music/providers").catch(() => null), this.#ask("/site/source").catch(() => null)]);
    const found = readSources(sources);
    if (found.length) this.sources = found;
    const source = text(chosen?.src ?? chosen?.source ?? chosen?.platform ?? sources?.default, 20).toLowerCase();
    if (this.sources.some((x) => x.id === source)) this.source = source;
    this.onChange();
  }

  /** Keeps what the site said, for asking for it, and gives the page what it shows. */
  #song(raw) {
    if (!raw || typeof raw !== "object" || (!raw.id && !raw.name)) return null;
    const platform = text(raw.platform, 20) || "netease";
    const id = text(raw.id, 300);
    const key = `${platform}:${id}`;
    this.#songs.delete(key);
    this.#songs.set(key, bare({ ...raw, platform }));
    if (this.#songs.size > MAX_SONGS) this.#songs.delete(this.#songs.keys().next().value);
    return {
      key, from: sourceName(platform),
      // `m`: what the site found out about a song whose own labels are bad.
      name: text(raw.m?.n) || text(raw.name) || "没有名字", artist: (text(raw.m?.a) || text(raw.artist)).replaceAll(" / ", "、"), album: text(raw.album),
      by: text(raw.orderedBy?.n, 60) || (NOBODY.test(text(raw.requestedBy)) ? "" : text(raw.requestedBy, 60)),
      duration: Math.max(0, Math.round(number(raw.duration))), cover: this.#cover(raw.coverUrl ?? raw.cover),
    };
  }

  #take(status, elapsed, at) {
    const raw = this.#listed.queue.slice(0, MAX_QUEUE);
    const queue = raw.map((song) => this.#song(song)).filter(Boolean);
    const song = this.#song(status.currentSong);
    const before = this.player;
    // It gives no number. The same song may be there twice, but only one has the address that plays now.
    let index = -1;
    if (song) {
      const places = queue.flatMap((x, i) => (x.key === song.key ? [i] : []));
      index = places.find((i) => raw[i].url && raw[i].url === status.currentSong.url) ?? places.find((i) => i >= (before?.index ?? 0)) ?? places[0] ?? -1;
    }
    const player = {
      connected: status.connected !== false, playing: Boolean(song) && Boolean(status.playing) && !status.paused, song, index, queue,
      duration: song ? Math.max(0, number(status.effectiveDuration) || song.duration) : 0,
      elapsed: Math.max(0, elapsed), at,
      volume: Math.round(Math.min(100, Math.max(0, number(status.volume, 100)))),
      mode: MODES.includes(status.playMode ?? status.mode) ? status.playMode ?? status.mode : "seq",
    };
    if (before) {
      // The page counts by itself. Only a jump is news, so that nothing is sent for nothing.
      const there = before.elapsed + (before.playing ? (at - before.at) / 1000 : 0);
      if (before.playing === player.playing && before.song?.key === song?.key && Math.abs(there - player.elapsed) < 0.7) Object.assign(player, { elapsed: before.elapsed, at: before.at });
      if (this.phase === "on" && JSON.stringify(before) === JSON.stringify(player)) return;
    }
    this.player = player;
    if (this.phase === "on" && !this.message) this.onChange();
    else this.#set("on");
  }

  /* ---------------- orders ---------------- */

  #known(key) {
    const song = this.#songs.get(String(key));
    if (!song) throw new Error("这首歌找不到了，再搜一次");
    return song;
  }

  /** What a tap does. Everybody hears it, so the answer waits for the site. */
  async order(what, value) {
    if (!this.#bot) await this.#enter();
    const post = (path, body = {}) => this.#ask(this.#at(path), { body, timeout: SEARCH_TIMEOUT_MS });
    const mine = () => { const name = text(this.me(), 40); return { song: { ...this.#known(value), ...(name ? { orderedBy: { n: name, c: colourOf(name) } } : {}) } }; };
    // Somebody else may have changed the list since it was drawn: look again, by the song.
    const place = async () => {
      const { queue = [] } = await this.#ask(this.#at("/queue"));
      const same = queue.flatMap((raw, i) => (`${text(raw?.platform, 20) || "netease"}:${text(raw?.id, 300)}` === value?.key ? [i] : []));
      if (!same.length) { this.#poll(1); throw new Error("队列已经变了，再看一眼"); }
      return same.reduce((best, i) => (Math.abs(i - value.index) < Math.abs(best - value.index) ? i : best));
    };
    // Guests may not jump in the list. But they may play a song now, and take one out: that is the same.
    const jump = async (index) => {
      const { queue = [], status } = await this.#ask(this.#at("/queue"));
      const raw = queue[index];
      if (!raw) throw new Error("队列已经变了，再看一眼");
      const now = Math.max(queue.findIndex((x) => x.url && x.url === status?.currentSong?.url), this.player?.index ?? -1);
      const { url: _old, ...song } = raw;
      const answer = await post("/play-now-song", { song });
      if (answer?.ok !== false) await this.#ask(this.#at(`/queue/${index + (index > now ? 2 : 1)}`), { method: "DELETE" }).catch(() => {});
      return answer;
    };
    const calls = {
      add: () => post("/add-song", mine()),
      after: () => post("/play-next-song", mine()),
      now: () => post("/play-now-song", mine()),
      at: async () => { const index = await place(); return this.user.free ? post("/play-at", { index }) : jump(index); },
      remove: async () => this.#ask(this.#at(`/queue/${await place() + 1}`), { method: "DELETE" }), // counted from one there
      clear: () => post("/clear"),
      play: () => post(value ? "/resume" : "/pause"),
      next: () => post("/next"),
      prev: () => {
        if (this.user.free) return post("/prev");
        if (!(this.player?.index > 0)) throw new Error("前面没有歌了");
        return jump(this.player.index - 1);
      },
      seek: () => post("/seek", { position: Math.max(0, number(value)) }),
      volume: () => post("/volume", { volume: Math.round(Math.min(100, Math.max(0, number(value)))) }),
      mode: () => post("/mode", { mode: MODES.includes(value) ? value : "seq" }),
    };
    if (!Object.hasOwn(calls, what)) throw new Error("没有这个操作");
    const answer = await calls[what]();
    this.#listed.at = 0;
    this.#poll(AFTER_ORDER_MS);
    const says = text(answer?.message);
    if (answer?.ok === false || /^(cannot|failed|error)/i.test(says)) throw new Error(/[\u4e00-\u9fff]/.test(says) ? says : "这首放不了，可能是版权限制");
    return {};
  }

  async search({ query, source, offset = 0 }) {
    const q = text(query, 100);
    if (!q) return { songs: [], more: false };
    if (!this.#cookies.size) await this.#enter();
    const platform = this.sources.some((x) => x.id === source) ? source : this.source;
    const from = Math.max(0, Math.min(1000, Math.round(number(offset))));
    const answer = await this.#ask(`/api/music/search?platform=${encodeURIComponent(platform)}&q=${encodeURIComponent(q)}&limit=${PAGE}&offset=${from}`, { timeout: SEARCH_TIMEOUT_MS });
    const raw = Array.isArray(answer) ? answer : answer.songs ?? answer.results ?? answer.data ?? [];
    const songs = (Array.isArray(raw) ? raw : []).map((song) => this.#song({ platform, ...song })).filter(Boolean);
    const lists = from ? [] : (Array.isArray(answer.playlists) ? answer.playlists : []).slice(0, 12).filter((x) => x?.id && x.name).map((x) => ({ id: text(x.id, 80), platform: text(x.platform, 20) || platform, name: text(x.name, 80), count: Math.round(number(x.songCount)), cover: this.#cover(x.coverUrl) }));
    return { songs, lists, more: songs.length >= PAGE };
  }

  /** What was played, the newest first, each song once. */
  async history() {
    if (!this.#bot) await this.#enter();
    const { history = [] } = await this.#ask(this.#at("/history?limit=60"));
    const seen = new Set();
    return { songs: (Array.isArray(history) ? history : []).map((song) => this.#song(song)).filter((song) => song && !seen.has(song.key) && seen.add(song.key)).slice(0, 40) };
  }

  /* ---------------- lists ---------------- */

  /** Everybody who opens the site has the same ones. */
  async #readLists() {
    const { playlists } = await this.#ask("/site/playlists");
    return (Array.isArray(playlists) ? playlists : []).filter((x) => x && Array.isArray(x.songs)).map((x) => ({ id: String(x.id), name: text(x.name, 60) || "没有名字", songs: x.songs }));
  }

  async lists() {
    return { lists: (await this.#readLists()).map(({ id, name, songs }) => ({ id, name, count: songs.length, covers: songs.slice(0, 60).map((s) => this.#cover(s.coverUrl)).filter(Boolean).slice(0, 4) })) };
  }

  /** By its number, or by its name: writing it may have given it another number. */
  async #list({ id, name }) {
    const lists = await this.#readLists();
    const list = lists.find((x) => x.id === String(id)) ?? lists.find((x) => x.name === name);
    if (!list) throw new Error("这张歌单已经没有了");
    return list;
  }

  async list(which) {
    const { id, name, songs } = await this.#list(which);
    return { id, name, songs: songs.map((song) => this.#song(song)).filter(Boolean) };
  }

  /** The same name is written over: that is how the site changes one. */
  async #write(name, songs) {
    const title = text(name, 40);
    if (!title) throw new Error("歌单要有名字");
    await this.#ask("/site/playlists", { body: { name: title, songs: songs.slice(0, MAX_LIST).map(bare) }, timeout: SEARCH_TIMEOUT_MS });
  }

  async addToList(which, key) {
    const song = this.#known(key);
    const { name, songs } = await this.#list(which);
    if (songs.some((x) => String(x.id) === String(song.id) && x.platform === song.platform)) return { name, already: true };
    if (songs.length >= MAX_LIST) throw new Error(`一张歌单最多 ${MAX_LIST} 首`);
    await this.#write(name, [...songs, song]);
    return { name, already: false };
  }

  async takeFromList(which, key, index) {
    const { name, songs } = await this.#list(which);
    const keyOf = (x) => `${text(x?.platform, 20) || "netease"}:${text(x?.id, 300)}`;
    const at = keyOf(songs[index]) === key ? index : songs.findIndex((x) => keyOf(x) === key);
    if (at < 0) return;
    await this.#write(name, songs.filter((_, i) => i !== at));
  }

  async renameList(which, to) {
    const list = await this.#list(which);
    const title = text(to, 40);
    if (title === list.name) return;
    if ((await this.#readLists()).some((x) => x.name === title)) throw new Error("已经有一张叫这个名字了");
    await this.#write(title, list.songs);
    await this.#remove(list.id);
  }

  async removeList(which) { await this.#remove((await this.#list(which)).id); }
  async #remove(id) { await this.#ask(`/site/playlists/${encodeURIComponent(id)}`, { method: "DELETE" }); }

  /** The songs of a link from another program, or of a list that was found by searching, to look at first. */
  async peek({ link, platform: where, id: which }) {
    const found = which ? { platform: text(where, 20), kind: "playlist", id: text(which, 80) } : await followLink(link).catch(() => { throw new Error("短链接打不开，换成完整的链接"); });
    if (found?.kind === "song") throw new Error("这是一首歌的链接，不是歌单");
    if (!found) throw new Error("认不出这个链接。支持网易云、QQ 音乐、酷狗、YouTube 和 Spotify 的歌单");
    const { platform, kind, id } = found;
    const at = `/api/music/${kind}/${encodeURIComponent(id)}`;
    const from = `?platform=${platform}`;
    const answer = await this.#ask(platform === "spotify" ? `/site/spotify/${encodeURIComponent(id)}` : `${at}${from}`, { timeout: 60_000 });
    const songs = (Array.isArray(answer.songs) ? answer.songs : []).slice(0, MAX_IMPORT).map((song) => this.#song({ platform, ...song })).filter(Boolean);
    if (!songs.length) throw new Error("这张歌单是空的，或者没有公开");
    let name = text(answer.name, 40);
    if (!name && kind === "playlist") name = text((await this.#ask(`${at}/detail${from}`).catch(() => null))?.playlist?.name, 40);
    return { name: name || (kind === "album" ? songs[0].album : "") || "导入的歌单", from: sourceName(platform), foreign: platform === "spotify", songs };
  }

  /** A song by its name, where it can be played. Null when it is nowhere. */
  async find({ name, artist = "" }) {
    const wanted = { name: text(name, 100), artist: text(artist, 100), duration: 0 };
    if (!wanted.name) return null;
    const first = ["netease", "qq", "kugou"].includes(this.source) ? this.source : "netease";
    return this.#song(await this.#elsewhere(wanted, [...new Set([first, "netease", "qq"])]));
  }

  /** What was shared from another program: a list, a song, or neither. */
  async shared(words) {
    const link = await followLink(words).catch(() => null);
    if (link && link.kind !== "song") return { kind: "list" };
    const named = readShared(words);
    if (!named && link?.platform === "netease") {
      const { songs } = await askFor(`${this.wordsFrom.netease}/api/song/detail?ids=[${link.id}]`, "https://music.163.com/").catch(() => ({}));
      if (songs?.[0]?.name) return { kind: "song", song: await this.find({ name: songs[0].name, artist: (songs[0].artists ?? []).map((x) => x.name).join("、") }) };
    }
    if (named) return { kind: "song", name: named.name, song: await this.find(named) };
    return { kind: link ? "song" : "words", song: null };
  }

  /* ---------------- the AI of the site ---------------- */

  /** `turns`: what was said so far, [{ role, content }]. -> { say, picks }: names only, to be looked for one by one. */
  async askAi(turns) {
    const messages = messagesFor({ turns: Array.isArray(turns) ? turns : [], now: this.player?.song, next: this.player?.queue.slice(Math.max(0, (this.player.index ?? -1) + 1)) ?? [] });
    if (messages.at(-1).role !== "user") throw new Error("想听什么？");
    const res = await this.#send("/site/ai/chat", { method: "POST", body: { messages, stream: false }, timeout: 90_000 });
    const raw = (await res.text()).slice(0, 200_000);
    let says = "";
    try { const { error } = JSON.parse(raw); says = text(error?.message ?? error, 160); } catch { /* no mistake in there */ }
    if (res.status === 401 && says === "未登录") { this.#set("password"); throw new Error("先填点歌站的口令"); }
    if (!res.ok || says) throw new Error(res.status === 404 ? "这个点歌站没有 AI 点歌" : `网站的 AI 没答上来：${says || res.status}`);
    return readPicks(readAnswer(raw));
  }

  /** Whether the site has an AI for everybody, and which. */
  async ai() {
    const answer = await this.#ask("/site/ai").catch(() => null);
    return { there: Boolean(answer?.shared ?? answer?.ok), model: text(answer?.shared?.model ?? "", 60) };
  }

  /* ---------------- many songs at once ---------------- */

  #work(what, name, total, run) {
    if (this.job) throw new Error("上一件还没做完，等一下或者先停掉它");
    const job = { what, name, done: 0, total, missed: [] };
    const generation = this.#generation;
    this.#stop = false;
    this.job = job;
    this.onChange();
    const step = async (ms) => {
      job.done += 1;
      this.job = { ...job };
      this.onChange();
      await new Promise((resolve) => { setTimeout(resolve, ms); });
      return !this.#stop && generation === this.#generation;
    };
    (async () => {
      let words = "";
      try { words = await run(step, job); } catch (error) { words = `${what}停下了：${error.message}`; job.failed = true; }
      if (generation !== this.#generation) return;
      this.job = null;
      this.finished = { at: Date.now(), words, failed: Boolean(job.failed) };
      this.#listed.at = 0;
      this.onChange();
      if (this.#watched > Date.now()) this.#poll(1);
    })();
  }

  #stop = false;
  stopWork() { this.#stop = true; }

  /** All of these behind the list, or instead of it. */
  addAll({ keys, name, instead = false }) {
    const songs = (Array.isArray(keys) ? keys : []).slice(0, MAX_IMPORT).map((key) => this.#known(key));
    if (!songs.length) throw new Error("里面没有歌");
    const by = text(this.me(), 40);
    const mark = by ? { orderedBy: { n: by, c: colourOf(by) } } : {};
    this.#work("加进队列", text(name, 60), songs.length, async (step, job) => {
      if (instead) await this.#ask(this.#at("/clear"), { body: {} });
      let added = 0;
      for (const song of songs) {
        const same = song.platform === "spotify" ? await this.#elsewhere(song) : song;
        if (same) { await this.#ask(this.#at("/add-song"), { body: { song: { ...bare(same), ...mark } }, timeout: SEARCH_TIMEOUT_MS }); added += 1; } else job.missed.push(song.name);
        if (!await step({ spotify: BETWEEN_SEARCHES_MS, youtube: BETWEEN_YOUTUBE_MS }[song.platform] ?? BETWEEN_MS)) break;
      }
      return `加了 ${added} 首${job.missed.length ? `，${job.missed.length} 首没找到` : ""}`;
    });
  }

  /** As a list of the site; more than one when it is too long for one. Says so when a list has that name already. */
  async saveAll({ keys, name, replace = false }) {
    const songs = (Array.isArray(keys) ? keys : []).slice(0, MAX_IMPORT).map((key) => this.#known(key));
    const title = text(name, 34);
    if (!title) throw new Error("歌单要有名字");
    if (!songs.length) throw new Error("里面没有歌");
    if (!replace && (await this.#readLists()).some((x) => x.name === title || x.name === `${title} 1`)) return { exists: true };
    const foreign = songs.some((song) => song.platform === "spotify");
    this.#work("存歌单", title, foreign ? songs.length : 1, async (step, job) => {
      const good = [];
      for (const song of songs) {
        if (song.platform !== "spotify") { good.push(song); continue; }
        const same = await this.#elsewhere(song);
        if (same) good.push(same); else job.missed.push(song.name);
        if (!await step(BETWEEN_SEARCHES_MS)) return "停下了，什么也没存";
      }
      if (!good.length) throw new Error("一首也没找到");
      const parts = Math.ceil(good.length / MAX_LIST);
      for (let i = 0; i < parts; i += 1) await this.#write(parts > 1 ? `${title} ${i + 1}` : title, good.slice(i * MAX_LIST, (i + 1) * MAX_LIST));
      return `存好了 ${good.length} 首${parts > 1 ? `，分成 ${parts} 张` : ""}${job.missed.length ? `，${job.missed.length} 首没找到` : ""}`;
    });
    return { exists: false };
  }

  /** A song of a place that the bot cannot play from: the same one where it can. */
  async #elsewhere(song, where = ["netease", "qq"]) {
    const singer = String(song.artist ?? "").split(/\s*[/、,]\s*/)[0];
    for (const platform of where) {
      if (!this.sources.some((x) => x.id === platform)) continue;
      const answer = await this.#ask(`/api/music/search?platform=${platform}&q=${encodeURIComponent(`${song.name} ${singer}`.slice(0, 100))}&limit=10&offset=0`, { timeout: SEARCH_TIMEOUT_MS }).catch((error) => { if (error.password || error.network) throw error; return null; });
      const all = (answer?.songs ?? []).map((x) => ({ platform, ...x }));
      const same = sameSong(song, all) ?? (song.artist ? null : all.find((x) => sameSong({ ...song, artist: x.artist }, [x])));
      if (same) return same;
    }
    return null;
  }

  /** Lines of { time, text, translation }, and `words` by a guess. */
  async guessed(key) { return guessWords(await this.lyrics(key), Number(this.#songs.get(String(key))?.duration) || 0); }

  /** Lines of { time, text, translation }. */
  lyrics(key) {
    const known = this.#lyrics.get(key);
    if (known) return known;
    const song = this.#songs.get(String(key));
    if (!song) return Promise.resolve([]);
    const job = (async () => {
      const own = await this.#ask("/site/lyrics", { body: { p: song.platform, v: song.id, t: song.m?.n || song.name } }).then(parseLyrics).catch((error) => { if (error.password || error.network) throw error; return []; });
      if (own.length) return own;
      return parseLyrics(await this.#ask(`/api/music/lyrics/${encodeURIComponent(song.id)}?platform=${encodeURIComponent(song.platform)}`).catch(() => null));
    })();
    this.#lyrics.set(key, job);
    job.catch(() => this.#lyrics.delete(key));
    if (this.#lyrics.size > MAX_LYRICS) this.#lyrics.delete(this.#lyrics.keys().next().value);
    return job;
  }

  /** The lines again, with the time of each word as somebody has written it down. Null when nobody has: then there is only the guess. */
  words(key) {
    const known = this.#words.get(key);
    if (known) return known;
    const song = this.#songs.get(String(key));
    if (!song) return Promise.resolve(null);
    const job = (async () => {
      const lines = await this.lyrics(key).catch(() => []);
      const named = { ...song, name: song.m?.n || song.name, artist: song.m?.a || song.artist };
      let failed = null;
      for (const from of [this.#wordsOfNetease, this.#wordsOfKugou]) {
        try {
          const found = await from.call(this, named, lines);
          if (found) return found;
        } catch (error) { failed = error; }
      }
      if (failed) throw failed;
      return null;
    })();
    this.#words.set(key, job);
    job.catch(() => this.#words.delete(key));
    if (this.#words.size > MAX_LYRICS) this.#words.delete(this.#words.keys().next().value);
    return job;
  }

  /** Of the very song, or of the same recording there. */
  async #wordsOfNetease(song, lines) {
    const same = song.platform === "netease";
    const id = same ? song.id : (await this.#elsewhere(song, ["netease"]))?.id;
    if (!/^\d+$/.test(String(id ?? ""))) return null;
    const answer = await askFor(`${this.wordsFrom.netease}/api/song/lyric/v1?id=${id}&cp=false&tv=0&lv=0&rv=0&kv=0&yv=0&ytv=0&yrv=0`, "https://music.163.com/");
    return addWords(lines, readWords(answer?.yrc?.lyric), same);
  }

  /** Kugou has them for nearly every song. Its lyrics are found by the file: `hash` is the first part of the bot's number for a song. */
  async #wordsOfKugou(song, lines) {
    const same = song.platform === "kugou";
    const there = same ? song : await this.#elsewhere(song, ["kugou"]);
    const hash = /^[0-9a-f]{32}/i.exec(String(there?.id ?? ""))?.[0];
    if (!hash) return null;
    const long = Math.round((there.duration || song.duration || 0) * 1000);
    const { candidates } = await askFor(`${this.wordsFrom.kugou}/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(String(there.name ?? "").slice(0, 80))}&duration=${long}&hash=${hash}`);
    const good = (Array.isArray(candidates) ? candidates : []).filter((x) => /^\d+$/.test(String(x?.id)) && /^[0-9A-F]+$/i.test(String(x.accesskey)) && (!long || !x.duration || Math.abs(x.duration - long) < 3000));
    for (const { id, accesskey } of good.slice(0, 3)) {
      const file = await askFor(`${this.wordsFrom.kugou}/download?ver=1&client=pc&id=${id}&accesskey=${accesskey}&fmt=krc&charset=utf8`);
      const found = addWords(lines, openKrc(file?.content), same);
      if (found) return found;
    }
    return null;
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
    const { hostname } = new URL(url);
    const headers = own && this.#cookies.size ? { Cookie: [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : /(^|\.)hdslb\.com$/.test(hostname) ? { Referer: "https://www.bilibili.com/" } : {};
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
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
