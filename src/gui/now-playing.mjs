// The song for the phone outside of the app: its lock screen, its notification
// and the widgets on the home screen. NoticeFeed.java listens to this through
// GET /api/alerts, also while the page sleeps. The song site is then asked much
// less than while somebody looks at the page: when the song should be over, when
// the bot changes its nickname (it carries the song in it), and else rarely.
import { placeOf } from "../../gui/ui/song-time.js";
import { isBot } from "./alerts.mjs";
import { isCredit } from "./song-words.mjs";

const JUMP_S = 1.2; // the phone counts by itself: only more than this is news
const MAX_LINES = 400;
const NOTHING = { kind: "song", key: "" };

export class NowPlaying {
  #listeners = new Set();
  #told = NOTHING;
  #lyrics = null; // { kind: "lyrics", key, lines } of the song that was told
  #bots = "";
  #following = false;

  constructor(controller) {
    this.c = controller;
    controller.subscribe(() => this.look());
  }

  /** `fn` gets every line, and at once what there is. */
  on(fn) {
    this.#listeners.add(fn);
    this.look();
    fn(this.#told);
    if (this.#lyrics) fn(this.#lyrics);
    return () => { this.#listeners.delete(fn); this.look(); };
  }

  #tell(line) { for (const fn of this.#listeners) { try { fn(line); } catch { /* that one is gone */ } } }

  #now() {
    const { c } = this;
    const { player, phase } = c.songSite;
    if (!c.settings.songControls || c.phase !== "connected" || !player?.song || !["on", "error"].includes(phase)) return NOTHING;
    const { song, playing, duration } = player;
    return { kind: "song", key: song.key, name: song.name, artist: song.artist, cover: song.cover, playing, duration, place: Math.round(placeOf(player) * 100) / 100, at: Date.now() };
  }

  /** After every change of anything: so it must be cheap. */
  look() {
    const { c } = this;
    if (!c.songSite) return;
    const wanted = this.#listeners.size > 0 && c.settings.songControls && c.phase === "connected";
    if (wanted !== this.#following) { this.#following = wanted; c.songSite.follow(wanted); }
    if (!this.#listeners.size) return;
    const bots = c.snapshot.clients.map((x) => x.nickname ?? "").filter((name) => isBot(name, "")).join("\n");
    if (bots !== this.#bots) { this.#bots = bots; if (wanted) c.songSite.nudge(); }
    const now = this.#now();
    const before = this.#told;
    const there = (before.place ?? 0) + (before.playing ? (now.at - before.at) / 1000 : 0);
    if (["key", "name", "artist", "cover", "playing", "duration"].every((x) => before[x] === now[x]) && (!now.key || Math.abs(there - now.place) < JUMP_S)) return;
    this.#told = now;
    this.#tell(now);
    if (now.key !== before.key) { this.#lyrics = null; if (now.key) this.#read(now.key); }
  }

  async #read(key) {
    const lines = (await this.c.songSite.lyrics(key).catch(() => [])).filter((x) => x.text && !isCredit(x.text)).slice(0, MAX_LINES).map((x) => [Math.round(x.time * 100) / 100, x.text.slice(0, 120)]);
    if (this.#told.key !== key || !lines.length) return;
    this.#lyrics = { kind: "lyrics", key, lines };
    this.#tell(this.#lyrics);
  }
}
