// Stickers and pictures: kept on this device, put on the server once, and what
// happens when the server refuses. On both kinds of file storage.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { Pictures } from "../src/gui/pictures.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { StickerBox } from "../src/gui/stickers.mjs";
import { StandIn, connectTo, tidy, until } from "../scripts/stand-in.mjs";

const PNG = (n) => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(40, n)]);
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-stickers-"));
  t.after(() => tidy(dir));
  return dir;
};

/** Two people on a stand-in server, each with a device of their own. */
async function two(t, options) {
  const server = new StandIn(options);
  await server.listen();
  server.channels.set(2n, { id: 2n, parentID: 0n, order: 1n, name: "听歌", isPermanent: true });
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).startsWith("http://127.0.0.1") ? real(url, init) : server.fetch(url, init));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-stickers-"));
  const clients = [];
  for (const nickname of ["a", "b"]) {
    const c = new GuiController({ store: new AppStore(path.join(dir, nickname, "config.json")), loadAudio: false, appVersion: "test", platform: "test" });
    c.connect = connectTo(server);
    await c.connect({ nickname, address: "stand.in" });
    clients.push(c);
  }
  t.after(async () => {
    globalThis.fetch = real;
    for (const c of clients) await c.close();
    await server.close();
    await tidy(dir);
  });
  return { server, a: clients[0], b: clients[1] };
}

const commands = (server) => {
  const seen = [];
  const run = server.run.bind(server);
  server.run = (me, request) => { seen.push(request.command); return run(me, request); };
  return seen;
};

test("the box on this device: newest first, the same picture once, only pictures", (t) => {
  const box = new StickerBox(path.join(temp(t), "stickers"));
  assert.deepEqual(box.list(), []);
  const one = box.add(PNG(1));
  fs.utimesSync(path.join(box.dir, box.find(one.id).name), 1000, 1000);
  const two = box.add(PNG(2));
  assert.deepEqual(box.list().map((s) => s.id), [two.id, one.id]);
  assert.deepEqual(box.add(PNG(1)), { id: one.id, already: true });
  assert.deepEqual(box.list().map((s) => s.id), [one.id, two.id], "adding it again moves it to the front");
  assert.deepEqual(box.read(one.id).data, PNG(1));
  assert.equal(box.read(one.id).type, "image/png");
  box.remove(one.id);
  assert.throws(() => box.read(one.id), /不在了/);
  assert.throws(() => box.read("../../config"), /不在了/);
  assert.throws(() => box.add(Buffer.from("<svg onload=alert(1)>")), /PNG/);
  assert.throws(() => box.add(Buffer.concat([PNG(3), Buffer.alloc(2 * 1024 * 1024)])), /太大/);
});

for (const ts6 of [false, true]) {
  const kind = ts6 ? "S3" : "TS3";
  test(`${kind}: a sticker goes to the server once and can be seen by others`, async (t) => {
    const { server, a, b } = await two(t, { ts6 });
    const { id } = a.stickers.add(PNG(7));
    const place = await a.action("sticker-place", { id });
    assert.deepEqual(place, { channelID: 1, folder: "/stickers/sent", name: `sticker-${id}.png`, size: PNG(7).length });
    const seen = commands(server);
    assert.deepEqual(await a.action("sticker-place", { id }), place);
    assert.deepEqual(seen, [], "known: nothing is asked again");
    // Somebody else has the same picture: found, not sent again.
    b.stickers.add(PNG(7));
    assert.deepEqual(await b.action("sticker-place", { id }), place);
    assert.ok(!seen.some((c) => /initupload|presigned/.test(c)), seen.join(" "));
    const data = await b.pictures.get(b.client, { channelID: 1, file: `${place.folder}/${place.name}`, version: "same" });
    assert.deepEqual(data, PNG(7));
  });

  test(`${kind}: the shared collection`, async (t) => {
    const { a, b } = await two(t, { ts6 });
    assert.deepEqual((await a.action("server-stickers")).files, [], "nothing there yet, not even the folder");
    const { id } = a.stickers.add(PNG(9));
    assert.equal((await a.action("sticker-share", { id })).already, false);
    assert.equal((await a.action("sticker-share", { id })).already, true);
    const list = await b.action("server-stickers");
    assert.deepEqual([list.channelID, list.folder, list.files.map((f) => f.name)], [1, "/stickers", [`sticker-${id}.png`]]);
    assert.equal((await a.action("sticker-place", { id })).folder, "/stickers", "what is shared is not sent a second time");
    await a.action("sticker-share", { id: a.stickers.add(PNG(10)).id });
    await a.action("sticker-place", { id: a.stickers.add(PNG(11)).id }); // makes the folder for sent ones
    assert.equal((await b.action("server-stickers")).files.length, 2, "sent ones are not in the collection");
    await b.action("server-sticker-remove", { name: `sticker-${id}.png` });
    assert.equal((await a.action("server-stickers")).files.length, 1);
    await assert.rejects(b.action("server-sticker-remove", { name: "../a.png" }), /名字不正确/);
  });
}

test("not allowed in the default channel: the files of our own channel are used", async (t) => {
  const { server, a } = await two(t, { ts6: false });
  a.client.view.clients.get(1).channelID = 2n;
  const upload = server.ftinitupload.bind(server);
  server.ftinitupload = (p) => {
    if (p.cid === 1n) throw new ServerError(ErrorCode.PermissionsClientInsufficient, "insufficient client permissions");
    return upload(p);
  };
  const { id } = a.stickers.add(PNG(5));
  assert.deepEqual(await a.action("sticker-place", { id }), { channelID: 2, folder: "/", name: `sticker-${id}.png`, size: PNG(5).length });
  await assert.rejects(a.action("sticker-share", { id }), /没有权限/);
});

test("a folder that may not be made is named as the reason", async (t) => {
  const { server, a } = await two(t, { ts6: false, deny: ["ftcreatedir"] });
  server.ftinitupload = () => { throw new ServerError(ErrorCode.FileIOError, "file input/output error"); };
  await assert.rejects(a.action("sticker-share", { id: a.stickers.add(PNG(5)).id }), /没有权限/);
});

test("pictures: one download for all who ask, kept by version, dropped when nobody waits", async (t) => {
  const { server, a } = await two(t, { ts6: false });
  server.files.set("1 /a.png", PNG(1));
  const seen = commands(server);
  const ask = (version, signal) => a.pictures.get(a.client, { channelID: 1, file: "/a.png", version }, signal);
  const [x, y] = await Promise.all([ask("1"), ask("1")]);
  assert.deepEqual([x, y], [PNG(1), PNG(1)]);
  assert.equal(seen.filter((c) => c === "ftinitdownload").length, 1);
  const kept = () => (fs.existsSync(a.pictures.dir) ? fs.readdirSync(a.pictures.dir).filter((name) => !name.endsWith(".tmp")) : []);
  await until(() => kept().length === 1, "kept on the disk");
  assert.deepEqual(await new Pictures(a.pictures.dir).get(a.client, { channelID: 1, file: "/a.png", version: "1" }), PNG(1), "from the disk after a restart");
  assert.equal(seen.filter((c) => c === "ftinitdownload").length, 1);
  server.files.set("1 /a.png", PNG(2));
  assert.deepEqual(await ask("2"), PNG(2), "a new version is fetched");
  // Three run, the fourth waits; its page is gone before its turn.
  for (const n of [1, 2, 3, 4]) server.files.set(`1 /${n}.png`, PNG(n));
  const gone = new AbortController();
  const running = [1, 2, 3].map((n) => a.pictures.get(a.client, { channelID: 1, file: `/${n}.png` }));
  const fourth = assert.rejects(a.pictures.get(a.client, { channelID: 1, file: "/4.png" }, gone.signal), /不需要/);
  gone.abort();
  await Promise.all(running);
  await fourth;
  await assert.rejects(ask("missing", null).then(() => a.pictures.get(a.client, { channelID: 1, file: "/none.png" })), /not found/);
});

test("the kept pictures stay under their limit, the longest unused go first", async (t) => {
  const dir = path.join(temp(t), "pictures");
  const pictures = new Pictures(dir, { maxBytes: 200 });
  const { server, a } = await two(t, { ts6: false });
  for (const n of [1, 2, 3, 4, 5, 6]) {
    server.files.set(`1 /${n}.png`, PNG(n));
    await pictures.get(a.client, { channelID: 1, file: `/${n}.png`, version: "1" });
  }
  const sizes = () => fs.readdirSync(dir).map((name) => fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.size ?? 0);
  await until(() => sizes().reduce((x, y) => x + y, 0) <= 200, "under the limit");
  assert.ok(sizes().length >= 2);
});

test("HTTP: stickers in and out, pictures shown by what they are", async (t) => {
  const { server, a } = await two(t, { ts6: false });
  const gui = await createGuiServer({ controller: a, port: 0 });
  t.after(() => gui.close());
  const post = (address, body) => fetch(`${gui.url}${address}`, { method: "POST", body });
  const added = await (await post("/api/sticker", PNG(3))).json();
  assert.equal(added.ok, true);
  const shown = await fetch(`${gui.url}/api/sticker?id=${added.id}`);
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.match(shown.headers.get("cache-control"), /immutable/);
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), PNG(3));
  assert.equal((await fetch(`${gui.url}/api/sticker?id=nothing`)).status, 400);
  assert.equal((await post("/api/sticker", Buffer.from("<svg/>"))).status, 400);
  assert.equal((await post("/api/sticker", Buffer.alloc(3 * 1024 * 1024))).status, 413);
  assert.equal((await (await post("/api/sticker?to=server", PNG(3))).json()).already, false);
  const file = (name, more = "") => fetch(`${gui.url}/api/file?channel=1&path=${encodeURIComponent(name)}&view=1${more}`);
  const picture = await file(`/stickers/sticker-${added.id}.png`, "&v=same");
  assert.equal(picture.headers.get("content-type"), "image/png");
  assert.match(picture.headers.get("cache-control"), /immutable/);
  assert.match((await file(`/stickers/sticker-${added.id}.png`)).headers.get("cache-control"), /max-age=600/);
  server.files.set("1 /page.png", Buffer.from("<html><script>alert(1)</script></html>"));
  assert.equal((await file("/page.png")).status, 415, "a page that calls itself a picture is not sent");
  assert.equal((await file("/page.html")).status, 415);
});
