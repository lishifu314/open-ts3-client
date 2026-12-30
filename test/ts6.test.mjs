// TeamSpeak 6: files in a storage bucket and the messages of a screen share,
// between two clients on the stand-in server. Also the settings of 0.4.0.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GuiController } from "../src/gui/controller.mjs";
import { folderView } from "../src/gui/file-store.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { StandIn, connectTo } from "../scripts/stand-in.mjs";
import { hslHex, onWhite, toHsl, underText } from "../gui/ui/color.js";
import { addressKinds, describeWith, iceServers, isStrict, whyNot, wireSize } from "../gui/ui/ice.js";
import { MAX_COMMAND_LINE_BYTES } from "../node_modules/@honeybbq/teamspeak/dist/stream/wire.js";

const soon = () => new Promise((resolve) => { setTimeout(resolve, 20); });

async function two(t, options = { ts6: true }) {
  const server = new StandIn(options);
  await server.listen();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-ts6-"));
  const clients = [];
  for (const nickname of ["a", "b"]) {
    const c = new GuiController({ store: new AppStore(path.join(dir, `${nickname}.json`)), loadAudio: false, appVersion: "test", platform: "test" });
    c.connect = connectTo(server);
    await c.connect({ nickname, address: "stand.in" });
    c.signals = [];
    c.onSignal((m) => c.signals.push(m));
    clients.push(c);
  }
  t.after(async () => {
    for (const c of clients) await c.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { server, a: clients[0], b: clients[1] };
}

test("S3 paths are shown one folder at a time", () => {
  const at = new Date(1_790_000_000_000);
  const entries = [["/b.txt", 2], ["/a/one.txt", 3], ["/a/deep/two.txt", 4], ["/ab.txt", 5]].map(([p, size]) => ({ path: p, size, modifiedAt: at }));
  assert.deepEqual(folderView(entries, "/").map((f) => [f.name, f.folder, f.size]), [["a", true, 0], ["ab.txt", false, 5], ["b.txt", false, 2]]);
  assert.deepEqual(folderView(entries, "/a").map((f) => [f.name, f.folder]), [["deep", true], ["one.txt", false]]);
  assert.deepEqual(folderView(entries, "/none"), []);
});

test("screen share: request, offer, answer, candidates, end", async (t) => {
  const { a, b } = await two(t);
  assert.equal(a.getState().streams.supported, true);
  await a.action("share-start", { name: "屏幕", audio: true, source: "screen" });
  await soon();
  const [stream] = b.getState().streams.list;
  assert.equal(stream.name, "屏幕");
  const watching = b.action("share-watch", { stream: stream.id });
  await soon();
  const request = a.signals.find((m) => m.type === "request");
  assert.equal(request.auto, true, "someone in the same channel may watch at once");
  await a.action("share-accept", { viewer: request.viewer, offer: "v=0 offer" });
  assert.equal((await watching).offer, "v=0 offer");
  await b.action("share-answer", { stream: stream.id, answer: "v=0 answer" });
  await b.action("share-candidate", { stream: stream.id, candidate: { candidate: "candidate:1 1 udp 1 10.0.0.1 1 typ host", sdpMid: "0", sdpMLineIndex: 0 } });
  await soon();
  assert.equal(a.signals.find((m) => m.type === "answer").sdp, "v=0 answer");
  assert.equal(a.signals.find((m) => m.type === "candidate").viewer, request.viewer);
  assert.deepEqual(a.getState().streams.mine.viewers, [request.viewer]);
  await a.action("share-stop");
  await soon();
  assert.ok(b.signals.some((m) => m.type === "watch-ended"));
  assert.deepEqual(b.getState().streams.list, []);
});

test("screen share: asked first, and refused", async (t) => {
  const { a, b } = await two(t);
  await a.action("share-start", { name: "x", audio: false, source: "window", ask: true });
  await soon();
  const watching = assert.rejects(b.action("share-watch", { stream: b.getState().streams.list[0].id }), /没有同意/);
  await soon();
  const request = a.signals.find((m) => m.type === "request");
  assert.equal(request.auto, false);
  assert.deepEqual(a.getState().streams.mine.waiting, [request.viewer]);
  await a.action("share-deny", { viewer: request.viewer });
  await watching;
  assert.deepEqual(a.getState().streams.mine.viewers, []);
});

test("a TeamSpeak 3 server offers no screen share", async (t) => {
  const { a } = await two(t, {});
  assert.equal(a.getState().streams.supported, false);
  await assert.rejects(a.action("share-start", { name: "x" }));
});

test("the own channel message is shown once, though the server sends it back", async (t) => {
  const { a, b } = await two(t);
  await a.sendMessage("你好");
  await soon();
  assert.deepEqual(a.getState().chat.filter((m) => m.kind === "channel").map((m) => [m.text, m.self]), [["你好", true]]);
  assert.deepEqual(b.getState().chat.filter((m) => m.kind === "channel").map((m) => [m.text, m.self]), [["你好", false]]);
});

test("settings: colours, size and overlay are checked and kept", async (t) => {
  const { a } = await two(t);
  await a.setVoice({ snowColor: "#FF9EC7", uiScale: 115, overlay: "talking", overlayCorner: "br", closeToTray: true, stunServers: ["stun.example.net:3478"] });
  const kept = new AppStore(a.store.file).load().settings;
  assert.equal(kept.snowColor.toLowerCase(), "#ff9ec7");
  assert.equal(kept.uiScale, 115);
  assert.equal(kept.overlay, "talking");
  assert.equal(kept.closeToTray, true);
  await a.setVoice({ uiScale: 900, snowColor: "red; background: url(x)", overlay: "nonsense" }).catch(() => {});
  assert.ok(a.settings.uiScale <= 140);
  assert.match(a.settings.snowColor, /^(#[0-9a-f]{6})?$/i);
  assert.ok(["off", "talking", "all"].includes(a.settings.overlay));
});

test("colours: there and back, and white text stays readable on any button", () => {
  for (const hex of ["#ff8800", "#123456", "#00ff88", "#808080"]) {
    const [hue, s, l] = toHsl(hex);
    const back = hslHex(hue, s, l);
    for (const i of [1, 3, 5]) assert.ok(Math.abs(parseInt(back.slice(i, i + 2), 16) - parseInt(hex.slice(i, i + 2), 16)) <= 1, `${hex} ${back}`);
  }
  for (const hex of ["#ffffff", "#ffff00", "#00ffff", "#d9508f"]) assert.ok(onWhite(underText(hex, 3.4)) >= 3.4, hex);
});

const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(40, 7)]);

test("an admin sees avatars and who is muted, though the server's list has neither", async (t) => {
  for (const ts6 of [false, true]) {
    const { server, a, b } = await two(t, { admin: true, ts6 });
    const real = globalThis.fetch;
    if (ts6) globalThis.fetch = server.fetch;
    try {
      const { hash } = await b.setAvatar(png);
      server.people.get(b.client.clientID).isInputMuted = true;
      server.changed();
      await new Promise((resolve) => { setTimeout(resolve, 300); });
      assert.equal(a.getState().source, "query");
      const seen = a.getState().clients.find((c) => c.nickname === "b");
      assert.equal(seen.avatar, hash);
      assert.equal(seen.isInputMuted, true);
      assert.deepEqual((await a.getAvatar(seen.uid, hash)).data, png);
      const own = b.getState().clients.find((c) => c.nickname === "b");
      assert.equal(own.avatar, hash, "the own new avatar stays after the list is read again");
    } finally {
      globalThis.fetch = real;
    }
  }
});

test("commands refused as flooding go again: none is lost", async (t) => {
  const { server, a, b } = await two(t, { ts6: true, flood: { limit: 10, perSecond: 40 } });
  await a.action("share-start", { name: "x" });
  await soon();
  const [stream] = b.getState().streams.list;
  const watching = b.action("share-watch", { stream: stream.id });
  await soon();
  await a.action("share-accept", { viewer: a.signals.find((m) => m.type === "request").viewer, offer: "v=0" });
  await watching;
  await Promise.all(Array.from({ length: 40 }, (_, i) => b.action("share-candidate", { stream: stream.id, candidate: { candidate: `candidate:${i} 1 udp 1 10.0.0.${i} 1 typ host`, sdpMid: "0", sdpMLineIndex: 0 } })));
  await soon();
  assert.ok(server.refused > 0, "the server did refuse some");
  assert.equal(a.signals.filter((m) => m.type === "candidate").length, 40);
});

test("a viewer whose connection failed can ask again, also when his leaving was lost", async (t) => {
  const { server, a, b } = await two(t);
  await a.action("share-start", { name: "x" });
  await soon();
  const [stream] = b.getState().streams.list;
  const watch = async () => {
    const before = a.signals.length;
    const watching = b.action("share-watch", { stream: stream.id });
    await soon();
    const request = a.signals.slice(before).find((m) => m.type === "request");
    assert.ok(request, "the sharer hears of it");
    await a.action("share-accept", { viewer: request.viewer, offer: "v=0" });
    await watching;
    return request.viewer;
  };
  const viewer = await watch();
  // His program ended without a word: the server still has him in, and so has the sharer.
  b.share.views.clear();
  b._attachShare(b.client);
  b.share.streams.dispose = () => {};
  await a.action("share-drop", { viewer });
  b.client.emit("notification", { name: "notifystreaminfo", params: server.plain(server.streams.get(stream.id).row) });
  await watch();
});

test("who comes later learns of a running share, also when the first question was lost", async (t) => {
  const { server, a, b } = await two(t);
  await a.action("share-start", { name: "x" });
  await soon();
  b._attachShare(b.client); // knows nothing, like someone who just came in
  b.share.looked.set(a.client.clientID, { at: 0, times: 0 });
  assert.equal(b.getState().streams.list.length, 0);
  server.changed();
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  assert.equal(b.getState().streams.list.length, 1);
});

const line = (n, type, address = `10.0.0.${n}`, protocol = "udp") => `candidate:${n} 1 ${protocol} 2122260223 ${address} 50000 typ ${type} generation 0`;

test("addresses travel inside the description; what does not fit follows", () => {
  const found = [line(1, "host"), line(2, "srflx", "1.2.3.4"), line(3, "relay", "5.6.7.8")].map((candidate) => ({ candidate: `${candidate} ufrag abcd network-cost 999` }));
  const sdp = ["v=0", "m=video 9 UDP/TLS/RTP/SAVPF 96", `a=${line(1, "host")} network-id 1`, `a=${line(2, "srflx", "1.2.3.4")}`, `a=${line(9, "host", "10.0.0.9", "tcp")}`, "a=mid:0", ""].join("\r\n");
  const small = describeWith(sdp, found);
  assert.ok(!small.sdp.includes(" tcp "));
  assert.ok(small.sdp.includes("typ host") && small.sdp.endsWith("\r\n"));
  assert.deepEqual(small.rest.map((c) => /typ (\w+)/.exec(c.candidate)[1]), ["relay"], "only the one found later");

  const many = Array.from({ length: 90 }, (_, i) => ({ candidate: line(i, i === 5 ? "srflx" : "host") }));
  const long = describeWith(["v=0", ...many.map((c) => `a=${c.candidate}`), ""].join("\r\n"), many);
  assert.ok(wireSize(long.sdp) < MAX_COMMAND_LINE_BYTES);
  assert.ok(long.sdp.includes("typ srflx"), "the public address stays in");
  assert.equal(long.sdp.split("a=candidate").length - 1 + long.rest.length, 90, "none is lost");
});

test("the reason for no connection, and what a strict network is", () => {
  const kinds = (...types) => addressKinds("", types.map((type) => ({ candidate: type === "v6" ? line(1, "host", "2408:8000::1") : line(1, type) })));
  assert.match(whyNot(kinds("host"), kinds("host", "srflx"), "kk"), /你这边/);
  assert.match(whyNot(kinds("host", "srflx"), kinds("host"), "kk"), /kk 那边/);
  assert.match(whyNot(kinds("srflx"), kinds("srflx"), "kk"), /中转服务器/);
  assert.match(whyNot(kinds("v6"), kinds(), "kk"), /没收到 kk/);
  const c = (port, relatedPort) => ({ type: "srflx", address: "1.2.3.4", port, relatedAddress: "10.0.0.2", relatedPort });
  assert.equal(isStrict([c(4000, 50000)]), false);
  assert.equal(isStrict([c(4000, 50000), c(4001, 50000)]), true);
  assert.equal(isStrict([c(4000, 50000), c(4001, 50001)]), false, "two sockets may have two ports");
  assert.equal(isStrict([]), null);
});

test("a relay needs a user and a password; the old default STUN list is renewed", async (t) => {
  const { a } = await two(t);
  await a.setVoice({ turnServer: "turn:Relay.example.net:3478?transport=udp", turnUser: "ts", turnPassword: "p w" });
  assert.equal(a.settings.turnServer, "relay.example.net:3478");
  assert.deepEqual(iceServers(a.settings).at(-1), { urls: ["turn:relay.example.net:3478?transport=udp", "turn:relay.example.net:3478?transport=tcp"], username: "ts", credential: "p w" });
  assert.equal(iceServers({ ...a.settings, turnPassword: "" }).length, 1);
  await a.setVoice({ turnServer: "javascript:alert(1)" });
  assert.equal(a.settings.turnServer, "");
  await a.setVoice({ stunServers: ["stun.miwifi.com:3478", "stun.hitv.com:3478", "stun.cloudflare.com:3478"] });
  assert.ok(a.settings.stunServers.includes("turn.teamspeak.com:3478"));
});
