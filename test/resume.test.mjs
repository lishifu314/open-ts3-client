import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ServerError } from "@honeybbq/teamspeak";
import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { StandIn, connectTo, tidy, until } from "../scripts/stand-in.mjs";

async function setUp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-resume-"));
  const server = new StandIn({ admin: true });
  await server.listen();
  server.channels.set(2n, { id: 2n, parentID: 0n, order: 1n, name: "听歌", isPermanent: true });
  const all = [];
  t.after(async () => { for (const c of all) await c.close(); await server.close(); await tidy(dir); });
  const start = (name) => {
    const c = new GuiController({ store: new AppStore(path.join(dir, `${name}.json`)), loadAudio: false, appVersion: "test", platform: "test" });
    c.connect = connectTo(server);
    all.push(c);
    return c;
  };
  return { server, start };
}

test("the next start is back in the last channel, as muted as before", async (t) => {
  const { server, start } = await setUp(t);
  const first = start("a");
  assert.equal(await first.resume(), false, "nowhere to go yet");
  const profile = first.store.upsertProfile({ name: "家", address: "stand.in", nickname: "a" });
  await first.connect(profile);
  await first.joinChannel(2);
  await first.setMute({ input: true });
  assert.deepEqual([first.store.data.last.channelID, first.store.data.last.channel, first.store.data.last.muted], [2, "听歌", true]);
  await first.close();

  const next = start("a");
  assert.equal(await next.resume(), true);
  await until(() => Number(next.client.channelID) === 2);
  assert.equal(next.inputMuted, true);
  assert.equal(next.getState().resuming, false);
  await next.close();

  server.channels.delete(2n);
  const later = start("a");
  assert.equal(await later.resume(), true, "the channel is gone: then where the server puts us");
  assert.equal(Number(later.client.channelID), 1);

  await later.setVoice({ autoConnect: false });
  await later.close();
  assert.equal(await start("a").resume(), false, "turned off");
});

test("a start without a network tries again, a refusal or a person ends it", async (t) => {
  const { start } = await setUp(t);
  const c = start("b");
  c.store.upsertProfile({ name: "家", address: "stand.in", nickname: "b" });
  c._syncProfiles();
  const real = c.connect;
  let tries = 0;
  const failing = (error) => async function connect() { tries += 1; this.generation += 1; throw error; };
  c.connect = async function connect(...args) { return tries < 2 ? failing(new Error("没有网络")).call(this) : real.apply(this, args); };
  assert.equal(await c.resume({ waits: [0, 5, 5, 5] }), true);
  assert.equal(tries, 2);
  await c.disconnect();

  tries = 0;
  c.connect = failing(new Error("服务器密码不对", { cause: new ServerError({ code: 1, serverMessage: "no" }) }));
  assert.equal(await c.resume({ waits: [0, 5, 5] }), false);
  assert.equal(tries, 1);

  tries = 0;
  c.connect = failing(new Error("没有网络"));
  const going = c.resume({ waits: [0, 60, 60] });
  await until(() => tries === 1);
  assert.equal(c.getState().resuming, true);
  await c.disconnect(); // the button on the page
  assert.equal(await going, false);
  assert.equal(tries, 1);
});

test("the voice of the last time waits for the page that has the microphone", async (t) => {
  const { start } = await setUp(t);
  const c = start("d");
  c.store.upsertProfile({ name: "家", address: "stand.in", nickname: "d" });
  c._syncProfiles();
  let begun = 0;
  c._startVoice = async () => { begun += 1; };
  c.store.remember({ voice: true });
  await c.resume();
  assert.deepEqual([begun, c.voiceWaits], [0, true]);
  c.audioBridge.renderer.connected = true;
  c.audioBridge.onStatus();
  assert.deepEqual([begun, c.voiceWaits], [1, false]);

  await c.disconnect();
  c.audioBridge.renderer.connected = false;
  c.store.remember({ voice: false }); // turned off by hand last time
  await c.resume();
  assert.deepEqual([begun, c.voiceWaits], [1, false]);
});

test("what is told while nobody looks", async (t) => {
  const { start } = await setUp(t);
  const [a, b] = [start("a"), start("b")];
  await a.connect({ nickname: "小雪", address: "stand.in" });
  await b.connect({ nickname: "阿泽", address: "stand.in" });
  await a.refresh?.();
  const heard = [];
  a.alerts.on((n) => heard.push(n));
  const gui = await createGuiServer({ controller: a, port: 0 });
  t.after(() => gui.close());
  const feed = await fetch(`${gui.url}/api/alerts`);
  const lines = [];
  (async () => { try { for await (const part of feed.body) lines.push(...new TextDecoder().decode(part).split("\n").filter(Boolean).map((x) => JSON.parse(x))); } catch { /* closed */ } })();
  const states = () => lines.filter((n) => n.kind === "state");
  await until(() => states().at(-1)?.people === 2, "the feed begins with where we are, and follows");
  assert.deepEqual([states().at(-1).phase, states().at(-1).room, states().at(-1).people, states().at(-1).talking], ["connected", "大厅", 2, false]);

  await b.sendMessage("大家好");
  await b.sendMessage("@小雪 来一局");
  await until(() => heard.length === 1, "only what is for us");
  assert.deepEqual([heard[0].kind, heard[0].title, heard[0].text, heard[0].uid, heard[0].room], ["called", "阿泽 叫你", "@小雪 来一局", "#", "大厅"]);

  await a.setVoice({ channelNotices: "all" });
  await b.sendMessage("[雪花 哈哈]");
  await until(() => heard.length === 2);
  assert.deepEqual([heard[1].kind, heard[1].title, heard[1].text], ["channel", "阿泽", "[哈哈]"]);
  assert.deepEqual([heard[1].sticker, heard[1].nick, heard[1].face, heard[0].sticker], ["haha", "阿泽", b.getState().self.uid, ""], "whose face, and which picture");

  await b.action("private-message", { uid: a.client.uid ?? a.getState().self.uid, text: "在吗" });
  await until(() => heard.length === 3);
  assert.deepEqual([heard[2].kind, heard[2].title, heard[2].text, heard[2].quiet], ["private", "阿泽", "在吗", false]);
  assert.ok(heard[2].uid.length > 8);

  await a.setVoice({ notify: false, sounds: false });
  await b.sendMessage("还在吗");
  await until(() => heard.length === 4);
  assert.deepEqual([heard[3].notify, heard[3].quiet], [false, true]);
  const told = () => lines.filter((n) => !["state", "song"].includes(n.kind));
  await until(() => told().length === 3, "the phone's service hears all but the last");
  assert.deepEqual(told().map((n) => n.id), [1, 2, 3]);
  await a.setMute({ input: true });
  await until(() => states().at(-1).muted, "the button of the notification turns");

  // Someone who is silenced: only a call by name comes. Bots are silent from the start.
  await a.setVoice({ notify: true, sounds: true });
  a.action("contact", { uid: heard[2].uid, name: "阿泽", quiet: true });
  await b.sendMessage("没人听");
  await b.action("private-message", { uid: a.getState().self.uid, text: "也没人听" });
  await b.sendMessage("@小雪 这个听得到");
  await until(() => heard.length === 5);
  assert.equal(heard[4].text, "@小雪 这个听得到");
  a.action("contact", { uid: heard[2].uid, quiet: false });
  assert.equal(a.store.data.contacts[heard[2].uid], undefined, "nothing left to remember");
  a.action("contact", { uid: heard[2].uid, note: "泽哥" });
  await b.sendMessage("现在呢");
  await until(() => heard.length === 6);
  assert.deepEqual([heard[5].title, heard[5].who, heard[5].nick], ["泽哥", "泽哥", "阿泽"], "by the name that we gave him");
  a.action("contact", { uid: heard[2].uid, note: "  " });
  assert.equal(a.store.data.contacts[heard[2].uid], undefined);
  for (const [name, comes] of [["♪ 遇见 - 孙燕姿", false], ["点歌机器人", false], ["Music Bot", false], ["TS3AudioBot", false], ["Bottle", true], ["罗伯特", true]]) {
    const before = heard.length;
    a.alerts.channel(name, "someone0", "正在播放");
    assert.equal(heard.length > before, comes, name);
  }

  a.alerts.test(5);
  await until(() => heard.at(-1).kind === "test");
  assert.deepEqual([heard.at(-1).uid, heard.at(-1).notify], ["", true]);
});
