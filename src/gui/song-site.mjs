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
import { parseLyrics } from "./song-lyrics.mjs";

const TIMEOUT_MS = 15_000;
const SEARCH_TIMEOUT_MS = 30_000; // YouTube takes its time
const POLL_MS = 2500;
const IDLE_POLL_MS = 6000; // nothing plays
const LIST_MS = 20_000; // the list may be in another order and as long as before
const RETRY_MS = [3000, 6000, 15_000, 30_000];
const WATCH_MS = 40_000; // the page says again and again that somebody looks
const AFTER_ORDER_MS = 350;
const MAX_QUEUE = 300;
const MAX_SONGS = 1500; // that can still be asked for, as the site gave them
const MAX_LYRICS = 30;
const MAX_COVERS = 80; // pictures kept in memory
const MAX_COVER_KEYS = 2000;
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const MODES = ["seq", "loop", "random", "rloop"];
export const PAGE = 20; // results at a time
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Where songs come from, in the order of the site. */
export const SOURCES = [["netease", "网易云"], ["qq", "QQ 音乐"], ["kugou", "酷狗"], ["bilibili", "哔哩哔哩"], ["youtube", "YouTube"], ["local", "本地"]];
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
  #polling = false;
  #failures = 0;
  #entering = null;
  #songs = new Map(); // key -> as the site gave it
  #covers = new Map(); // key -> { url, job?, used? }
  #lyrics = new Map(); // song -> promise of the lines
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
    this.sources = SOURCES.map(([id, name]) => ({ id, name }));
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
    for (const map of [this.#songs, this.#covers, this.#lyrics]) map.clear();
    this.origin = "";
    this.#reset();
    this.onChange();
  }

  state() {
    return { phase: this.phase, message: this.message, player: this.player, sources: this.sources, source: this.source };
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
    if (!on) { clearTimeout(this.#timer); return; }
    if (!before && this.origin && this.phase !== "password" && this.phase !== "bot") this.#poll();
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

  /** A guest's session with the bot, and which bot it is. One at a time. */
  #enter() {
    this.#entering ??= (async () => {
      await this.#ask("/api/session/guest", { body: {}, again: false }).catch((error) => {
        if (error.password || !error.status) throw error;
        if (error.status === 403) throw new Error("点歌站没有开访客，用网站页登录");
        // Some take orders without a session.
      });
      if (!this.#bot) this.#bot = await this.#findBot();
    })().finally(() => { this.#entering = null; });
    return this.#entering;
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
        await this.#enter();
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
      const words = res.status === 403 ? "点歌站不让访客这样做" : res.status === 429 ? "点得太快了，等一下" : says || `点歌站返回 ${res.status}`;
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
    if (this.#watched > Date.now()) this.#poll(next);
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
    const calls = {
      add: () => post("/add-song", mine()),
      after: () => post("/play-next-song", mine()),
      now: () => post("/play-now-song", mine()),
      at: async () => post("/play-at", { index: await place() }),
      remove: async () => this.#ask(this.#at(`/queue/${await place() + 1}`), { method: "DELETE" }), // counted from one there
      clear: () => post("/clear"),
      play: () => post(value ? "/resume" : "/pause"),
      next: () => post("/next"),
      prev: () => post("/prev"),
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
    return { songs, more: songs.length >= PAGE };
  }

  /** What was played, the newest first, each song once. */
  async history() {
    if (!this.#bot) await this.#enter();
    const { history = [] } = await this.#ask(this.#at("/history?limit=60"));
    const seen = new Set();
    return { songs: (Array.isArray(history) ? history : []).map((song) => this.#song(song)).filter((song) => song && !seen.has(song.key) && seen.add(song.key)).slice(0, 40) };
  }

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
