// A small TeamSpeak server in memory, for tests and for looking at the page
// without a real one. It carries out the commands that the SDK sends; files move
// over a real TCP port as in TeamSpeak's file transfer (key first, then the
// bytes). With `ts6`, it also has the S3 file area and the screen share.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import { GuiController } from "../src/gui/controller.mjs";
import { createPacer } from "../src/pace.mjs";
import { fetchSnapshot } from "../src/ts3-client.mjs";

const refuse = (code, message) => { throw new ServerError(code, message); };

/** Waits for something that comes by itself: a busy machine may take a while. */
export async function until(check, what = "", ms = 10_000) {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) assert.fail(`did not happen: ${what || check}`);
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}

/** Removes the folder of a test, also while the last file is still being written. */
export const tidy = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });

/** Where the signed addresses of the S3 area point; `fetch` has to be replaced to reach it. */
export const STORAGE = "https://storage.stand.in";

export class StandIn {
  constructor({ deny = [], ts6 = false, admin = false, flood = null } = {}) {
    this.ts6 = ts6;
    this.admin = admin;
    this.flood = flood; // { limit, perSecond }: commands a client may send at once, and after that
    this.objects = new Map(); // S3: "<channel><path>" -> { data, at }
    this.streams = new Map(); // screen shares: id -> { row, owner, viewers }
    this.deny = new Set(deny);
    this.people = new Map();
    this.clients = new Map();
    this.channels = new Map([[1n, { id: 1n, parentID: 0n, order: 0n, name: "大厅", isDefault: true, isPermanent: true }]]);
    this.groups = new Map([[7n, { id: 7n, name: "Normal", type: 1 }]]);
    this.permissions = new Map();
    this.members = [];
    this.keys = [];
    this.files = new Map(); // "<channel> <path>" -> Buffer, null for a folder
    this.transfers = new Map();
    this.sockets = new Set();
    this.nextID = 100;
  }

  async listen() {
    this.tcp = net.createServer((socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
      let key = null;
      let got = Buffer.alloc(0);
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        got = Buffer.concat([got, chunk]);
        if (key === null && got.length >= 8) {
          key = got.subarray(0, 8).toString();
          got = got.subarray(8);
        }
        const transfer = this.transfers.get(key);
        if (!transfer) return;
        if (transfer.send) socket.end(this.files.get(transfer.name));
        else if (got.length >= transfer.size) { this.files.set(transfer.name, got); socket.end(); }
      });
    });
    await new Promise((resolve) => { this.tcp.listen(0, "127.0.0.1", resolve); });
  }

  close() {
    for (const socket of this.sockets) socket.destroy();
    return new Promise((resolve) => { this.tcp.close(resolve); });
  }

  join(nickname, { lineMiddleware = [] } = {}) {
    const id = this.people.size + 1;
    const uid = `${String.fromCharCode(96 + id).repeat(27)}=`;
    const person = { id, nickname, uid, channelID: 1n, databaseID: BigInt(20 + id), type: 0, serverGroups: [7n], avatar: "" };
    const listeners = new Map();
    const server = this;
    const budget = { left: this.flood?.limit ?? 0, at: performance.now() };
    const line = lineMiddleware.reduceRight((next, wrap) => wrap(next), async ({ request }) => {
      server.count(budget);
      return server.run(person, request);
    });
    const client = {
      clientID: id, uid, remoteHost: "127.0.0.1", session: 1, status: "connected", roundTrip: null,
      get channelID() { return person.channelID; },
      serverCapabilities: this.ts6
        ? { family: "ts6", version: "6.0.0-beta15", extensions: ["s3", "STREAM_P2P"], serverUID: "stand-in" }
        : { family: "ts3", version: "3.13.8", extensions: [], serverUID: "stand-in" },
      view: {
        server: { name: "替身" }, channels: this.channels, clients: this.people, serverGroups: this.groups, channelGroups: new Map(),
        channel: (cid) => this.channels.get(BigInt(cid)), client: (clid) => this.people.get(Number(clid)),
      },
      on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return () => listeners.get(event).delete(handler);
      },
      emit(event, data) { for (const handler of [...(listeners.get(event) ?? [])]) handler(data); },
      sendVoice(data, codec) { server.relay(person, data, codec); return true; },
      sendWhisper(data, targets, codec) { server.relay(person, data, codec, targets); return true; },
      async send(request, options = {}) { return line({ name: request.command, text: "", request }, { signal: options.signal ?? new AbortController().signal }); },
      async disconnect() { server.clients.delete(id); server.people.delete(id); },
    };
    this.people.set(id, person);
    this.clients.set(id, client);
    return client;
  }

  /** Voice goes to everybody else in the channel, or to the people of a whisper. */
  relay(from, data, codec, whisper = null) {
    from.seq = ((from.seq ?? 0) + 1) & 0xffff;
    for (const person of this.people.values()) {
      if (person === from) continue;
      if (whisper ? !whisper.clients?.includes(person.id) : person.channelID !== from.channelID) continue;
      this.clients.get(person.id)?.emit("voiceData", { session: 1, clientID: from.id, whisper: Boolean(whisper), seq: from.seq, receivedAt: performance.now(), codec, data: Uint8Array.from(data) });
    }
  }

  /** Refuses a command as the real server does; a refused one costs as well. */
  count(budget) {
    if (!this.flood) return;
    const now = performance.now();
    budget.left = Math.min(this.flood.limit, budget.left + ((now - budget.at) / 1000) * this.flood.perSecond);
    budget.at = now;
    budget.left -= 1;
    if (budget.left >= 0) return;
    this.refused = (this.refused ?? 0) + 1;
    throw new ServerError(ErrorCode.ClientIsFlooding, "client is flooding", { extraMessage: `retry in ${Math.ceil(((1 - budget.left) / this.flood.perSecond) * 1000)}ms` });
  }

  changed() { for (const client of this.clients.values()) client.emit("viewChanged", {}); }

  run(me, { command, params = [], rows = [] }) {
    if (this.deny.has(command)) refuse(ErrorCode.PermissionsClientInsufficient, "insufficient client permissions");
    const p = Object.fromEntries(params);
    const many = rows.map((row) => Object.fromEntries(row));
    const handler = this[command];
    if (!handler) return [];
    const answer = handler.call(this, p, me, many) ?? [];
    if (!/(list|info)$/.test(command)) this.changed();
    return answer.map((row) => this.plain(row));
  }

  notify(clientID, name, params) {
    this.clients.get(Number(clientID))?.emit("notification", { name, params: this.plain(params) });
  }

  plain(row) { return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(typeof v === "boolean" ? Number(v) : v)])); }

  /** What an admin gets, and like the real one: without the avatar and other columns. */
  clientlist() {
    if (!this.admin) refuse(ErrorCode.PermissionsClientInsufficient, "insufficient client permissions");
    return [...this.people.values()].map((c) => ({ clid: c.id, cid: c.channelID, client_database_id: c.databaseID, client_nickname: c.nickname, client_type: 0, client_unique_identifier: c.uid }));
  }

  clientinfo(p) {
    const c = this.people.get(Number(p.clid)) ?? [...this.people.values()].find((x) => Number(x.id) === Number(p.clid));
    return [{ client_unique_identifier: c.uid, client_nickname: c.nickname, client_version: "3.?.? [Build: 5680278000]", client_platform: "Windows", client_country: "CN", client_meta_data: c.metaData ?? "", client_totalconnections: 12, client_created: 1_780_000_000 }];
  }

  channellist() {
    return [...this.channels.values()].map((c) => ({ cid: c.id, pid: c.parentID, channel_order: c.order, channel_name: c.name, channel_topic: c.topic ?? "", channel_flag_password: Boolean(c.password), channel_maxclients: c.maxClients ?? -1, channel_codec: c.codec ?? 4, channel_codec_quality: c.codecQuality ?? 6 }));
  }

  sendtextmessage(p, me) {
    if (Number(p.targetmode) === 2) {
      for (const person of this.people.values()) if (person.channelID === me.channelID) this.clients.get(person.id).emit("textMessage", { targetMode: 2, invokerID: me.id, invokerUID: me.uid, invokerName: me.nickname, targetID: 0, message: p.msg });
      return;
    }
    const to = this.clients.get(Number(p.target));
    for (const client of [to, this.clients.get(me.id)]) client.emit("textMessage", { targetMode: 1, invokerID: me.id, invokerUID: me.uid, invokerName: me.nickname, targetID: Number(p.target), message: p.msg });
  }

  plugincmd(p, me) {
    const mode = Number(p.targetmode); // 0: the channel, 1: the server, 2: one client
    for (const person of this.people.values()) {
      if (mode === 2 ? Number(person.id) !== Number(p.target) : mode === 0 && person.channelID !== me.channelID) continue;
      this.clients.get(person.id)?.emit("pluginCommand", { name: p.name, data: p.data, invokerID: me.id, invokerUID: me.uid, invokerName: me.nickname });
    }
  }

  clientchatcomposing(p, me) { this.clients.get(Number(p.clid))?.emit("clientChatComposing", { clientID: me.id, uid: me.uid }); }

  clientpoke(p, me) { this.clients.get(Number(p.clid)).emit("poked", { invokerID: me.id, invokerUID: me.uid, invokerName: me.nickname, message: p.msg }); }

  clientupdate(p, me) {
    if (p.client_meta_data !== undefined) me.metaData = p.client_meta_data;
    if (p.client_nickname !== undefined) me.nickname = p.client_nickname;
    if (p.client_away !== undefined) { me.isAway = Boolean(p.client_away); me.awayMessage = p.client_away_message; }
    if (p.client_flag_avatar !== undefined) me.avatar = p.client_flag_avatar;
  }

  channelcreate(p, me) {
    const id = BigInt(this.nextID++);
    this.channels.set(id, { id, parentID: 0n, order: 1n, name: p.channel_name, topic: p.channel_topic, password: p.channel_password, maxClients: Number(p.channel_maxclients ?? -1), codec: Number(p.channel_codec ?? 4), codecQuality: Number(p.channel_codec_quality ?? 6) });
    me.channelID = id; // as TeamSpeak does for a temporary channel
  }

  channelinfo(p) {
    const c = this.channels.get(BigInt(p.cid));
    return [{ pid: c.parentID, channel_name: c.name, channel_topic: c.topic ?? "", channel_description: c.description ?? "", channel_flag_password: Boolean(c.password), channel_codec: c.codec, channel_codec_quality: c.codecQuality, channel_maxclients: c.maxClients }];
  }

  channeledit(p) {
    const c = this.channels.get(BigInt(p.cid));
    if (p.channel_topic !== undefined) c.topic = p.channel_topic;
    if (p.channel_description !== undefined) c.description = p.channel_description;
    if (p.channel_codec !== undefined) c.codec = Number(p.channel_codec);
    if (p.channel_codec_quality !== undefined) c.codecQuality = Number(p.channel_codec_quality);
  }

  channeldelete(p) {
    if (!this.channels.delete(BigInt(p.cid))) refuse(ErrorCode.ChannelInvalidID, "invalid channelID");
    for (const person of this.people.values()) if (person.channelID === BigInt(p.cid)) person.channelID = 1n;
  }

  clientmove(p, me, many) {
    const channel = this.channels.get(BigInt(p.cid));
    for (const row of many.length ? many : [p]) {
      const person = this.people.get(Number(row.clid)) ?? me;
      person.channelID = channel.id;
    }
  }

  clientkick(p, me, many) {
    const id = Number(p.clid ?? many[0]?.clid);
    if (Number(p.reasonid) === 4) { this.people.get(id).channelID = 1n; return; }
    const client = this.clients.get(id);
    client.emit("kicked", { invokerName: me.nickname, reasonMessage: p.reasonmsg });
    client.emit("disconnected", { reason: "kicked" });
  }

  permissionlist() { return Array.from({ length: 200 }, (_, i) => ({ permid: i + 1, permname: ["b_channel_create_permanent", "i_client_move_power"][i] ?? `i_other_${i}`, permdesc: "" })); }

  servergrouplist() { return [...this.groups.values()].map((g) => ({ sgid: g.id, name: g.name, type: g.type })); }
  servergroupadd(p) { const id = BigInt(this.nextID++); this.groups.set(id, { id, name: p.name, type: 1 }); }
  servergroupdel(p) { this.groups.delete(BigInt(p.sgid)); }
  servergroupaddclient(p) { this.members.push({ sgid: BigInt(p.sgid), cldbid: BigInt(p.cldbid) }); }
  servergroupdelclient(p) { this.members = this.members.filter((m) => m.sgid !== BigInt(p.sgid) || m.cldbid !== BigInt(p.cldbid)); }
  servergroupclientlist(p) {
    return this.members.filter((m) => m.sgid === BigInt(p.sgid)).map((m) => {
      const person = [...this.people.values()].find((c) => c.databaseID === m.cldbid);
      return { cldbid: m.cldbid, client_nickname: person.nickname, client_unique_identifier: person.uid };
    });
  }

  servergroupaddperm(p, _me, many) {
    const have = this.permissions.get(BigInt(p.sgid)) ?? new Map();
    for (const row of many.length ? many : [p]) have.set(row.permsid, row);
    this.permissions.set(BigInt(p.sgid), have);
  }

  servergroupdelperm(p, _me, many) { for (const row of many.length ? many : [p]) this.permissions.get(BigInt(p.sgid))?.delete(row.permsid); }

  servergrouppermlist(p) {
    const have = [...(this.permissions.get(BigInt(p.sgid)) ?? new Map()).values()];
    if (!have.length) refuse(ErrorCode.DatabaseEmptyResult, "database empty result set");
    return have.map((row) => ({ permsid: row.permsid, permvalue: Number(row.permvalue), permnegated: Boolean(row.permnegated), permskip: Boolean(row.permskip) }));
  }

  privilegekeyadd(p) { const token = `key${this.nextID++}`; this.keys.push({ token, token_type: 0, token_id1: p.tokenid1, token_id2: 0, token_description: p.tokendescription }); return [{ token }]; }
  privilegekeylist() { return this.keys; }
  privilegekeydelete(p) { this.keys = this.keys.filter((k) => k.token !== p.token); }
  banlist() { refuse(ErrorCode.DatabaseEmptyResult, "database empty result set"); }
  complainlist() { refuse(ErrorCode.DatabaseEmptyResult, "database empty result set"); }

  transfer(p, extra) {
    const key = `key-${this.nextID++}`.padEnd(8, "x").slice(0, 8);
    this.transfers.set(key, extra);
    return [{ clientftfid: p.clientftfid, serverftfid: 1, ftkey: key, port: this.tcp.address().port, seekpos: 0, ...(extra.send ? { size: this.files.get(extra.name).length } : {}) }];
  }

  /** The server files an uploaded avatar under its owner's unique id. */
  fileKey(p, name) { return `${p.cid} ${/^\/avatar/.test(name) ? "/avatar" : name}`; }
  ftinitupload(p) { return this.transfer(p, { name: this.fileKey(p, p.name), size: Number(p.size) }); }
  ftinitdownload(p) {
    if (!this.files.get(this.fileKey(p, p.name))) refuse(ErrorCode.FileNotFound, "file not found");
    return this.transfer(p, { name: this.fileKey(p, p.name), send: true });
  }

  ftgetfileinfo(p, _me, many) {
    const name = p.name ?? many[0]?.name;
    const data = this.files.get(this.fileKey(p, name));
    if (!data) refuse(ErrorCode.FileNotFound, "file not found");
    return [{ cid: p.cid, name, size: data.length, datetime: 1_790_000_000 }];
  }

  ftgetfilelist(p) {
    const folder = `${p.cid} ${p.path === "/" ? "" : p.path}/`;
    if (p.path !== "/" && !this.files.has(folder.slice(0, -1))) refuse(ErrorCode.FileIOError, "file input/output error");
    const rows = [...this.files].filter(([key]) => key.startsWith(folder) && !key.slice(folder.length).includes("/"))
      .map(([key, data]) => ({ name: key.slice(folder.length), size: data?.length ?? 0, datetime: 1_790_000_000, type: data ? 1 : 0 }));
    if (!rows.length) refuse(ErrorCode.DatabaseEmptyResult, "database empty result set");
    return rows;
  }

  ftcreatedir(p) {
    if (this.files.has(`${p.cid} ${p.dirname}`)) refuse(ErrorCode.FileAlreadyExists, "file already exists");
    this.files.set(`${p.cid} ${p.dirname}`, null);
  }

  ftrenamefile(p) { this.files.set(`${p.cid} ${p.newname}`, this.files.get(`${p.cid} ${p.oldname}`)); this.files.delete(`${p.cid} ${p.oldname}`); }
  ftdeletefile(p, _me, many) { for (const row of many) this.files.delete(this.fileKey(p, row.name)); }

  /* ---- TeamSpeak 6: files in a storage bucket ---- */

  s3ft_getpresignedurl(p, _me, many) {
    const { key, verb } = many.find((row) => row.key);
    return [{ key, url: `${STORAGE}/${p.chid}/${key.split("/").filter(Boolean).map(encodeURIComponent).join("/")}?verb=${verb}` }];
  }

  s3ft_upload_done_notification() { return [{ success: 1 }]; }

  s3ft_list_files(p) {
    const contents = [...this.objects].filter(([name]) => name.startsWith(`${p.chid}/`)).map(([name, o]) => ({ key: name.slice(name.indexOf("/") + 1), last_modified: o.at, size: o.data.length }));
    return [{ b64_json: contents.length ? Buffer.from(JSON.stringify({ contents })).toString("base64") : "" }];
  }

  s3ft_deletefile(p) { this.objects.delete(this.objectName(p.chid, p.key)); return [{ success: 1 }]; }
  s3ft_deletefiles(_p, _me, many) { for (const row of many) if (row.key) this.s3ft_deletefile(row); return [{ success: 1 }]; }
  s3ft_renamefiles(_p, _me, many) { let ok = false; for (const row of many) if (row.key_old) ok = this.s3ft_renamefile(row)[0].success; return [{ success: ok }]; }
  s3ft_renamefile(p) {
    const from = this.objectName(p.chid, p.key_old);
    if (!this.objects.has(from)) return [{ success: false }];
    this.objects.set(this.objectName(p.chid, p.key_new), this.objects.get(from));
    this.objects.delete(from);
    return [{ success: true }];
  }

  objectName(channel, key) { return `${channel}/${key.replace(/^\/+/, "")}`; }

  /** Stands in for the global fetch: the storage behind the signed addresses. */
  fetch = async (address, init = {}) => {
    const url = new URL(address);
    if (url.origin !== STORAGE) throw new TypeError(`no such host: ${url.host}`);
    const name = decodeURIComponent(url.pathname.slice(1));
    if ((init.method ?? "GET") === "PUT") {
      const data = Buffer.from(await new Response(init.body).arrayBuffer());
      this.objects.set(name, { data, at: new Date(1_790_000_000_000).toISOString() });
      return new Response(null, { status: 200, headers: { etag: "x" } });
    }
    const object = this.objects.get(name);
    return object ? new Response(object.data, { status: 200 }) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  };

  /* ---- TeamSpeak 6: screen share ---- */

  setupstream(p, me) {
    const id = `stream-${this.nextID++}`;
    const row = { id, clid: me.id, name: p.name, type: p.type, bitrate: p.bitrate, access: p.accessibility, mode: p.mode, viewer_limit: p.viewer_limit, audio: p.audio };
    this.streams.set(id, { row, owner: me.id, viewers: new Set() });
    me.isStreaming = true;
    for (const person of this.people.values()) if (person.channelID === me.channelID && person.id !== me.id) this.notify(person.id, "notifystreamstarted", row);
    return [row];
  }

  requeststreaminfo(p, me) {
    for (const stream of this.streams.values()) if (stream.owner === Number(p.clid)) this.notify(me.id, "notifystreaminfo", stream.row);
  }

  joinstreamrequest(p, me) {
    const stream = this.streams.get(p.id);
    if (!stream) refuse(5635, "stream does not exist");
    if (!Number(p.is_remove) && stream.viewers.has(me.id)) refuse(5638, "stream already joined");
    this.notify(stream.owner, "notifyjoinstreamrequest", { id: p.id, clid: me.id, msg: p.msg, is_remove: p.is_remove });
    if (Number(p.is_remove)) {
      for (const id of [stream.owner, ...stream.viewers]) this.notify(id, "notifystreamclientleft", { id: p.id, clid: me.id });
      stream.viewers.delete(me.id);
    }
  }

  respondjoinstreamrequest(p, me) {
    const stream = this.streams.get(p.id);
    this.notify(p.clid, "notifyrespondjoinstreamrequest", { id: p.id, clid: me.id, msg: p.msg, offer: p.offer, decision: p.decision });
    if (!Number(p.decision)) return;
    stream.viewers.add(Number(p.clid));
    for (const id of [stream.owner, ...stream.viewers]) this.notify(id, "notifystreamclientjoined", { id: p.id, clid: p.clid });
  }

  streamsignaling(p, me) { this.notify(p.clid, "notifystreamsignaling", { id: p.id, clid: me.id, json: p.json }); }

  stopstream(p, me) {
    const stream = this.streams.get(p.id);
    if (!stream) refuse(5635, "stream does not exist");
    this.streams.delete(p.id);
    me.isStreaming = false;
    for (const person of this.people.values()) if (person.id !== me.id) this.notify(person.id, "notifystreamstopped", { id: p.id, clid: me.id, reason: p.reason });
  }
}

/** Lets `controller.connect()` reach the stand-in instead of the network. */
export function connectTo(server) {
  return async function connect(profile, { autoVoice = false, muted = false, deaf = false } = {}) {
    this.generation += 1;
    this.activeProfile = { id: "x", ...profile };
    Object.assign(this, { inputMuted: muted, outputMuted: deaf });
    this.client = server.join(profile.nickname, { lineMiddleware: server.unpaced ? [] : [createPacer({ onFlood: () => this._noteFlood() })] });
    this._attachClientEvents(this.client);
    this._attachShare(this.client);
    this.snapshot = await fetchSnapshot(this.client);
    this.snapshotSource = this.snapshot.source;
    this.phase = "connected";
    this._openChats(this.client);
    this._sessionReady(this.client);
    await this._goBack(this.activeProfile);
    await this._openVoice(autoVoice);
    this._emitNow();
    return { ok: true };
  };
}
