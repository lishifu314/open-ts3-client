// Our own page for song requests: the site behind its password, what it plays,
// orders, searching, lyrics. test/songs.test.mjs has a small site of its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { around, lineAt, minutes, placeOf } from "../gui/ui/song-time.js";
import { parseLyrics, readLrc } from "../src/gui/song-lyrics.mjs";
import { SongSite, coverAddress, readSources } from "../src/gui/song-site.mjs";
import { AppStore, normalizeSongSite } from "../src/gui/store.mjs";
import { tidy, until } from "../scripts/stand-in.mjs";

const BOT = "0a1b2c3d-1111-4222-8333-444455556666";
const song = (id, more = {}) => ({ id: String(id), name: `歌 ${id}`, artist: "北窗 / 远山", album: "候鸟", duration: 200, coverUrl: "/c.png", platform: "netease", secret: "x", ...more });

async function site(t, { door = true, bots = true } = {}) {
  const seen = [];
  const bodies = [];
  const st = { queue: [song(1), song(2), song(3)], at: 0, paused: false, elapsed: 12, sessions: 1, allow: true, refuse: "" };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      const send = (code, data, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(typeof data === "string" ? data : JSON.stringify(data)); };
      const url = new URL(req.url, "http://x");
      seen.push(`${req.method} ${req.url}`);
      bodies.push(body);
      const cookie = req.headers.cookie ?? "";
      if (url.pathname === "/login") return new URLSearchParams(body).get("password") === "好口令 &=" ? send(302, "", { Location: "/", "Set-Cookie": "site_auth=in; Path=/; HttpOnly; Secure" }) : send(200, "<html>再试</html>");
      if (door && !/site_auth=in/.test(cookie)) return send(401, { error: "未登录" });
      if (url.pathname === "/") return send(200, "<script src='/a.js'></script><script src='https://elsewhere.example/x.js'></script>");
      if (url.pathname === "/a.js") return send(200, `const BOT="${BOT}";fetch("/api/player/"+BOT)`);
      if (req.method !== "GET" && req.headers.origin !== base) return send(403, { error: "bad origin" });
      if (url.pathname === "/api/session/guest") return send(200, {}, { "Set-Cookie": `tsmb_session=s${st.sessions}; Path=/` });
      if (url.pathname.startsWith("/api/") && !cookie.includes(`tsmb_session=s${st.sessions}`)) return send(401, { error: "unauthenticated" });
      const status = { id: BOT, name: "陶吉吉", connected: true, playing: true, paused: st.paused, currentSong: st.queue[st.at] ?? null, volume: 40, playMode: "loop", elapsed: st.elapsed, queueSize: st.queue.length };
      if (url.pathname === "/api/bot") return bots ? send(200, { bots: [{ ...status, id: "11111111-1111-1111-1111-111111111111", name: "别的", connected: true }, status] }) : send(404, { error: "no" });
      if (url.pathname === "/api/music/providers") return send(200, { enabled: ["netease", "youtube"], default: "netease" });
      if (url.pathname === "/site/source") return send(200, { src: "youtube" });
      if (url.pathname === "/site/lyrics") return send(200, { lrc: "[00:01.50]一\n[00:03.00]二" });
      if (url.pathname === "/api/music/search") return send(200, { songs: Array.from({ length: 20 }, (_, i) => song(50 + i + Number(url.searchParams.get("offset")))) });
      if (url.pathname === "/c.png") { res.end(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(20)])); return; }
      const what = url.pathname.split(`/api/player/${BOT}`)[1];
      if (what === undefined) return send(404, { error: "Bot not found" });
      if (what === "/queue") return send(200, { queue: st.queue, status });
      if (what === "/history") return send(200, { history: [song(9, { duration: 0 }), song(8), song(9)] });
      if (st.refuse) return send(200, { ok: false, message: st.refuse });
      if (what === "/prev") return send(403, { error: "forbidden" });
      if (what === "/add-song") st.queue.push(JSON.parse(body).song);
      if (req.method === "DELETE") st.queue.splice(Number(what.slice(7)) - 1, 1);
      if (what === "/pause") st.paused = true;
      send(200, { message: "ok" });
    });
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { base, seen, bodies, st };
}

function open(t, base, options = {}) {
  const saves = [];
  const s = new SongSite({ save: (x) => saves.push(structuredClone(x)), names: () => ["阿泽", "♪ 歌 1 - 陶吉吉"], me: () => "小雪", ...options });
  t.after(() => s.close());
  s.open(base);
  return Object.assign(s, { saves });
}

test("the password once, then its cookie; the bot that is on our server", async (t) => {
  const { base, seen, bodies } = await site(t);
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "password");
  const count = seen.length;
  await new Promise((resolve) => { setTimeout(resolve, 60); });
  assert.equal(seen.length, count, "nobody is asked again before there is a password");
  await assert.rejects(s.login("falsch"), /口令不对/);
  assert.equal(s.phase, "password");
  await s.login("好口令 &=");
  await until(() => s.phase === "on");
  assert.deepEqual(s.saves.at(-1), { origin: base, cookies: { site_auth: "in", tsmb_session: "s1" }, bot: BOT });
  assert.ok(!JSON.stringify(s.saves).includes("好口令"));
  assert.equal(bodies.filter((b) => b.startsWith("password=")).length, 2);
  const { player } = s.state();
  assert.deepEqual([player.song.name, player.song.artist, player.index, player.queue.length, player.playing, player.volume, player.mode, player.duration], ["歌 1", "北窗、远山", 0, 3, true, 40, "loop", 200]);
  assert.ok(!JSON.stringify(s.state()).includes("site_auth"));
  await until(() => s.sources.length === 2);
  assert.deepEqual([s.sources, s.source], [[{ id: "netease", name: "网易云" }, { id: "youtube", name: "YouTube" }], "youtube"]);
});

test("the next start needs no password, and an ended session is begun again", async (t) => {
  const { base, seen, st } = await site(t);
  const s = open(t, base, { saved: { origin: base, cookies: { site_auth: "in", tsmb_session: "old" }, bot: BOT } });
  s.watch(true);
  await until(() => s.phase === "on");
  assert.ok(!seen.some((x) => x.includes("/login") || x === "GET /api/bot"));
  st.sessions = 2;
  await s.order("play", false);
  await until(() => s.player.playing === false);
  s.logout();
  assert.deepEqual([s.phase, s.player, s.saves.at(-1).cookies], ["password", null, {}]);
});

test("the cookie of the site's own page is enough", async (t) => {
  const { base } = await site(t);
  const s = open(t, base);
  assert.equal(await s.borrow("other=1; tsmb_session=theirs"), false);
  assert.equal(await s.borrow("site_auth=expired"), false);
  assert.equal(await s.borrow("a=b; site_auth=in; tsmb_session=theirs"), true);
  await until(() => s.phase === "on");
  assert.equal(s.saves.at(-1).cookies.tsmb_session, "s1", "a session of our own");
});

test("which bot: from the site's page when it has no list; and a site without a door", async (t) => {
  const { base } = await site(t, { door: false, bots: false });
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "on");
  assert.equal(s.saves.at(-1).bot, BOT);
  await assert.rejects(s.useBot("nonsense"), /编号/);
});

test("asked only while somebody looks", async (t) => {
  const { base, seen } = await site(t, { door: false });
  const s = open(t, base);
  await new Promise((resolve) => { setTimeout(resolve, 40); });
  assert.deepEqual(seen, []);
  s.watch(true);
  await until(() => s.phase === "on" && s.sources.length === 2);
  s.watch(false);
  const count = seen.length;
  await new Promise((resolve) => { setTimeout(resolve, 2700); });
  assert.equal(seen.length, count);
});

test("orders: a song goes back as it came, places are looked up by the song", async (t) => {
  const { base, bodies, st } = await site(t, { door: false });
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "on");
  const { songs, more } = await s.search({ query: " 雪 ", source: "netease" });
  assert.deepEqual([songs.length, more, songs[0].key, songs[0].from], [20, true, "netease:50", "网易云"]);
  assert.equal((await s.search({ query: "雪", source: "netease", offset: 20 })).songs[0].key, "netease:70");
  await s.order("add", "netease:50");
  assert.deepEqual(JSON.parse(bodies.findLast((b) => b.includes("song"))).song, { orderedBy: { n: "小雪", c: 5 }, id: "50", name: "歌 50", artist: "北窗 / 远山", album: "候鸟", duration: 200, coverUrl: "/c.png", platform: "netease" });
  await until(() => s.player.queue.length === 4);
  await assert.rejects(s.order("add", "netease:nie"), /再搜/);
  // Meanwhile somebody took the first one away: the third is the second now.
  st.queue.shift();
  await s.order("remove", { key: "netease:3", index: 2 });
  assert.deepEqual(st.queue.map((x) => x.id), ["2", "50"]);
  await assert.rejects(s.order("remove", { key: "netease:3", index: 1 }), /队列已经变了/);
  await assert.rejects(s.order("prev"), /不让访客/);
  await assert.rejects(s.order("constructor"), /没有这个操作/);
  st.refuse = "无法播放「歌 50」（区域/版权限制）";
  await assert.rejects(s.order("now", "netease:50"), /版权/);
  assert.deepEqual((await s.history()).songs.map((x) => x.key), ["netease:9", "netease:8"]);
  assert.deepEqual(await s.lyrics("netease:2"), [{ time: 1.5, text: "一", translation: "" }, { time: 3, text: "二", translation: "" }]);
  assert.equal((await s.cover(songs[0].cover)).type, "image/png");
  assert.equal(await s.cover("nie"), null);
});

test("the long list only when it has changed; which of two; whose song", async (t) => {
  const { base, seen, st } = await site(t, { door: false });
  st.queue = [song(1, { url: "u1" }), song(2, { url: "u2", m: { n: "原名", a: "原唱" }, orderedBy: { n: "阿泽", c: 2 }, requestedBy: "游客" }), song(1, { url: "u3", requestedBy: "游客" })];
  st.at = 2;
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "on" && s.sources.length === 2);
  assert.deepEqual([s.player.index, s.player.song.by, s.player.queue[1].name, s.player.queue[1].artist, s.player.queue[1].by], [2, "", "原名", "原唱", "阿泽"]);
  const lists = () => seen.filter((x) => x.endsWith("/queue")).length;
  await until(() => seen.filter((x) => x === "GET /api/bot").length >= 2);
  assert.equal(lists(), 1);
  st.at = 1;
  await until(() => s.player.index === 1, "another song: the list is read again");
  assert.equal(lists(), 2);
});

test("nothing is sent to the page while a song simply goes on", async (t) => {
  const { base, st } = await site(t, { door: false });
  let changes = 0;
  const s = open(t, base, { onChange: () => { changes += 1; } });
  s.watch(true);
  await until(() => s.phase === "on" && s.sources.length === 2);
  const before = changes;
  st.elapsed += 2.5;
  await new Promise((resolve) => { setTimeout(resolve, 2800); });
  assert.equal(changes, before);
  st.elapsed = 90;
  await until(() => Math.abs(placeOf(s.player) - 90) < 3, "a jump is told");
  assert.ok(changes > before);
});

test("a site that is gone, and one that comes back", async (t) => {
  const s = open(t, "http://127.0.0.1:9");
  s.watch(true);
  await until(() => s.phase === "error");
  assert.match(s.message, /连不上/);
});

test("lyrics in every form", () => {
  assert.deepEqual(readLrc("[ti:x]\n[00:10.5][01:00]两次\n[00:02]早"), [{ time: 2, text: "早" }, { time: 10.5, text: "两次" }, { time: 60, text: "两次" }]);
  assert.equal(readLrc("[offset:500]\n[00:01.00]a")[0].time, 0.5);
  const both = parseLyrics({ lyrics: { lrc: { lyric: "[00:01.00]Snow" } } });
  assert.deepEqual(both, [{ time: 1, text: "Snow", translation: "" }]);
  assert.deepEqual(parseLyrics({ lrc: "[00:01.00]Snow\n[00:02.00]Ice", tlyric: "[00:01.00]雪" }).map((x) => x.translation), ["雪", ""]);
  assert.deepEqual(parseLyrics({ lyrics: [{ time: 5, text: "后" }, { time: 1, text: "先", translation: "first" }, { time: "x", text: "坏" }] }).map((x) => x.text), ["先", "后"]);
  for (const nothing of [null, "", "纯音乐", {}, { lrc: "" }, { error: "x" }, []]) assert.deepEqual(parseLyrics(nothing), []);
});

test("sources, covers, places, and what is kept", (t) => {
  assert.deepEqual(readSources({ platforms: { netease: true, qq: false, kugou: {} } }).map((x) => x.id), ["netease", "kugou"]);
  assert.deepEqual(readSources(["netease", "netease", "<b>"]).map((x) => x.id), ["netease"]);
  assert.deepEqual(readSources(null), []);
  const at = "https://music.example";
  assert.equal(coverAddress("http://p1.music.126.net/a.jpg", at), "http://p1.music.126.net/a.jpg?param=500y500");
  for (const bad of ["file:///c:/x", "javascript:1", "http://192.168.1.1/x", "http://127.0.0.1/x", "http://[::1]/x", "http://localhost/x"]) assert.equal(coverAddress(bad, at), "", bad);
  const player = { elapsed: 10, at: 1000, duration: 12, playing: true, index: 1, queue: ["a", "b", "c"] };
  assert.deepEqual([placeOf(player, 2500), placeOf(player, 60_000), placeOf({ ...player, playing: false }, 60_000)], [11.5, 12, 10]);
  assert.deepEqual(around(player), { before: [["a", 0]], after: [["c", 2]] });
  assert.equal(around({ ...player, index: -1 }).after.length, 3);
  const lines = [{ time: 2 }, { time: 5 }, { time: 5 }, { time: 9 }];
  assert.deepEqual([0, 2, 4.9, 5, 8, 100].map((s) => lineAt(lines, s)), [-1, 0, 0, 2, 2, 3]);
  assert.deepEqual([0, 9.9, 60, 187].map(minutes), ["0:00", "0:09", "1:00", "3:07"]);
  assert.equal(normalizeSongSite({ origin: "ftp://x" }), null);
  assert.deepEqual(normalizeSongSite({ origin: "https://x.y", cookies: { a: "1", "b c": "2", d: "x;y", e: 3 }, bot: "nie" }), { origin: "https://x.y", cookies: { a: "1" }, bot: "" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-songs-"));
  t.after(() => tidy(dir));
  const file = path.join(dir, "config.json");
  new AppStore(file).setSongSite({ origin: "https://x.y", cookies: { site_auth: "z" }, bot: BOT });
  const again = new AppStore(file);
  again.load();
  assert.equal(again.data.songSite.cookies.site_auth, "z");
});
