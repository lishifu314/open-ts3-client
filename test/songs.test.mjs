// Our own page for song requests: the site behind its password, what it plays,
// orders, searching, lyrics. test/songs.test.mjs has a small site of its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { around, hop, landings, lineAt, minutes, placeOf, steadyClock } from "../gui/ui/song-time.js";
import { followLink, readLink, sameSong } from "../src/gui/song-links.mjs";
import { parseLyrics, readLrc } from "../src/gui/song-lyrics.mjs";
import { SongSite, coverAddress, readSources } from "../src/gui/song-site.mjs";
import { addWords, guessWords, openKrc, readWords } from "../src/gui/song-words.mjs";
import { AppStore, normalizeSongSite } from "../src/gui/store.mjs";
import { tidy, until } from "../scripts/stand-in.mjs";

const BOT = "0a1b2c3d-1111-4222-8333-444455556666";
const song = (id, more = {}) => ({ id: String(id), name: `歌 ${id}`, artist: "北窗 / 远山", album: "候鸟", duration: 200, coverUrl: "/c.png", platform: "netease", secret: "x", ...more });

/** As Kugou packs its lyrics. */
const KRC = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
const krc = (text) => Buffer.concat([Buffer.from("krc1"), deflateSync(Buffer.from(text)).map((x, i) => x ^ KRC[i % 16])]).toString("base64");

async function site(t, { door = true, bots = true } = {}) {
  const seen = [];
  const bodies = [];
  const st = { queue: [song(1), song(2), song(3)], at: 0, paused: false, elapsed: 12, sessions: 1, allow: true, refuse: "", rules: { addToQueue: true, removeClear: true }, autoPause: false, profile: { avatarEnabled: true }, next: 9, lists: [{ id: 7, name: "冬", songs: [song(1), song(2)] }, { id: 8, name: "空", songs: [] }] };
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
      if (url.pathname === "/api/song/lyric/v1") return send(200, url.searchParams.get("id") !== "2" ? {} : { yrc: { lyric: "[1400,1500](1400,1200,0)一\n[3100,900](3100,400,0)二" } });
      const admin = cookie.includes("tsmb_session=boss");
      if (url.pathname === "/api/session/login") { const x = JSON.parse(body); return x.username === "boss" && x.password === "geheim123" ? send(200, {}, { "Set-Cookie": "tsmb_session=boss; Path=/" }) : send(401, { error: "invalid credentials" }); }
      if (url.pathname === "/api/session/logout") return send(200, {});
      if (url.pathname === "/api/session/me") return admin ? send(200, { username: "boss", role: "admin", capabilities: [] }) : cookie.includes(`tsmb_session=s${st.sessions}`) ? send(200, { username: "游客", role: "guest", capabilities: [] }) : send(401, { error: "unauthenticated" });
      if (url.pathname.startsWith("/api/") && !admin && !cookie.includes(`tsmb_session=s${st.sessions}`)) return send(401, { error: "unauthenticated" });
      const status = { id: BOT, name: "陶吉吉", connected: true, playing: true, paused: st.paused, currentSong: st.queue[st.at] ?? null, volume: 40, playMode: "loop", elapsed: st.elapsed, queueSize: st.queue.length };
      if (url.pathname === "/api/bot") return bots ? send(200, { bots: [{ ...status, id: "11111111-1111-1111-1111-111111111111", name: "别的", connected: true }, status] }) : send(404, { error: "no" });
      if (url.pathname === "/api/music/providers") return send(200, { enabled: ["netease", "youtube", "kugou"], default: "netease" });
      if (url.pathname === "/api/bot/settings") {
        if (!admin) return send(403, { error: "forbidden" });
        if (req.method === "POST") { const x = JSON.parse(body); Object.assign(st.rules, x.guestMode?.permissions); st.autoPause = x.autoPauseOnEmpty ?? st.autoPause; }
        return send(200, { autoPauseOnEmpty: st.autoPause, guestMode: { enabled: true, bots: "all", permissions: st.rules } });
      }
      if (url.pathname.startsWith("/site/playlists")) {
        const id = url.pathname.slice(16);
        if (req.method === "GET") return send(200, { playlists: st.lists });
        if (req.method === "DELETE") st.lists = st.lists.filter((x) => String(x.id) !== id);
        else { const x = JSON.parse(body); st.lists = [...st.lists.filter((y) => y.name !== x.name), { id: st.next++, name: x.name, songs: x.songs }]; }
        return send(200, { ok: true });
      }
      if (url.pathname.startsWith("/site/spotify/")) return send(200, { name: "Drive", songs: [{ id: "sp1", name: "歌 50", artist: "北窗", duration: 201, platform: "spotify" }, { id: "sp2", name: "哪也没有", artist: "无名", duration: 100, platform: "spotify" }] });
      if (url.pathname.endsWith("/detail")) return send(200, { playlist: { name: "冬日循环" } });
      if (url.pathname.startsWith("/api/music/playlist/")) return send(200, { songs: url.pathname.endsWith("404404") ? [] : Array.from({ length: 230 }, (_, i) => song(1000 + i)) });
      if (url.pathname === "/site/ai") return send(200, { ok: true, shared: { host: "api.deepseek.com", model: "flash" } });
      if (url.pathname === "/site/ai/chat") return req.method !== "POST" ? send(200, { error: "不支持" }) : body.includes("坏") ? send(200, { error: "额度用完了" }) : send(200, { choices: [{ message: { content: '{"say":"来了","songs":[{"name":"歌 51","artist":"北窗"},{"name":"哪也没有","artist":"无名"}]}' } }] });
      if (url.pathname === "/site/source") return send(200, { src: "youtube" });
      if (url.pathname === "/site/lyrics") return send(200, { lrc: "[00:01.50]一\n[00:03.00]二" });
      if (url.pathname === "/search") return send(200, { candidates: url.search.includes("hash=0123") ? [{ id: "x", accesskey: "../" }, { id: "5", accesskey: "AB", duration: 200400 }] : [] });
      if (url.pathname === "/download") return send(200, { content: krc("[500,900]<0,900,0>一\n[2000,900]<0,900,0>二") });
      if (url.pathname === "/api/music/search" && url.searchParams.get("platform") === "kugou") return send(200, { songs: url.searchParams.get("q").startsWith("歌 3") ? [song("0123456789abcdef0123456789abcdef|1|2", { name: "歌 3", platform: "kugou" })] : [] });
      if (url.pathname === "/api/music/search") return send(200, { songs: Array.from({ length: 20 }, (_, i) => song(50 + i + Number(url.searchParams.get("offset")))) });
      if (url.pathname === "/c.png") { res.end(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(20)])); return; }
      const what = url.pathname.split(`/api/player/${BOT}`)[1];
      if (what === undefined) return send(404, { error: "Bot not found" });
      if (what === "/queue") return send(200, { queue: st.queue, status });
      if (what === "/history") return send(200, { history: [song(9, { duration: 0 }), song(8), song(9)] });
      if (st.refuse) return send(200, { ok: false, message: st.refuse });
      if (what === "/profile") { if (req.method === "PUT") Object.assign(st.profile, JSON.parse(body)); return send(200, st.profile); }
      if (what === "/clear") st.queue = [];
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
  await until(() => s.sources.length === 3);
  assert.deepEqual([s.sources, s.source], [[{ id: "netease", name: "网易云" }, { id: "youtube", name: "YouTube" }, { id: "kugou", name: "酷狗" }], "youtube"]);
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
  await until(() => s.phase === "on" && s.sources.length === 3);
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
  await assert.rejects(s.order("prev"), /前面没有歌/);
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
  await until(() => s.phase === "on" && s.sources.length === 3);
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
  await until(() => s.phase === "on" && s.sources.length === 3);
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

test("a session that is still good is kept, and prev and a place in the list also work for guests", async (t) => {
  const { base, seen, bodies, st } = await site(t, { door: false });
  st.queue = [song(1, { url: "u1" }), song(2, { url: "u2" }), song(3, { url: "u3" }), song(4, { url: "u4" })];
  st.at = 1;
  const s = open(t, base, { saved: { origin: base, cookies: { tsmb_session: "s1" }, bot: "" } });
  s.watch(true);
  await until(() => s.phase === "on" && s.user.role === "guest");
  assert.ok(!seen.includes("POST /api/session/guest"), "the old one is still good");
  const calls = () => seen.filter((x) => /^(POST|DELETE) \/api\/player/.test(x)).map((x) => x.replace(`/api/player/${BOT}`, ""));
  await s.order("at", { key: "netease:4", index: 3 });
  assert.deepEqual(calls(), ["POST /play-now-song", "DELETE /queue/5"], "after the one that plays comes the new one: the old one has moved by one");
  assert.equal(JSON.parse(bodies.findLast((b) => b.includes("song"))).song.url, undefined);
  await s.order("prev");
  assert.deepEqual(calls().slice(2), ["POST /play-now-song", "DELETE /queue/1"]);
});

test("an account: its rights, what guests may do, and back to being a guest", async (t) => {
  const { base, seen, st } = await site(t, { door: false });
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "on");
  await assert.rejects(s.signIn("boss", "falsch"), /不对/);
  await assert.rejects(s.signIn("", ""), /都要填/);
  await assert.rejects(s.rules(), /不让访客/);
  assert.deepEqual((await s.signIn(" boss ", "geheim123")).user, { role: "admin", name: "boss", free: true });
  assert.equal(s.saves.at(-1).cookies.tsmb_session, "boss");
  assert.ok(!JSON.stringify([s.saves, s.state()]).includes("geheim123"));
  await s.order("at", { key: "netease:3", index: 2 });
  assert.ok(seen.some((x) => x.endsWith("/play-at")));
  assert.deepEqual(await s.rules(), { guests: { addToQueue: true, removeClear: true }, pauseWhenEmpty: false, profile: { avatarEnabled: true } });
  await s.setRule("guests", "removeClear", false);
  await s.setRule("pauseWhenEmpty", "on", true);
  await s.setRule("profile", "avatarEnabled", false);
  assert.deepEqual([st.rules.removeClear, st.rules.addToQueue, st.autoPause, st.profile.avatarEnabled], [false, true, true, false]);
  await assert.rejects(s.setRule("nie", "x", true), /没有这一项/);
  await s.signOut();
  assert.equal(s.user.role, "guest");
});

test("the lists of the site: read, changed, named anew", async (t) => {
  const { base, st } = await site(t, { door: false });
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "on");
  const { lists } = await s.lists();
  assert.deepEqual(lists.map(({ id, name, count }) => [id, name, count]), [["7", "冬", 2], ["8", "空", 0]]);
  const { songs } = await s.list({ id: "7" });
  assert.deepEqual(songs.map((x) => x.key), ["netease:1", "netease:2"]);
  await s.search({ query: "雪", source: "netease" });
  assert.deepEqual(await s.addToList({ id: "7", name: "冬" }, "netease:50"), { name: "冬", already: false });
  assert.deepEqual(await s.addToList({ id: "7", name: "冬" }, "netease:50"), { name: "冬", already: true });
  const of = (name) => st.lists.find((x) => x.name === name)?.songs.map((x) => x.id);
  assert.deepEqual(of("冬"), ["1", "2", "50"]);
  assert.equal(st.lists.find((x) => x.name === "冬").songs[0].secret, undefined);
  await s.takeFromList({ id: "7", name: "冬" }, "netease:2", 0); // somebody else has moved it: by the song, not by its place
  assert.deepEqual(of("冬"), ["1", "50"]);
  await assert.rejects(s.renameList({ id: "7", name: "冬" }, "空"), /已经有/);
  await s.renameList({ id: "7", name: "冬" }, "冬夜");
  assert.deepEqual(st.lists.map((x) => x.name).sort(), ["冬夜", "空"].sort());
  await s.removeList({ id: "8", name: "空" });
  assert.deepEqual(st.lists.map((x) => x.name), ["冬夜"]);
  await assert.rejects(s.list({ id: "nie" }), /已经没有/);
});

test("a list from elsewhere: looked at, put into the queue, kept as several", async (t) => {
  const { base, seen, st } = await site(t, { door: false });
  const s = open(t, base);
  s.watch(true);
  await until(() => s.phase === "on");
  const found = await s.peek({ link: "分享歌单: 冬日 https://music.163.com/#/playlist?id=230230&userid=1 (来自@网易云音乐)" });
  assert.deepEqual([found.name, found.from, found.foreign, found.songs.length], ["冬日循环", "网易云", false, 230]);
  assert.ok(seen.includes("GET /api/music/playlist/230230?platform=netease"));
  const keys = found.songs.map((x) => x.key);
  assert.deepEqual(await s.saveAll({ keys, name: "冬日" }), { exists: false });
  await until(() => s.finished?.words.includes("分成 2 张"));
  assert.deepEqual(st.lists.filter((x) => x.name.startsWith("冬日")).map((x) => [x.name, x.songs.length]), [["冬日 1", 200], ["冬日 2", 30]]);
  assert.deepEqual(await s.saveAll({ keys, name: "冬日" }), { exists: true });
  s.addAll({ keys: keys.slice(0, 3), name: "冬日" });
  assert.throws(() => s.addAll({ keys, name: "冬日" }), /还没做完/);
  await until(() => !s.job && s.finished.words === "加了 3 首");
  assert.deepEqual(st.queue.slice(-3).map((x) => [x.id, x.orderedBy.n]), [["1000", "小雪"], ["1001", "小雪"], ["1002", "小雪"]]);
  s.addAll({ keys, name: "冬日", instead: true });
  await until(() => s.job?.done >= 2);
  s.stopWork();
  await until(() => !s.job);
  assert.ok(st.queue.length < 30 && st.queue[0].id === "1000", "stopped, and the old ones are gone");
  // Spotify: the same songs where the bot can play from.
  const other = await s.peek({ link: "https://open.spotify.com/intl-de/playlist/37i9dQZF1DX4sWSpwq3LiO?si=1" });
  assert.equal(other.foreign, true);
  assert.deepEqual(await s.saveAll({ keys: other.songs.map((x) => x.key), name: "Drive" }), { exists: false });
  await until(() => s.finished.words.startsWith("存好了 1 首"));
  assert.match(s.finished.words, /1 首没找到/);
  assert.deepEqual(st.lists.find((x) => x.name === "Drive").songs.map((x) => `${x.platform}:${x.id}`), ["netease:50"]);
  await assert.rejects(s.peek({ link: "https://example.com/x" }), /认不出/);
  await assert.rejects(s.peek({ link: "music.163.com/playlist?id=404404" }), /空的/);
});

test("links as people copy them", async () => {
  const of = (link) => { const x = readLink(link); return x && `${x.platform} ${x.kind} ${x.id}`; };
  assert.equal(of("https://music.163.com/playlist/123456/99/?userid=1"), "netease playlist 123456");
  assert.equal(of("https://y.music.163.com/m/playlist?app_version=8&id=777777&dlt=1"), "netease playlist 777777");
  assert.equal(of("https://music.163.com/#/album?id=3200"), "netease album 3200");
  assert.equal(of("https://y.qq.com/n/ryqq/playlist/8052190267"), "qq playlist 8052190267");
  assert.equal(of("https://i.y.qq.com/n2/m/share/details/taoge.html?hosteuin=x&id=8052190267"), "qq playlist 8052190267");
  assert.equal(of("https://www.youtube.com/watch?v=abc&list=PLabcdefghij_-1"), "youtube playlist PLabcdefghij_-1");
  assert.equal(of("spotify:playlist:37i9dQZF1DX4sWSpwq3LiO"), "spotify playlist 37i9dQZF1DX4sWSpwq3LiO");
  assert.equal(of("14343682292"), "netease playlist 14343682292");
  for (const no of ["", "你好", "https://example.com/playlist?id=123456", "1234"]) assert.equal(of(no), null, no);
  // Short ones lead on; and nowhere but to where they should.
  const asked = [];
  const answers = { "https://163cn.tv/abc": "https://y.music.163.com/m/playlist?id=555555", "https://c6.y.qq.com/base/fcgi-bin/u?__=x": "http://192.168.1.1/" };
  const fetcher = async (url) => { asked.push(url); return { headers: new Headers(answers[url] ? { location: answers[url] } : {}), text: async () => "" }; };
  assert.deepEqual(await followLink("看看 http://163cn.tv/abc（来自网易云）", fetcher), { platform: "netease", kind: "playlist", id: "555555" });
  assert.equal(await followLink("https://c6.y.qq.com/base/fcgi-bin/u?__=x", fetcher), null);
  assert.deepEqual(asked, ["https://163cn.tv/abc", "https://c6.y.qq.com/base/fcgi-bin/u?__=x"]);
});

test("the same song at another place", () => {
  const at = (name, artist, duration, id = name) => ({ id, name, artist, duration });
  const wanted = at("初雪 (feat. 远山)", "北窗, 远山", 200);
  assert.equal(sameSong(wanted, [at("初雪", "别人", 260), at("初雪（Live）", "北窗", 281), at("初雪", "北窗 / 远山", 201, "it")]).id, "it");
  assert.equal(sameSong(wanted, [at("初雪", "别人", 201, "same length")]).id, "same length");
  assert.equal(sameSong(wanted, [at("初雪", "别人", 240), at("雪", "北窗", 200)]), null);
  assert.equal(sameSong(at("Cold Water", "Northern Lights", 0), [at("cold water!", "northern lights", 0, "it")]).id, "it");
});

const TIMED = '{"t":0,"c":[{"tx":"x"}]}\n[1400,1500](1400,300,0)第(1700,1200,0)一\n[3100,900](3100,400,0)Hello (3500,500,0)you (oh)\n[6000,900](6000,900,0)雪';
test("word by word: NetEase and Kugou, put to the lines or left alone", () => {
  const timed = readWords(TIMED);
  assert.deepEqual(timed.map((x) => x.words), [[[1.4, 0.3, "第"], [1.7, 1.2, "一"]], [[3.1, 0.4, "Hello "], [3.5, 0.5, "you (oh)"]], [[6, 0.9, "雪"]]]);
  const file = krc("\ufeff[ar:x]\r\n[0,900]<0,400,0>词：<400,500,0>某人\r\n[1400,1500]<0,300,0>第<300,1200,0>一\r\n[3100,900]<0,400,0>Hello <400,500,0>you (oh)\r\n[6000,900]<0,900,0>雪");
  assert.deepEqual(openKrc(file).slice(1), timed, "the same, though written otherwise");
  for (const bad of ["", null, "a3JjMQ==", Buffer.from("[1,2]x").toString("base64")]) assert.deepEqual(openKrc(bad), []);
  const lines = [{ time: 0, text: "词 : 某人", translation: "" }, { time: 1.5, text: "第一", translation: "first" }, { time: 3, text: "hello you, oh", translation: "" }, { time: 6.1, text: "雪", translation: "snow" }];
  const same = addWords(lines, openKrc(file));
  assert.deepEqual(same.map((x) => [x.time, x.text, x.translation]), [[1.4, "第一", "first"], [3.1, "Hello you (oh)", ""], [6, "雪", "snow"]]);
  // Another version of the recording, five seconds later: all of it moves. Other characters do not matter.
  const later = lines.map((x) => ({ ...x, time: x.time + 5 }));
  assert.ok(Math.abs(addWords(later, timed, false)[0].words[1][0] - 6.7) < 0.25);
  const chant = (from, gaps, text) => { let t = from; return gaps.map((gap, i) => { t += gap; return { time: t, end: t + 1, text: `${text} ${i}`, translation: "", words: [[t, 1, `${text} ${i}`]] }; }); };
  const gaps = [3, 4.1, 2.7, 6, 3.3, 5.2, 2.2, 7.4];
  assert.equal(addWords(chant(9, gaps, "風"), chant(2, gaps, "风"), false).length, 8);
  // Two lines there for one here, and not quite at the same time.
  const halves = [[9.7, "想把自己"], [11.4, "放进冰箱"], [14.2, "我来帮你"], [15.9, "感受凉爽"], [18.7, "就是现在"], [20.4, "放大招了"]].map(([time, text]) => ({ time, end: time + 1.5, words: [...text].map((x, i) => [time + i * 0.2, 0.2, x]) }));
  assert.equal(addWords([{ time: 9.42, text: "想把自己放进冰箱" }, { time: 14.13, text: "我来帮你感受凉爽" }, { time: 18.94, text: "就是现在 放大招了" }], halves, false).length, 6);
  // Another recording: the lines do not keep their distance.
  assert.equal(addWords(chant(9, gaps, "风"), chant(2, [...gaps].reverse(), "雨"), false), null);
  assert.equal(addWords([], timed, false), null);
  assert.equal(addWords(lines, readWords("")), null);
  assert.equal(addWords([], timed)[1].text, "Hello you (oh)");
});

test("a guess for songs that nobody has timed", () => {
  const [credit, first, second, last, sign] = guessWords([{ time: 0, text: "作词 : 某人" }, { time: 10, text: "雪落下来，" }, { time: 12, text: "Slowly falling (oh)" }, { time: 30, text: "很慢" }, { time: 40, text: "♪" }], 60);
  assert.equal(credit.words, undefined);
  assert.equal(sign.words, undefined);
  assert.deepEqual(first.words.map((w) => w[2]), ["雪", "落", "下", "来，"]);
  assert.equal(first.words[0][0], 10);
  assert.ok(first.end > 11.7 && first.end <= 12, "it fills the time of its line");
  assert.deepEqual(second.words.map((w) => w[2]), ["Slowly ", "falling ", "(oh)"]);
  assert.ok(second.end < 16, "a long pause is a pause");
  assert.ok(last.words[1][1] > last.words[0][1]);
  for (const { words } of [first, second, last]) words.forEach((w, i) => assert.ok(i === 0 || Math.abs(words[i - 1][0] + words[i - 1][1] - w[0]) < 0.01));
});

test("the words of a song: from NetEase, else from Kugou, else there is the guess", async (t) => {
  const { base, seen } = await site(t, { door: false });
  const s = open(t, base);
  s.wordsFrom = { netease: base, kugou: base };
  s.watch(true);
  await until(() => s.phase === "on" && s.sources.some((x) => x.id === "kugou"));
  const lines = await s.words("netease:2");
  assert.deepEqual([lines[0].text, lines[0].words[0]], ["一", [1.4, 1.2, "一"]]);
  assert.ok(seen.some((x) => x.startsWith("GET /api/song/lyric/v1?id=2&")) && !seen.some((x) => x.startsWith("GET /search")));
  const other = await s.words("netease:3"); // not there: Kugou, by the file that the site's search finds
  assert.ok(seen.some((x) => x.startsWith("GET /search?") && x.endsWith("&duration=200000&hash=0123456789abcdef0123456789abcdef")));
  assert.deepEqual(other.map((x) => [x.text, x.words.length, x.time]), [["一", 1, 1.5], ["二", 1, 3]], "moved by the second that it begins earlier");
  assert.equal(await s.words("netease:1"), null);
  assert.deepEqual((await s.guessed("netease:1")).map((x) => x.words.length), [1, 1]);
  assert.equal(await s.words("netease:nie"), null);
});

test("the flake comes down when a word begins", () => {
  const times = [1, 1.2, 3, 10];
  const at = (seconds) => { const x = hop(times, seconds); return [x.from, x.to, Math.round(x.p * 100) / 100]; };
  assert.deepEqual([at(0), at(0.99)], [[0, 0, 0], [0, 0, 0]]);
  assert.deepEqual([at(1), at(1.1), at(1.2)], [[0, 0, 0], [0, 1, 0.5], [1, 1, 0]]);
  assert.deepEqual([at(2.5), at(2.79), at(3)], [[1, 1, 0], [1, 2, 0.5], [2, 2, 0]]);
  assert.deepEqual([at(5), at(99)], [[2, 2, 0], [3, 3, 0]]);
  assert.ok(Math.abs(hop(times, 2.79).high - 1) < 1e-9);
});

test("nothing of the flake jumps from one picture to the next", () => {
  const times = [1, 1.2, 1.65, 2.12, 2.6, 3.5, 3.9, 9, 9.42, 9.86, 10.04];
  const most = { place: 0.05, high: 0.17, flat: 0.04, turn: 1.6, bob: 0.06 };
  let before = null;
  for (let s = 0; s < 13; s += 1 / 120) {
    const x = hop(times, s);
    assert.ok(Object.values(x).every(Number.isFinite), `at ${s}`);
    const now = { place: x.from + (x.to - x.from) * x.p, high: x.high, flat: x.flat, turn: x.turn, bob: x.bob };
    for (const key of Object.keys(before ?? {})) {
      const off = Math.abs(now[key] - before[key]);
      const step = key === "turn" ? Math.min(off % 60, 60 - (off % 60)) : off; // a sixth of a turn looks the same
      assert.ok(step <= most[key], `${key} leaps by ${step} at ${s.toFixed(3)}`);
    }
    before = now;
  }
});

test("the time of the song runs evenly, whatever the buffer does", () => {
  const clock = steadyClock();
  assert.equal(clock(50, 0, true), 50);
  let shown = 50;
  const buffers = [0, 0.18, -0.1, 0.25, 0.05];
  for (let i = 1; i <= 600; i += 1) {
    const now = i * (1000 / 60);
    const next = clock(50 + now / 1000 - buffers[Math.floor(i / 60) % 5], now, true);
    assert.ok(next >= shown && next - shown < 0.0215, `frame ${i}: ${next - shown}`);
    shown = next;
  }
  assert.ok(Math.abs(shown - (60 - 0.05)) < 0.3);
  assert.equal(clock(120, 10_016, true), 120, "somebody has jumped in the song");
  assert.equal(clock(119.7, 10_032, false), 119.7, "it stands still: exactly there");
  // At the end the place stays, and so does this: it does not run on and leap back.
  const end = steadyClock();
  let last = end(200, 0, true);
  for (let i = 1; i <= 600; i += 1) { const next = end(200, i * (1000 / 60), true); assert.ok(next >= last && next < 200.8); last = next; }
});

test("words that come too fast are passed over", () => {
  assert.deepEqual(landings([[1, 1.1, 1.2, 1.5], [], [1.55, 1.8], [5]]), [[0, 0], [0, 2], [2, 0], [2, 1], [3, 0]]);
  assert.deepEqual(landings([]), []);
});

test("while nobody looks at the page it is asked rarely, and only when the phone shows the song", async (t) => {
  const { base, seen } = await site(t, { door: false });
  const songs = open(t, base);
  await new Promise((r) => { setTimeout(r, 60); });
  assert.equal(seen.length, 0);
  songs.follow(true);
  await until(() => songs.player?.song);
  const count = seen.length;
  await new Promise((r) => { setTimeout(r, 300); });
  assert.ok(seen.length <= count + 3, "then it waits for the end of the song");
  const before = seen.length;
  songs.nudge();
  await until(() => seen.length > before, "the bot has a new name");
  songs.follow(false);
  const last = seen.length;
  songs.nudge();
  await new Promise((r) => { setTimeout(r, 1000); });
  assert.ok(seen.length <= last + 2);
});

test("the AI of the site picks, the songs are looked for, and what was shared is found", async (t) => {
  const { base } = await site(t, { door: false });
  const songs = open(t, base);
  songs.wordsFrom = { netease: base, kugou: base };
  songs.watch(true);
  await until(() => songs.player?.song);
  assert.deepEqual(await songs.ai(), { there: true, model: "flash" });
  const { say, picks } = await songs.askAi([{ role: "user", content: "安静的" }]);
  assert.deepEqual([say, picks.length], ["来了", 2]);
  assert.equal((await songs.find(picks[0])).name, "歌 51");
  assert.equal(await songs.find(picks[1]), null);
  await assert.rejects(songs.askAi([{ role: "user", content: "坏" }]), /额度用完了/);
  await assert.rejects(songs.askAi([]), /想听什么/);
  assert.equal((await songs.shared("分享北窗的单曲《歌 52》: https://music.163.com/song?id=52 (来自@网易云音乐)")).song.name, "歌 52");
  assert.deepEqual(await songs.shared("https://music.163.com/playlist?id=123456"), { kind: "list" });
  assert.deepEqual(await songs.shared("晚上好"), { kind: "words", song: null });
});
