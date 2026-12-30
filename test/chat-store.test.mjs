// The chat history on this device: channels each for themselves, and what is
// read back after a restart.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GuiController } from "../src/gui/controller.mjs";
import { ChannelLog } from "../src/gui/chat-store.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { StandIn, connectTo } from "../scripts/stand-in.mjs";

const HASH = "0123456789abcdef0123456789abcdef";

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-chat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("each channel has its own log, and it is there again after a restart", (t) => {
  const file = path.join(temp(t), "chats", "x-channels.json");
  const log = new ChannelLog(file);
  log.add(4, "听歌", { from: "xuehua", uid: "x=", text: "第一行\n第二行" });
  log.add(9, "挂机", { from: "me", uid: "m=", text: "我去吃饭", self: true });
  log.face("x=", HASH);
  log.face("nobody=", HASH);
  log.save();
  const again = new ChannelLog(file);
  assert.deepEqual(again.messages(4).map((m) => [m.from, m.text, m.self, m.old]), [["xuehua", "第一行\n第二行", false, true]]);
  assert.deepEqual(again.messages(9).map((m) => m.text), ["我去吃饭"]);
  assert.deepEqual([...again.faces], [["x=", HASH]], "only the pictures of who wrote");
  const next = again.add(4, "听歌", { from: "xuehua", uid: "x=", text: "回来了" });
  assert.ok(next.id > again.messages(9)[0].id && !next.old, "ids go on, and only what came from the file is old");
  assert.deepEqual(new ChannelLog(path.join(temp(t), "none.json")).messages(4), []);
});

test("logs have a limit, and clearing removes the file", (t) => {
  const file = path.join(temp(t), "x-channels.json");
  const log = new ChannelLog(file);
  for (let i = 0; i < 520; i += 1) log.add(4, "听歌", { from: "a", uid: "a=", text: String(i), ts: i });
  assert.equal(log.messages(4).length, 500);
  assert.equal(log.messages(4)[0].text, "20");
  for (let id = 10; id < 75; id += 1) log.add(id, "", { from: "a", uid: "a=", text: "x", ts: 1000 + id });
  assert.equal(log.channels.size, 60);
  assert.equal(log.messages(4).length, 0, "the channel that was quiet the longest goes first");
  log.save();
  assert.ok(fs.existsSync(file));
  log.clear();
  assert.equal(fs.existsSync(file), false);
});

test("a broken file starts empty and is left alone until the next message", (t) => {
  const file = path.join(temp(t), "x-channels.json");
  fs.writeFileSync(file, '{"channels":[{"id":4,"messages":');
  const log = new ChannelLog(file);
  assert.deepEqual(log.messages(4), []);
  assert.match(fs.readFileSync(file, "utf8"), /messages/);
  fs.writeFileSync(file, JSON.stringify({ channels: [{ id: "x" }, null, { id: 5, messages: [null, { text: 3 }, { text: "好", from: 7, ts: "no" }] }], faces: { "a=": "../../x" } }));
  const odd = new ChannelLog(file);
  assert.deepEqual(odd.messages(5).map((m) => [m.text, m.from, m.ts, m.kind]), [["好", "7", 0, "channel"]]);
  assert.equal(odd.faces.size, 0);
});

test("the page sees the log of the channel we are in, also after connecting again", async (t) => {
  const dir = temp(t);
  const server = new StandIn();
  await server.listen();
  server.channels.set(2n, { id: 2n, parentID: 0n, order: 1n, name: "听歌", isPermanent: true });
  t.after(() => server.close());
  const make = async (settings = {}) => {
    const c = new GuiController({ store: new AppStore(path.join(dir, "config.json")), loadAudio: false, appVersion: "test", platform: "test" });
    c.connect = connectTo(server);
    if (Object.keys(settings).length) await c.setVoice(settings);
    await c.connect({ nickname: "a", address: "stand.in" });
    return c;
  };
  const texts = (c) => c.getState().chat.map((m) => m.text);
  const a = await make();
  const uid = a.client.uid;
  a.client.view.clients.get(a.client.clientID).avatar = HASH;
  await a.sendMessage("在大厅说的");
  a.client.view.clients.get(a.client.clientID).channelID = 2n;
  const known = {};
  assert.deepEqual(a.getState(known).chat, [], "another channel, another log");
  await a.sendMessage("在听歌说的");
  assert.deepEqual(texts(a), ["在听歌说的"]);
  a.client.view.clients.get(a.client.clientID).channelID = 1n;
  assert.deepEqual(a.getState(known).chat.map((m) => m.text), ["在大厅说的"], "the change of channel is noticed without a new message");
  assert.equal(a.getState(known).chat, undefined, "and sent once");
  // A dropped connection ends in no channel: the log stays.
  a.phase = "reconnecting";
  a.client.view.clients.get(a.client.clientID).channelID = 0n;
  assert.deepEqual(texts(a), ["在大厅说的"]);
  await a.close();

  server.people.clear();
  const b = await make();
  assert.equal(b.client.uid, uid, "the same identity");
  assert.deepEqual(b.getState().chat.map((m) => [m.text, m.old, m.self]), [["在大厅说的", true, true]]);
  await b.setVoice({ saveChats: false });
  assert.deepEqual(fs.readdirSync(path.join(dir, "chats")), [], "turning it off deletes the files");
  await b.sendMessage("不要存");
  await b.close();
  server.people.clear();
  const c = await make();
  assert.deepEqual(texts(c), []);
  await c.close();
});
