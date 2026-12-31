// Videos from the chat: fetched once, played while they come, in any order.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { readRange, videoType } from "../src/gui/videos.mjs";
import { StandIn, connectTo, tidy, until } from "../scripts/stand-in.mjs";

test("ranges and names", () => {
  assert.deepEqual(readRange("bytes=0-", 10), { start: 0, end: 9 });
  assert.deepEqual(readRange("bytes=2-4", 10), { start: 2, end: 4 });
  assert.deepEqual(readRange("bytes=2-400", 10), { start: 2, end: 9 });
  assert.deepEqual(readRange("bytes=-3", 10), { start: 7, end: 9 });
  assert.deepEqual([readRange(undefined, 10), readRange("bytes=-", 10), readRange("bytes=1-2,4-5", 10)], [null, null, null]);
  assert.deepEqual([readRange("bytes=10-", 10), readRange("bytes=5-4", 10)], [false, false]);
  assert.deepEqual([videoType("/a/B.MP4"), videoType("x.webm"), videoType("x.exe"), videoType("mp4")], ["video/mp4", "video/webm", null, null]);
});

const SIZE = 3 * 1024 * 1024 + 17;

async function setUp(t, options, change = (body) => body) {
  const server = new StandIn(options);
  await server.listen();
  const real = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1")) return real(url, init);
    const answer = await server.fetch(url, init);
    if ((init?.method ?? "GET") !== "GET") return answer;
    fetched += 1;
    return change(answer, init);
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-videos-"));
  const c = new GuiController({ store: new AppStore(path.join(dir, "config.json")), loadAudio: false, appVersion: "test", platform: "test" });
  c.connect = connectTo(server);
  c.videos.patienceMs = 60;
  await c.connect({ nickname: "a", address: "stand.in" });
  const gui = await createGuiServer({ controller: c, port: 0 });
  t.after(async () => {
    globalThis.fetch = real;
    await gui.close();
    await c.close();
    await server.close();
    await tidy(dir);
  });
  const get = (range, extra = "") => real(`${gui.url}/api/file?channel=1&path=${encodeURIComponent("/片.mp4")}&play=1&size=${SIZE}&v=1${extra}`, range ? { headers: { Range: range } } : {});
  return { server, c, gui, get, dir: path.join(dir, "videos"), fetched: () => fetched };
}
const bytes = async (res) => Buffer.from(await res.arrayBuffer());

test("a player gets what it asks for, and the server is asked once", async (t) => {
  const { server, get, dir, fetched, gui } = await setUp(t, { ts6: true });
  const film = randomBytes(SIZE);
  server.objects.set("1/片.mp4", { data: film, at: new Date().toISOString() });
  const [all, middle] = await Promise.all([get("bytes=0-"), get("bytes=2000000-2000099")]);
  assert.deepEqual([all.status, all.headers.get("content-range"), all.headers.get("content-type"), all.headers.get("accept-ranges")], [206, `bytes 0-${SIZE - 1}/${SIZE}`, "video/mp4", "bytes"]);
  assert.ok((await bytes(all)).equals(film));
  assert.ok((await bytes(middle)).equals(film.subarray(2000000, 2000100)));
  assert.ok((await bytes(await get("bytes=-10"))).equals(film.subarray(-10)));
  const whole = await get();
  assert.deepEqual([whole.status, (await bytes(whole)).equals(film)], [200, true]);
  assert.equal((await get(`bytes=${SIZE}-`)).status, 416);
  assert.equal(fetched(), 1, "kept on this device");
  assert.deepEqual(fs.readdirSync(dir).length, 1);
  assert.equal((await fetch(`${gui.url}/api/file?channel=1&path=${encodeURIComponent("/a.exe")}&play=1`)).status, 415);
});

/** The first half comes at once, the rest when the test says so. */
const slow = (film, gate) => (answer, init) => new Response(new ReadableStream({
  async start(out) {
    init?.signal?.addEventListener("abort", () => { try { out.error(new Error("aborted")); } catch { /* over */ } });
    out.enqueue(new Uint8Array(film.subarray(0, SIZE / 2)));
    await gate.open;
    try { out.enqueue(new Uint8Array(film.subarray(Math.floor(SIZE / 2)))); out.close(); } catch { /* nobody listens any more */ }
  },
}), { status: 200, headers: { "content-length": String(SIZE) } });
const gate = () => { let go; const open = new Promise((resolve) => { go = resolve; }); return { open, go }; };

test("it plays while it is still coming", async (t) => {
  const film = randomBytes(SIZE);
  const g = gate();
  const { server, get } = await setUp(t, { ts6: true }, slow(film, g));
  server.objects.set("1/片.mp4", { data: film, at: new Date().toISOString() });
  assert.ok((await bytes(await get("bytes=1000-1999"))).equals(film.subarray(1000, 2000)), "the part that is here");
  let late = null;
  const end = get("bytes=-50").then(bytes).then((b) => { late = b; });
  await new Promise((resolve) => { setTimeout(resolve, 40); });
  assert.equal(late, null, "the end is not here yet");
  g.go();
  await end;
  assert.ok(late.equals(film.subarray(-50)));
});

test("closed halfway: the download ends and leaves nothing behind", async (t) => {
  const film = randomBytes(SIZE);
  const g = gate();
  const { server, get, dir, c } = await setUp(t, { ts6: true }, slow(film, g));
  server.objects.set("1/片.mp4", { data: film, at: new Date().toISOString() });
  await bytes(await get("bytes=0-99"));
  assert.ok(fs.readdirSync(dir)[0].endsWith(".part"));
  await until(() => fs.readdirSync(dir).length === 0, "the half file is gone");
  assert.equal(c.videos.isIdle, true);
  g.go();
});

test("a file that is not there says so", async (t) => {
  const { get } = await setUp(t, { ts6: true });
  const answer = await get("bytes=0-");
  assert.ok(answer.status >= 400);
  assert.match((await answer.json()).error, /[\u4e00-\u9fff]/);
});

test("the storage of a TeamSpeak 3 server", async (t) => {
  const { c, get } = await setUp(t, { ts6: false });
  const film = randomBytes(SIZE);
  const { putFile } = await import("../src/gui/file-store.mjs");
  await putFile(c.client, 1, "/片.mp4", film, { size: film.length });
  assert.ok((await bytes(await get("bytes=5-5000"))).equals(film.subarray(5, 5001)));
});

test("only so much is kept, the longest unused goes first", async (t) => {
  const { server, c, get, dir } = await setUp(t, { ts6: true });
  server.objects.set("1/片.mp4", { data: randomBytes(SIZE), at: new Date().toISOString() });
  c.videos.maxBytes = SIZE * 1.5;
  await bytes(await get("bytes=0-"));
  const [first] = fs.readdirSync(dir);
  fs.utimesSync(path.join(dir, first), 1000, 1000);
  await bytes(await get("bytes=0-", "2"));
  await until(() => fs.readdirSync(dir).length === 1);
  assert.notEqual(fs.readdirSync(dir)[0], first);
});
