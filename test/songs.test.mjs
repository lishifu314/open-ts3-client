import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { WebSocketServer } from "ws";
import { SongSite, coverAddress, rightsOf } from "../src/gui/song-site.mjs";
import { clientOf, heardBot, lineAt, minutes, placeOf, playingHere } from "../gui/ui/song-time.js";

const person = (id, nickname, channelID = 1, type = 0) => ({ id, nickname, channelID, type });

test("the bot is found among the people by its name, also behind a song", () => {
  const bot = { name: "陶吉吉" };
  assert.equal(clientOf(bot, [person(1, "阿泽"), person(2, "陶吉吉")]).id, 2);
  assert.equal(clientOf(bot, [person(1, "陶吉吉的朋友"), person(2, "♪ 初雪 - 北窗 - 陶吉吉")]).id, 2);
  assert.equal(clientOf(bot, [person(1, "陶吉吉", 1, 1)]), null, "no query clients");
  assert.equal(clientOf({ name: "" }, [person(1, "x")]), null);
});

test("we hear the bot of our channel, and rather the one that plays", () => {
  const song = { key: "a:1", name: "x" };
  const state = { self: { channelID: 5 }, clients: [person(1, "A", 5), person(2, "B", 5), person(3, "C", 6)], songs: { bots: [{ id: "a", name: "A", song, paused: true }, { id: "b", name: "B", song, playing: true }, { id: "c", name: "C", song, playing: true }] } };
  assert.equal(heardBot(state).id, "b");
  assert.equal(playingHere(state).length, 3);
  state.self.channelID = 9;
  assert.equal(heardBot(state), null);
  assert.equal(heardBot({}), null);
});

test("the place in the song runs while it plays and ends with the song", () => {
  const bot = { elapsed: 10, at: 1000, duration: 12, playing: true };
  assert.equal(placeOf(bot, 2500), 11.5);
  assert.equal(placeOf(bot, 60_000), 12);
  assert.equal(placeOf({ ...bot, playing: false }, 60_000), 10);
  const lines = [{ time: 2 }, { time: 5 }, { time: 5 }, { time: 9 }];
  assert.deepEqual([0, 2, 4.9, 5, 8, 100].map((t) => lineAt(lines, t)), [-1, 0, 0, 2, 2, 3]);
  assert.equal(lineAt([], 3), -1);
  assert.deepEqual([0, 9.9, 60, 187].map(minutes), ["0:00", "0:09", "1:00", "3:07"]);
});

test("covers: only web addresses, a small size, and nothing in the own network", () => {
  const site = "https://music.example";
  assert.equal(coverAddress("http://p1.music.126.net/a.jpg", site), "http://p1.music.126.net/a.jpg?param=500y500");
  assert.equal(coverAddress("/covers/1.jpg", site), "https://music.example/covers/1.jpg");
  assert.equal(coverAddress("https://i0.hdslb.com/x.png", site), "https://i0.hdslb.com/x.png");
  for (const bad of ["file:///c:/x", "javascript:1", "http://192.168.1.1/x", "http://127.0.0.1/x", "http://[::1]/x", "http://localhost/x"]) assert.equal(coverAddress(bad, site), "", bad);
});

test("rights: a guest has what the site lets guests do", () => {
  assert.deepEqual(rightsOf({ role: "guest", guest: { transport: true, skip: false } }), { pause: true, seek: true, volume: true, next: false, prev: false, mode: false });
  assert.ok(Object.values(rightsOf({ role: "admin" })).every(Boolean));
  assert.ok(Object.values(rightsOf({ role: "member", capabilities: [] })).every((x) => !x));
  assert.ok(rightsOf({ role: "member", capabilities: ["player.control"] }).prev);
});

/** A song site as far as we use it. */
async function site(t, { guests = true } = {}) {
  const seen = [];
  const status = { id: "b1", name: "陶吉吉", connected: true, playing: true, paused: false, currentSong: { id: "7", name: "初雪", artist: "北窗", platform: "netease", duration: 100, coverUrl: "/c.png" }, volume: 50, playMode: "seq", elapsed: 3 };
  const guest = { transport: true, skip: true };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      const send = (code, data, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(data)); };
      const known = /tsmb_session=abc/.test(req.headers.cookie ?? "");
      seen.push(`${req.method} ${req.url}`);
      if (req.url === "/api/session/needs-setup") return send(200, { needsSetup: false, guestAllowed: guests });
      if (req.url === "/api/session/guest") return guests ? send(200, { role: "guest" }, { "Set-Cookie": "tsmb_session=abc; Path=/; HttpOnly" }) : send(403, { error: "guest mode disabled" });
      if (req.url === "/c.png") { res.end(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(20)])); return; }
      if (!known) return send(401, { error: "unauthenticated" });
      if (req.method === "POST" && req.headers.origin !== base) return send(403, { error: "bad origin" });
      if (req.url === "/api/session/me") return send(200, { role: "guest", guest });
      if (req.url === "/api/player/b1/queue") return send(200, { queue: [status.currentSong, { id: "8", name: "第二首", platform: "qq" }], status });
      if (req.url === "/api/player/b1/elapsed") return send(200, { elapsed: status.elapsed });
      if (req.url === "/api/player/b1/next") return guest.skip ? send(200, {}) : send(403, { error: "forbidden" });
      if (req.url === "/api/player/b1/seek") { status.elapsed = JSON.parse(body).position; return send(200, {}); }
      if (req.url.startsWith("/api/music/lyrics/7?platform=netease")) return send(200, { lyrics: [{ time: 9, text: "后" }, { time: 1, text: "先", translation: "first" }, { time: "x", text: "坏" }] });
      send(404, { error: "no" });
    });
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws, req) => { if (!/tsmb_session=abc/.test(req.headers.cookie ?? "")) ws.close(); else ws.send(JSON.stringify({ type: "init", bots: [status] })); });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const lines = [];
  const songs = new SongSite({ onLog: (line) => lines.push(line) });
  t.after(() => { songs.close(); wss.close(); server.closeAllConnections(); server.close(); });
  songs.open(`${base}/room`);
  const until = async (check) => { for (let i = 0; i < 100; i += 1) { if (check()) return; await new Promise((r) => { setTimeout(r, 20); }); } assert.fail(`waited too long, ${songs.phase}`); };
  return { songs, status, guest, seen, lines, until, tell: (message) => { for (const ws of wss.clients) ws.send(JSON.stringify(message)); }, cut: () => { for (const ws of wss.clients) ws.terminate(); } };
}

test("comes in as a guest, follows the bot, and gives orders", async (t) => {
  const { songs, status, guest, seen, until, tell } = await site(t);
  await until(() => songs.phase === "on" && songs.state().bots[0]?.queue.length === 2);
  const bot = () => songs.state().bots[0];
  assert.deepEqual([bot().song.key, bot().song.name, bot().duration, bot().playing], ["netease:7", "初雪", 100, true]);
  assert.deepEqual(await songs.lyrics("netease:7"), [{ time: 1, text: "先", translation: "first" }, { time: 9, text: "后", translation: "" }]);
  assert.equal((await songs.cover(bot().song.cover)).type, "image/png");
  assert.equal(await songs.cover("other"), null);
  await songs.order("b1", "seek", 42);
  assert.equal(bot().elapsed, 42);
  tell({ type: "stateChange", botId: "b1", status: { ...status, paused: true, playing: true }, queue: [status.currentSong] });
  await until(() => bot().paused);
  assert.equal(bot().playing, false);
  assert.equal(bot().queue.length, 1);
  guest.skip = false;
  await assert.rejects(songs.order("b1", "next"), /不让游客/);
  await until(() => songs.state().can.next === false);
  await assert.rejects(songs.order("b1", "explode"), /没有这个操作/);
  await assert.rejects(songs.order("nobody", "next"), /不在线/);
  tell({ type: "botRemoved", botId: "b1" });
  await until(() => songs.state().bots.length === 0);
  assert.equal(seen.filter((line) => line === "POST /api/session/guest").length, 1);
});

test("comes back after a cut, and stays away from a site without guests", async (t) => {
  const a = await site(t);
  await a.until(() => a.songs.phase === "on");
  a.cut();
  await a.until(() => a.songs.phase === "connecting");
  assert.equal(a.songs.state().bots.length, 1, "a short gap keeps the song on screen");
  const b = await site(t, { guests: false });
  await b.until(() => b.songs.phase === "guests");
  assert.equal(b.lines.length, 1);
  b.songs.close();
  assert.equal(b.songs.phase, "off");
});
