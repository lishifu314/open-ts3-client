#!/usr/bin/env node
/**
 * The TS3 features behind the UI, tried on a real server with two throw-away
 * clients: private chat, poke, channels, avatar, files, groups, permissions,
 * keys, kick and move. Everything it creates is removed again.
 *
 *   npm run feature-check                        127.0.0.1:9987
 *   npm run feature-check -- ts.example.net      another server
 *   npm run feature-check -- 127.0.0.1 --key K   use privilege key K first, so
 *                                                that the admin steps can run too
 *
 * Exit code 1 only for a real failure; a step this identity may not do is
 * reported as 没权限.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ErrorCode } from "@honeybbq/teamspeak";
import { GuiController } from "../src/gui/controller.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore } from "../src/gui/store.mjs";
import { wait } from "../src/index.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==", "base64");
const SDP = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"; // enough for the signalling
const STEP_PAUSE_MS = 500; // stay below the server's flood limit

function readArgs(argv) {
  const args = { address: process.env.TEAMSPEAK_ADDR || "127.0.0.1:9987", key: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--key") args.key = String(argv[++i] ?? "");
    else args.address = argv[i];
  }
  return args;
}

async function until(what, test, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await wait(100);
  }
}

export async function runFeatureCheck({ address, key = "", log = console.log, pause = STEP_PAUSE_MS }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-check-"));
  const person = (name) => new GuiController({ store: new AppStore(path.join(dir, name, "config.json")), loadAudio: false });
  const a = person("a");
  const b = person("b");
  const join = (c, nickname) => c.connect({ address, nickname, identityFile: path.join(dir, `${nickname}.json`) }, { settings: { autoReconnect: false }, autoVoice: false });
  const results = { ok: 0, denied: 0, failed: 0 };
  const undo = []; // removes what a step made, last first

  const step = async (name, run) => {
    try {
      await run();
      results.ok += 1;
      log(`通过    ${name}`);
      return true;
    } catch (error) {
      const denied = error.code === ErrorCode.PermissionsClientInsufficient;
      results[denied ? "denied" : "failed"] += 1;
      log(`${denied ? "没权限  " : "失败    "}${name}：${error.message}`);
      return false;
    } finally {
      if (pause > 0) await wait(pause);
    }
  };
  const seenBy = (c, id) => c.getState().clients.find((item) => item.id === id);

  let web = null;
  try {
    if (!(await step("连接", async () => { await join(a, "check-a"); await join(b, "check-b"); }))) return results;
    const me = a.client.clientID;
    const other = b.client.clientID;
    const home = Number(a.client.channelID);
    const uid = b.client.uid;
    await until("两边互相看到", () => seenBy(a, other)?.uid && seenBy(b, me)?.uid).catch(() => {});

    if (key) await step("使用权限密钥", () => a.action("key-use", { key }));

    await step("私聊", async () => {
      await a.action("private-message", { clientID: other, uid, text: "你好 [b]雪花[/b]\n第二行" });
      const got = await until("对方收到私聊", () => b.getState().conversations[0]?.messages.at(-1));
      if (got.text !== "你好 [b]雪花[/b]\n第二行" || got.self) throw new Error(`收到的内容不对：${got.text}`);
    });
    await step("戳一下", async () => {
      await a.action("poke", { clientID: other, text: "在吗" });
      await until("对方收到", () => b.getState().conversations.some((c) => c.messages.some((m) => m.kind === "poke" && !m.self)));
    });
    await step("改昵称", async () => {
      await a.action("nickname", { nickname: "check-a2" });
      await until("对方看到新昵称", () => seenBy(b, me)?.nickname === "check-a2");
    });
    await step("离开状态", async () => {
      await a.action("away", { away: true, message: "吃饭" });
      await until("对方看到", () => seenBy(b, me)?.isAway);
      await a.action("away", { away: false });
    });
    await step("换头像", async () => {
      const { hash } = await a.setAvatar(PNG);
      undo.push(["移除头像", () => a.action("avatar-remove")]);
      await until("对方看到新头像", () => seenBy(b, me)?.avatar === hash);
      const image = await b.getAvatar(a.client.uid, hash);
      if (!image?.data.equals(PNG)) throw new Error("对方下载到的头像不一样");
    });

    let room = 0;
    await step("创建频道", async () => {
      ({ channelID: room } = await a.action("channel-create", { name: `检查 ${Date.now() % 100000}`, topic: "很快就删", type: "temporary", password: "123", enter: true, maxClients: 4 }));
      undo.push(["删除频道", () => a.action("channel-delete", { channelID: room, force: true }).catch((error) => { if (a.getState().channels.some((c) => c.id === room)) throw error; })]);
      await until("进入新频道", () => Number(a.client.channelID) === room);
    });
    if (room) {
      await step("编辑频道", async () => {
        await a.action("channel-edit", { channelID: room, topic: "改过了", description: "第一行\n第二行", music: true, quality: 9 });
        const { channel } = await a.action("channel-info", { channelID: room });
        if (channel.topic !== "改过了" || channel.quality !== 9 || !channel.hasPassword) throw new Error(`读回来不一样：${JSON.stringify(channel)}`);
      });
      await step("把人移到频道", async () => {
        await a.action("move-client", { clientID: other, channelID: room, password: "123" });
        await until("人到了", () => Number(b.client.channelID) === room);
      });
      web = await createGuiServer({ controller: a, port: 0 });
      const url = (name) => `${web.url}/api/file?channel=${room}&path=${encodeURIComponent(name)}&password=123`;
      const data = Buffer.alloc(70_000, "雪");
      const sent = await step("上传文件", async () => {
        const res = await fetch(url("/检查 1.txt"), { method: "POST", body: data });
        if (!res.ok) throw new Error((await res.json()).error);
      });
      if (sent) {
        await step("列出并下载文件", async () => {
          const { files } = await a.action("files", { channelID: room, path: "/", password: "123" });
          if (!files.some((f) => f.name === "检查 1.txt" && f.size === data.length)) throw new Error(`列表里没有：${JSON.stringify(files)}`);
          const res = await fetch(url("/检查 1.txt"));
          if (!res.ok || !Buffer.from(await res.arrayBuffer()).equals(data)) throw new Error("下载到的内容不一样");
        });
        await step("新建文件夹、改名、删除文件", async () => {
          await a.action("file-folder", { channelID: room, path: "/夹", password: "123" });
          await a.action("file-rename", { channelID: room, path: "/检查 1.txt", to: "/检查 2.txt", password: "123" });
          await a.action("file-delete", { channelID: room, path: "/检查 2.txt", password: "123" });
        });
      }
      if (a.getState().streams.supported) {
        await step("屏幕共享的信号", async () => {
          const got = { a: [], b: [] };
          const off = [a.onSignal((m) => got.a.push(m)), b.onSignal((m) => got.b.push(m))];
          try {
            await a.action("share-start", { name: "检查" });
            const stream = await until("对方看到共享", () => b.getState().streams.list[0]);
            const watching = b.action("share-watch", { stream: stream.id });
            await until("收到观看请求", () => got.a.find((m) => m.type === "request"));
            await a.action("share-accept", { viewer: other, offer: SDP });
            if (!(await watching).offer.startsWith("v=0")) throw new Error("对方没有收到画面参数");
            await b.action("share-answer", { stream: stream.id, answer: SDP });
            await until("收到应答", () => got.a.find((m) => m.type === "answer"));
            const candidate = { candidate: "candidate:1 1 udp 1 192.0.2.1 9 typ host", sdpMid: "0", sdpMLineIndex: 0 };
            await a.action("share-candidate", { viewer: other, candidate });
            await b.action("share-candidate", { stream: stream.id, candidate });
            await until("两边收到连接参数", () => got.a.some((m) => m.type === "candidate") && got.b.some((m) => m.type === "candidate"));
          } finally {
            await a.action("share-stop").catch(() => {});
            for (const stop of off) stop();
          }
          await until("对方看到共享结束", () => !b.getState().streams.list.length);
        });
      } else log("跳过    屏幕共享：服务器不支持（要 TeamSpeak 6）");
      await step("踢出频道", async () => {
        if (Number(b.client.channelID) !== room) throw new Error("对方不在频道里，没法试");
        await a.action("kick", { clientID: other, from: "channel", reason: "检查" });
        await until("对方离开频道", () => Number(b.client.channelID) !== room);
      });
    }

    const groups = a.getState().groups.server;
    const regular = groups.find((g) => /normal|常客|成员|普通/i.test(g.name)) ?? groups.at(-1);
    await step("读权限组", async () => {
      if (!regular) throw new Error("一个组也没读到");
      const { all, set } = await a.action("permissions", { target: "server-group", id: regular.id });
      if (all.length < 100) throw new Error(`权限表只有 ${all.length} 条`);
      if (set.some((row) => row.name.startsWith("#"))) throw new Error("有权限没认出名字");
    });
    let group = 0;
    await step("新建权限组", async () => {
      ({ groupID: group } = await a.action("group-create", { kind: "server", name: `检查 ${Date.now() % 100000}` }));
      undo.push(["删除权限组", () => a.action("group-delete", { kind: "server", groupID: group, force: true })]);
    });
    if (group) {
      await step("改权限", async () => {
        await a.action("permissions-save", { target: "server-group", id: group, set: [{ name: "b_channel_create_permanent", value: 1 }, { name: "i_client_move_power", value: 25, skip: true }] });
        await a.action("permissions-save", { target: "server-group", id: group, remove: ["b_channel_create_permanent"] });
        const { set } = await a.action("permissions", { target: "server-group", id: group });
        const row = set.find((item) => item.name === "i_client_move_power");
        if (set.length !== 1 || row?.value !== 25 || !row.skip) throw new Error(`读回来不一样：${JSON.stringify(set)}`);
      });
      const databaseID = seenBy(a, other)?.databaseID;
      await step("给人加权限组再去掉", async () => {
        await a.action("server-group", { databaseID, groupID: group, member: true });
        const { members } = await a.action("group-members", { kind: "server", groupID: group });
        if (!members.some((m) => m.databaseID === databaseID && m.uid === uid)) throw new Error(`组里没有他：${JSON.stringify(members)}`);
        await a.action("server-group", { databaseID, groupID: group, member: false });
      });
      await step("权限密钥", async () => {
        const made = await a.action("key-create", { kind: "server", groupID: group, description: "检查" });
        const { keys } = await a.action("key-list");
        if (!keys.some((k) => k.key === made.key)) throw new Error("列表里没有刚生成的密钥");
        await a.action("key-delete", { key: made.key });
      });
    }
    await step("封禁列表和投诉", async () => { await a.action("ban-list"); await a.action("complaint-list"); });
    if (Number(a.client.channelID) !== home) await a.action("move-client", { clientID: me, channelID: home }).catch(() => {});
    for (const [name, run] of undo.reverse()) await step(name, run);
    await step("踢出服务器", async () => {
      await a.action("kick", { clientID: other, from: "server", reason: "检查完了" });
      await until("对方断开", () => b.phase !== "connected");
    });
    return results;
  } finally {
    await web?.close().catch(() => {});
    await Promise.allSettled([a.close(), b.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = readArgs(process.argv.slice(2));
  console.log(`服务器 ${args.address}`);
  const { ok, denied, failed } = await runFeatureCheck(args);
  console.log(`\n通过 ${ok}，没权限 ${denied}，失败 ${failed}`);
  if (denied && !args.key) console.log("想把管理功能也试到，加上 --key 一个管理员权限密钥。");
  process.exit(failed ? 1 : 0);
}
