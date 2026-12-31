// Everything the UI can ask the server for, apart from connecting, channel chat
// and voice settings: private chat, whisper, moderation, channels, groups,
// permissions, privilege keys, bans, avatars and channel files.
//
// Each entry takes the controller and a plain JSON payload, checks the payload
// and returns plain JSON. The HTTP route is POST /api/action/<name>.
import {
  Codec,
  Reason,
  addChannelGroupPermissions,
  addChannelPermissions,
  addClientPermissions,
  addClientToServerGroup,
  addComplaint,
  addPrivilegeKey,
  addServerGroupPermissions,
  banClient,
  createChannel,
  createChannelGroup,
  createServerGroup,
  copyChannelGroup,
  copyServerGroup,
  deleteBan,
  deleteChannel,
  deleteChannelGroup,
  deleteChannelGroupPermissions,
  deleteChannelPermissions,
  deleteClientPermissions,
  deleteComplaint,
  deleteMessage,
  deletePrivilegeKey,
  deleteServerGroup,
  deleteServerGroupPermissions,
  editChannel,
  editClient,
  getChannelInfo,
  getClientConnectionInfo,
  getClientProperties,
  getMessage,
  kickClient,
  listBans,
  listChannelGroupClients,
  listChannelGroupPermissions,
  listChannelPermissions,
  listClientPermissions,
  listComplaints,
  listMessages,
  listPermissions,
  listPrivilegeKeys,
  listServerGroupClients,
  listServerGroupPermissions,
  moveChannel,
  moveClient,
  moveClients,
  permissionByName,
  pokeClient,
  removeClientFromServerGroup,
  renameChannelGroup,
  renameServerGroup,
  sendOfflineMessage,
  sendPrivateMessage,
  setClientChannelGroup,
  updateClient,
  usePrivilegeKey,
} from "@honeybbq/teamspeak";
import { getChannelDescription, muteClients, unmuteClients } from "@honeybbq/teamspeak/client";
import { clientWords } from "./client-words.mjs";
import { dropAvatar, listFolder, makeFolder, moveFile, removeFile, usesS3 } from "./file-store.mjs";
import { explainShare } from "./screen-share.mjs";
import { describe, fileName, readSound, removeServerSound, renameServerSound, serverSounds, shareSound } from "./sounds.mjs";
import { placeSticker, shareSticker, sharedStickers, unshareSticker } from "./stickers.mjs";
import { emptyIfNone } from "./ts3-errors.mjs";

/** Regular groups; templates (0) and ServerQuery groups (2) are not for people. */
export const REGULAR_GROUP = 1;

/** Permissions the UI looks at to hide what this identity cannot do. */
export const OWN_PERMISSIONS = Object.freeze([
  "b_channel_create_permanent", "b_channel_create_semi_permanent", "b_channel_create_temporary",
  "b_channel_create_child", "b_channel_modify_name", "b_channel_delete_permanent",
  "b_channel_delete_semi_permanent", "b_channel_delete_temporary", "b_channel_delete_flag_force",
  "i_client_kick_from_channel_power", "i_client_kick_from_server_power", "i_client_ban_power",
  "i_client_ban_max_bantime", "i_client_move_power", "i_client_poke_power", "i_client_private_textmessage_power",
  "i_client_whisper_power", "i_client_max_avatar_filesize", "i_group_member_add_power",
  "i_group_member_remove_power", "i_group_modify_power", "b_virtualserver_servergroup_create",
  "b_virtualserver_channelgroup_create", "b_virtualserver_servergroup_permission_list",
  "b_virtualserver_token_add", "b_virtualserver_token_list", "b_client_ban_list", "b_client_complain_list",
  "b_client_set_flag_talker", "b_client_offline_textmessage_send",
]);

const MAX_TEXT = 1024; // the server refuses longer messages (ParameterInvalidSize)
const MAX_POKE = 100;

/* ---------------- payload checks ---------------- */

function id(value, label) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${label}不正确`);
  return n;
}

function idOrZero(value, label) {
  return value === undefined || value === null || Number(value) === 0 ? 0 : id(value, label);
}

/** Channels, database entries, groups, bans and messages have 64-bit ids in the SDK. */
const big = (value, label) => BigInt(id(value, label));
const bigOrZero = (value, label) => BigInt(idOrZero(value, label));

function text(value, label, { max, required = false } = {}) {
  const s = String(value ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim();
  if (required && !s) throw new Error(`${label}不能为空`);
  // The server counts UTF-8 bytes, not characters.
  if (max && Buffer.byteLength(s) > max) throw new Error(`${label}太长了`);
  return s;
}

function integer(value, label, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label}要在 ${min} 到 ${max} 之间`);
  return n;
}

function streamID(value) {
  const s = String(value ?? "");
  if (!s || s.length > 200) throw new Error("共享不存在");
  return s;
}

async function shareAction(c, run) {
  c._connected();
  try {
    return await run(c.share);
  } catch (error) {
    throw explainShare(error);
  }
}

const seconds = (date) => (date instanceof Date ? date.getTime() : null);

/* ---------------- channels ---------------- */

/** UI form -> SDK channel settings. Only the keys present in the form are sent. */
export function channelSettings(form, { create = false } = {}) {
  const out = {};
  const has = (key) => Object.hasOwn(form, key) && form[key] !== undefined;
  if (create || has("name")) out.name = text(form.name, "频道名称", { max: 40 * 3, required: true });
  if (out.name && [...out.name].length > 40) throw new Error("频道名称最多 40 个字");
  if (has("topic")) out.topic = text(form.topic, "主题", { max: 255 });
  if (has("description")) out.description = text(form.description, "介绍", { max: 8192 });
  if (has("password")) {
    const password = String(form.password ?? "");
    if (password || !create) out.password = password; // "" removes the password of an existing channel
  }
  if (has("type")) {
    if (!["temporary", "semi", "permanent", "default"].includes(form.type)) throw new Error("频道的留存方式不正确");
    out.isPermanent = form.type === "permanent" || form.type === "default";
    out.isSemiPermanent = form.type === "semi";
    if (form.type === "default") out.isDefault = true;
  }
  if (has("music")) out.codec = form.music ? Codec.OpusMusic : Codec.OpusVoice;
  if (has("quality")) out.codecQuality = integer(form.quality, "音质", 0, 10);
  if (has("maxClients")) {
    const limited = form.maxClients !== null && Number(form.maxClients) >= 0;
    out.isMaxClientsUnlimited = !limited;
    if (limited) out.maxClients = integer(form.maxClients, "人数", 0, 1024);
  }
  if (has("talkPower")) out.neededTalkPower = integer(form.talkPower, "发言权力", 0, 1000);
  if (create && Number(form.parentID)) out.parentID = big(form.parentID, "上级频道");
  if (has("order")) out.order = bigOrZero(form.order, "频道位置");
  return out;
}

async function readChannel(client, channelID) {
  const [info, description] = await Promise.all([
    getChannelInfo(client, channelID).catch(() => client.view.channel(channelID)),
    getChannelDescription(client, channelID).catch(() => ""),
  ]);
  if (!info) throw new Error("频道不存在，或当前身份看不到该频道");
  return {
    id: Number(channelID),
    parentID: Number(info.parentID ?? 0),
    order: Number(info.order ?? 0),
    name: info.name,
    topic: info.topic ?? "",
    description: info.description || description || "",
    hasPassword: Boolean(info.hasPassword),
    type: info.isDefault ? "default" : info.isPermanent ? "permanent" : info.isSemiPermanent ? "semi" : "temporary",
    music: info.codec === Codec.OpusMusic,
    quality: Number(info.codecQuality ?? 6),
    maxClients: Number(info.maxClients ?? -1),
    talkPower: Number(info.neededTalkPower ?? 0),
  };
}

/* ---------------- permissions ---------------- */

/** One place for the four things that hold permissions in this UI. */
const PERMISSION_TARGETS = {
  "server-group": {
    list: listServerGroupPermissions,
    add: (client, target, rows) => addServerGroupPermissions(client, target, rows),
    remove: deleteServerGroupPermissions,
  },
  "channel-group": {
    list: listChannelGroupPermissions,
    add: (client, target, rows) => addChannelGroupPermissions(client, target, rows.map(({ permission, value }) => ({ permission, value }))),
    remove: deleteChannelGroupPermissions,
  },
  client: {
    list: listClientPermissions,
    add: (client, target, rows) => addClientPermissions(client, target, rows.map(({ permission, value, skip }) => ({ permission, value, skip }))),
    remove: deleteClientPermissions,
  },
  channel: {
    list: listChannelPermissions,
    add: (client, target, rows) => addChannelPermissions(client, target, rows.map(({ permission, value }) => ({ permission, value }))),
    remove: deleteChannelPermissions,
  },
};

function permissionTarget(p) {
  const target = PERMISSION_TARGETS[p.target];
  if (!target) throw new Error("权限对象不正确");
  return [target, big(p.id, "权限对象")];
}

function permissionName(value) {
  const name = String(value ?? "");
  if (!/^[bi]_[a-z0-9_]{2,80}$/.test(name)) throw new Error("权限代号不正确");
  return name;
}

/** Names and English descriptions of every permission; asked once per connection. */
async function permissionTable(controller, client) {
  if (controller.permissionTable?.client !== client) {
    const rows = await listPermissions(client, { timeoutMs: 15_000 });
    if (client !== controller.client) throw new Error("连接已经断开");
    controller.permissionTable = {
      client,
      rows: rows.map((r) => ({ id: Number(r.id), name: r.name, description: r.description })),
      names: new Map(rows.map((r) => [Number(r.id), r.name])),
    };
  }
  return controller.permissionTable;
}

/* ---------------- files ---------------- */

/** A path inside a channel's file area: absolute, no "..". */
export function filePath(value, label = "路径") {
  const raw = String(value ?? "/").replace(/\\/g, "/");
  if (/[\u0000-\u001f\u007f]/.test(raw) || raw.length > 500) throw new Error(`${label}不正确`);
  const parts = raw.split("/").filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) throw new Error(`${label}不正确`);
  return `/${parts.join("/")}`;
}

const filePassword = (p) => (p.password ? { password: String(p.password) } : {});

/* ---------------- the actions ---------------- */

export const ACTIONS = {
  /* ---- private chat ---- */

  async "private-message"(c, p) {
    const client = c._connected();
    const message = text(p.text, "消息", { max: MAX_TEXT, required: true });
    const uid = String(p.uid ?? "");
    const target = c._onlineClient(p.clientID, uid);
    if (target) {
      await sendPrivateMessage(client, target.id, message);
      c._addPrivate(target.uid || uid, target.nickname, { text: message, self: true });
      return { delivered: "chat" };
    }
    if (!uid) throw new Error("这个人已经不在线了");
    // Offline: the server keeps it as a message until they connect.
    const subject = message.split("\n").find((row) => row.trim() && !row.startsWith(">")) ?? message; // not what it quotes
    await sendOfflineMessage(client, uid, subject.slice(0, 60), message);
    c._addPrivate(uid, "", { text: message, self: true, kind: "offline" });
    return { delivered: "offline" };
  },

  /* ---- between those who use this app: side-notes.mjs ---- */

  recall: (c, p) => c.sideNotes.recall({ id: p.id, uid: String(p.uid ?? "") }),
  react: async (c, p) => { await c.sideNotes.react({ id: p.id, uid: String(p.uid ?? ""), sign: String(p.sign ?? "") }); return {}; },
  typing: async (c, p) => { c._connected(); await c.sideNotes.writing(String(p.uid ?? "")); return {}; },
  sleep: (c, p) => { c._connected(); c.sleepIn(p.minutes); return {}; },

  async "chat-read"(c, p) {
    c.readPrivate(String(p.uid ?? ""));
    return {};
  },

  async "chat-clear"(c, p) {
    c.clearPrivate(p.uid === undefined ? undefined : String(p.uid));
    return {};
  },

  async poke(c, p) {
    const client = c._connected();
    const target = c._onlineClient(p.clientID, p.uid);
    if (!target) throw new Error("这个人已经不在线了");
    const message = text(p.text, "留言", { max: MAX_POKE });
    await pokeClient(client, target.id, message);
    c._addPrivate(target.uid, target.nickname, { text: message, self: true, kind: "poke" });
    return {};
  },

  async "offline-messages"(c) {
    const client = c._connected();
    const rows = await emptyIfNone(listMessages(client));
    const out = [];
    for (const row of rows.slice(0, 50)) {
      const full = await getMessage(client, row.id).catch(() => row);
      out.push({ id: Number(row.id), uid: row.uid, subject: row.subject, text: full.message || row.subject, ts: seconds(row.sentAt), read: Boolean(row.isRead) });
    }
    return { messages: out };
  },

  async "offline-delete"(c, p) {
    await deleteMessage(c._connected(), big(p.id, "消息"));
    return {};
  },

  /* ---- whisper and push-to-talk ---- */

  async whisper(c, p) {
    if (p.off) return c.setWhisper(null);
    const clientIDs = (Array.isArray(p.clientIDs) ? p.clientIDs : []).map((v) => id(v, "成员"));
    const channelIDs = (Array.isArray(p.channelIDs) ? p.channelIDs : []).map((v) => big(v, "频道"));
    if (!clientIDs.length && !channelIDs.length) throw new Error("没有选择密语对象");
    if (clientIDs.length > 32 || channelIDs.length > 255) throw new Error("密语对象太多了");
    return c.setWhisper({ clientIDs, channelIDs });
  },

  async ptt(c, p) {
    c.setPushToTalk(Boolean(p.active));
    return {};
  },

  /* ---- people ---- */

  async "client-info"(c, p) {
    const client = c._connected();
    const clientID = id(p.clientID, "成员");
    const own = clientID === Number(client.clientID);
    const [props, connection] = await Promise.all([
      getClientProperties(client, clientID).catch(() => ({})),
      own ? null : getClientConnectionInfo(client, clientID).catch(() => null),
    ]);
    const entry = c.snapshot.clients.find((item) => Number(item.id) === clientID) ?? client.view.client(clientID);
    if (!entry) throw new Error("这个人已经不在线了");
    return {
      info: {
        uid: entry.uid ?? props.client_unique_identifier ?? "",
        databaseID: Number(entry.databaseID ?? props.client_database_id ?? 0),
        description: props.client_description ?? entry.description ?? "",
        client: clientWords({ version: props.client_version ?? entry.version, platform: props.client_platform ?? entry.platform, metaData: props.client_meta_data ?? entry.metaData }),
        country: props.client_country ?? entry.country ?? "",
        createdAt: Number(props.client_created) ? Number(props.client_created) * 1000 : null,
        connections: Number(props.client_totalconnections) || null,
        connectedMs: connection?.connectedTimeMs ?? null,
        idleMs: connection?.idleTimeMs ?? null,
        pingMs: connection ? Math.round(connection.pingMs) : null,
        loss: connection ? Math.round(connection.serverToClientLoss.total * 1000) / 10 : null,
      },
    };
  },

  async kick(c, p) {
    const client = c._connected();
    const clientID = id(p.clientID, "成员");
    const reasonMessage = text(p.reason, "原因", { max: 40 * 3 });
    const fromServer = p.from === "server";
    await kickClient(client, clientID, fromServer ? Reason.KickServer : Reason.KickChannel, reasonMessage ? { reasonMessage } : undefined);
    c.addLog("info", `已把 ${c._clientName(clientID)} 踢出${fromServer ? "服务器" : "频道"}`);
    return {};
  },

  async ban(c, p) {
    const client = c._connected();
    const clientID = id(p.clientID, "成员");
    const durationSec = integer(p.seconds ?? 0, "时长", 0, 10 * 365 * 86400);
    const reason = text(p.reason, "原因", { max: 80 * 3 });
    const name = c._clientName(clientID);
    await banClient(client, clientID, { ...(durationSec ? { durationMs: durationSec * 1000 } : {}), ...(reason ? { reason } : {}) });
    c.addLog("info", `已封禁 ${name}`);
    return {};
  },

  async "move-client"(c, p) {
    const client = c._connected();
    const channelID = big(p.channelID, "频道");
    const options = p.password ? { password: String(p.password) } : undefined;
    await moveClient(client, id(p.clientID, "成员"), channelID, options);
    return {};
  },

  /** Bring everybody in this client's channel (not itself) into another one. */
  async "move-everyone"(c, p) {
    const client = c._connected();
    const channelID = big(p.channelID, "频道");
    const from = p.fromChannelID ? big(p.fromChannelID, "频道") : BigInt(client.channelID);
    const people = c.snapshot.clients.filter((item) => BigInt(item.channelID ?? 0) === from && Number(item.type ?? 0) === 0);
    const ids = people.map((item) => item.id);
    if (!ids.length || from === channelID) throw new Error("没有人可以移动");
    await moveClients(client, ids, channelID, { continueOnError: true, ...(p.password ? { password: String(p.password) } : {}) });
    return { moved: ids.length };
  },

  /** Stop the server from sending this person's voice to us. Nobody else notices. */
  async "mute-client"(c, p) {
    const client = c._connected();
    const clientID = id(p.clientID, "成员");
    await (p.muted ? muteClients : unmuteClients)(client, [clientID]);
    c.setClientMuted(clientID, Boolean(p.muted));
    return {};
  },

  async contact(c, p) {
    c.updateContact(String(p.uid ?? ""), p);
    return {};
  },

  async talker(c, p) {
    await editClient(c._connected(), id(p.clientID, "成员"), { isTalker: Boolean(p.allowed) });
    return {};
  },

  async "request-talk"(c, p) {
    const active = Boolean(p.active);
    await updateClient(c._connected(), { isRequestingTalk: active, ...(active ? { talkRequestMessage: text(p.text, "留言", { max: 50 * 3 }) } : {}) });
    return {};
  },

  async complain(c, p) {
    await addComplaint(c._connected(), big(p.databaseID, "成员"), text(p.text, "投诉内容", { max: 200 * 3, required: true }));
    return {};
  },

  /* ---- this client ---- */

  async away(c, p) {
    await c.setAway(Boolean(p.away), text(p.message, "留言", { max: 80 * 3 }));
    return {};
  },

  async nickname(c, p) {
    const nickname = text(p.nickname, "昵称", { max: 30 * 4, required: true });
    const length = [...nickname].length;
    if (length < 3 && Buffer.byteLength(nickname) < 3) throw new Error("昵称太短了");
    if (length > 30) throw new Error("昵称最多 30 个字");
    await updateClient(c._connected(), { nickname });
    c.rename(nickname);
    return {};
  },

  async "avatar-remove"(c) {
    await dropAvatar(c._connected());
    c.forgetOwnAvatar();
    return {};
  },

  /* ---- channels ---- */

  async "channel-info"(c, p) {
    return { channel: await readChannel(c._connected(), big(p.channelID, "频道")) };
  },

  async "channel-create"(c, p) {
    const client = c._connected();
    const settings = channelSettings(p, { create: true });
    const before = BigInt(client.channelID ?? 0);
    const channelID = BigInt(await createChannel(client, settings));
    const here = () => BigInt(client.channelID ?? 0) === channelID;
    c.addLog("ok", `已创建频道：${settings.name}`);
    if (p.icon) c.setChannelIcon(Number(channelID), p.icon);
    // The server moves the creator of a temporary channel by itself.
    const temporary = p.type === "temporary" || p.type === undefined;
    if (p.enter && !here()) {
      await moveClient(client, client.clientID, channelID, settings.password ? { password: settings.password } : undefined)
        .catch((error) => { if (!here()) throw error; });
    } else if (!p.enter && !temporary && before && here()) {
      await moveClient(client, client.clientID, before).catch(() => {});
    }
    c._scheduleSnapshotRefresh(60);
    return { channelID: Number(channelID) };
  },

  async "channel-edit"(c, p) {
    const client = c._connected();
    const channelID = big(p.channelID, "频道");
    if (Object.hasOwn(p, "icon")) c.setChannelIcon(Number(channelID), p.icon);
    const settings = channelSettings(p);
    const current = c.snapshot.channels.find((item) => BigInt(item.id) === channelID);
    if (Object.hasOwn(p, "parentID") && current && Number(current.parentID) !== Number(p.parentID)) {
      const { order, ...rest } = settings;
      await moveChannel(client, channelID, bigOrZero(p.parentID, "上级频道"), order === undefined ? undefined : { order });
      if (Object.keys(rest).length) await editChannel(client, channelID, rest);
    } else if (Object.keys(settings).length) {
      await editChannel(client, channelID, settings);
    }
    c._scheduleSnapshotRefresh(60);
    return {};
  },

  async "channel-delete"(c, p) {
    await deleteChannel(c._connected(), big(p.channelID, "频道"), { force: Boolean(p.force) });
    c._scheduleSnapshotRefresh(60);
    return {};
  },

  /** Only on this computer: TeamSpeak's own channel icons are 16 px images. */
  async "channel-icon"(c, p) {
    c.setChannelIcon(id(p.channelID, "频道"), p.icon ?? "");
    return {};
  },

  /* ---- groups and permissions ---- */

  async "server-group"(c, p) {
    const client = c._connected();
    const databaseID = big(p.databaseID, "成员");
    const groupID = big(p.groupID, "权限组");
    await (p.member ? addClientToServerGroup : removeClientFromServerGroup)(client, groupID, databaseID);
    c._scheduleSnapshotRefresh(120);
    return {};
  },

  async "channel-group"(c, p) {
    const client = c._connected();
    await setClientChannelGroup(client, big(p.groupID, "权限组"), big(p.channelID, "频道"), big(p.databaseID, "成员"));
    c._scheduleSnapshotRefresh(120);
    return {};
  },

  async "group-members"(c, p) {
    const client = c._connected();
    const groupID = big(p.groupID, "权限组");
    if (p.kind === "channel") {
      const rows = await emptyIfNone(listChannelGroupClients(client, { groupID }));
      return { members: rows.map((r) => ({ databaseID: Number(r.databaseID), channelID: Number(r.channelID), name: "", uid: "" })) };
    }
    const rows = await emptyIfNone(listServerGroupClients(client, groupID, { names: true }));
    return { members: rows.map((r) => ({ databaseID: Number(r.databaseID), name: r.nickname, uid: r.uid })) };
  },

  async "group-create"(c, p) {
    const client = c._connected();
    const name = text(p.name, "组名", { max: 30 * 3, required: true });
    const source = bigOrZero(p.copyFrom, "权限组");
    const channel = p.kind === "channel";
    let groupID;
    if (source) groupID = await (channel ? copyChannelGroup : copyServerGroup)(client, source, 0n, name, REGULAR_GROUP);
    else groupID = await (channel ? createChannelGroup : createServerGroup)(client, name, REGULAR_GROUP);
    return { groupID: Number(groupID) };
  },

  async "group-rename"(c, p) {
    const name = text(p.name, "组名", { max: 30 * 3, required: true });
    await (p.kind === "channel" ? renameChannelGroup : renameServerGroup)(c._connected(), big(p.groupID, "权限组"), name);
    return {};
  },

  async "group-delete"(c, p) {
    await (p.kind === "channel" ? deleteChannelGroup : deleteServerGroup)(c._connected(), big(p.groupID, "权限组"), { force: Boolean(p.force) });
    return {};
  },

  async permissions(c, p) {
    const client = c._connected();
    const [target, targetID] = permissionTarget(p);
    const table = await permissionTable(c, client);
    const rows = await emptyIfNone(target.list(client, targetID));
    return {
      all: table.rows,
      set: rows.map((r) => ({
        name: r.permission.name ?? table.names.get(Number(r.permission.id)) ?? `#${r.permission.id}`,
        value: r.value,
        negated: r.negated,
        skip: r.skip,
      })),
    };
  },

  async "permissions-save"(c, p) {
    const client = c._connected();
    const [target, targetID] = permissionTarget(p);
    const set = (Array.isArray(p.set) ? p.set : []).map((row) => ({
      permission: permissionByName(permissionName(row.name)),
      value: integer(row.value, "权限数值", -1, 2 ** 31 - 1),
      negated: Boolean(row.negated),
      skip: Boolean(row.skip),
    }));
    const remove = (Array.isArray(p.remove) ? p.remove : []).map((name) => permissionByName(permissionName(name)));
    if (remove.length) await target.remove(client, targetID, remove);
    if (set.length) await target.add(client, targetID, set);
    c._refreshOwnPermissions(300);
    return {};
  },

  /* ---- privilege keys, bans, complaints ---- */

  async "key-use"(c, p) {
    await usePrivilegeKey(c._connected(), text(p.key, "权限密钥", { max: 200, required: true }));
    c.addLog("ok", "权限密钥已生效");
    c._scheduleSnapshotRefresh(120);
    return {};
  },

  async "key-create"(c, p) {
    const client = c._connected();
    const description = text(p.description, "备注", { max: 200 });
    const groupID = big(p.groupID, "权限组");
    const key = p.kind === "channel"
      ? { channelGroupID: groupID, channelID: big(p.channelID, "频道"), description }
      : { serverGroupID: groupID, description };
    return { key: await addPrivilegeKey(client, key) };
  },

  async "key-list"(c) {
    const rows = await emptyIfNone(listPrivilegeKeys(c._connected()));
    return {
      keys: rows.map((k) => ({
        key: k.token,
        serverGroupID: Number(k.serverGroupID ?? 0),
        channelGroupID: Number(k.channelGroupID ?? 0),
        channelID: Number(k.channelID ?? 0),
        description: k.description,
        ts: seconds(k.createdAt),
      })),
    };
  },

  async "key-delete"(c, p) {
    await deletePrivilegeKey(c._connected(), text(p.key, "权限密钥", { max: 200, required: true }));
    return {};
  },

  async "ban-list"(c) {
    const rows = await emptyIfNone(listBans(c._connected()));
    return {
      bans: rows.map((b) => ({
        id: Number(b.id),
        name: b.lastNickname || b.name || b.ip || b.uid || b.mytsid,
        by: b.invokerName,
        reason: b.reason,
        ts: seconds(b.createdAt),
        durationMs: b.durationMs,
        kind: b.ip ? "ip" : b.uid ? "uid" : b.name ? "name" : "account",
      })),
    };
  },

  async "ban-delete"(c, p) {
    await deleteBan(c._connected(), big(p.id, "封禁"));
    return {};
  },

  async "complaint-list"(c) {
    const rows = await emptyIfNone(listComplaints(c._connected()));
    return {
      complaints: rows.map((r) => ({
        targetDatabaseID: Number(r.targetDatabaseID),
        fromDatabaseID: Number(r.fromDatabaseID),
        target: r.targetName,
        from: r.fromName,
        text: r.message,
        ts: seconds(r.createdAt),
      })),
    };
  },

  async "complaint-delete"(c, p) {
    await deleteComplaint(c._connected(), big(p.targetDatabaseID, "成员"), big(p.fromDatabaseID, "成员"));
    return {};
  },

  /* ---- channel files ---- */

  async files(c, p) {
    const path = filePath(p.path);
    const client = c._connected();
    return { path, files: await emptyIfNone(listFolder(client, big(p.channelID, "频道"), path, filePassword(p))), storage: usesS3(client) ? "s3" : "classic" };
  },

  async "file-delete"(c, p) {
    await removeFile(c._connected(), big(p.channelID, "频道"), filePath(p.path), filePassword(p));
    return {};
  },

  async "file-folder"(c, p) {
    return makeFolder(c._connected(), big(p.channelID, "频道"), filePath(p.path), filePassword(p));
  },

  async "file-rename"(c, p) {
    await moveFile(c._connected(), big(p.channelID, "频道"), filePath(p.path), filePath(p.to), filePassword(p));
    return {};
  },

  /* ---- stickers ---- */

  async stickers(c) { return { mine: c.stickers.list() }; },
  async "sticker-front"(c, p) { c.stickers.toFront(String(p.id)); return {}; },
  async "sticker-remove"(c, p) { c.stickers.remove(String(p.id)); return {}; },
  "sticker-place": (c, p) => placeSticker(c, String(p.id)),
  async "sticker-share"(c, p) {
    c._connected();
    return shareSticker(c, c.stickers.read(String(p.id)).data);
  },
  "server-stickers": (c) => sharedStickers(c),
  async "server-sticker-remove"(c, p) {
    const name = text(p.name, "表情", { max: 200, required: true });
    if (name.includes("/")) throw new Error("名字不正确");
    await unshareSticker(c, name);
    return {};
  },

  /* ---- sound board ---- */

  async sounds(c) { return { mine: c.sounds.list() }; },
  "server-sounds": async (c) => ({ sounds: await serverSounds(c) }),
  async "sound-play"(c, p) {
    c._connected();
    await c.player.play(c, String(p.from), String(p.file), c.settings.soundGain / 100);
    return {};
  },
  async "sound-stop"(c) { c.voice?.stopClip(); return {}; },
  async "sound-rename"(c, p) {
    const old = describe(String(p.file));
    if (!old) throw new Error("没有这个音效");
    const to = fileName({ ...old, sign: p.sign ?? old.sign, name: p.name ?? old.name });
    if (to !== old.file) { if (p.from === "server") await renameServerSound(c, old.file, to); else c.sounds.rename(old.file, to); }
    return { file: to };
  },
  async "sound-remove"(c, p) {
    if (p.from === "server") await removeServerSound(c, String(p.file)); else c.sounds.remove(String(p.file));
    return {};
  },
  "sound-share": (c, p) => shareSound(c, String(p.file), c.sounds.read(String(p.file))),
  async "sound-keep"(c, p) { return c.sounds.add(String(p.file), await readSound(c, "server", String(p.file))); },

  /* ---- new versions ---- */

  /* ---- song requests: song-site.mjs ---- */

  "songs-watch": (c, p) => { c.songSite.watch(Boolean(p.on)); },
  async "songs-login"(c, p) { await c.songSite.login(text(p.password, "口令", { max: 300 })); return {}; },
  async "songs-borrow"(c, p) { return { inside: await c.songSite.borrow(p.cookies) }; },
  "songs-logout": (c) => { c.songSite.logout(); },
  async "songs-bot"(c, p) { await c.songSite.useBot(p.id); return {}; },
  "song-order": (c, p) => c.songSite.order(String(p.what), p.value),
  "song-search": (c, p) => c.songSite.search({ query: p.query, source: String(p.source ?? ""), offset: p.offset }),
  "song-history": (c) => c.songSite.history(),
  async "song-lyrics"(c, p) { return { lines: await c.songSite.guessed(String(p.key)) }; },
  async "song-words"(c, p) { return { lines: await c.songSite.words(String(p.key)) }; },

  "song-lists": (c) => c.songSite.lists(),
  "song-list": (c, p) => c.songSite.list(p),
  "song-list-add": (c, p) => c.songSite.addToList(p, p.key),
  async "song-list-take"(c, p) { await c.songSite.takeFromList(p, String(p.key), Number(p.index)); return {}; },
  async "song-list-rename"(c, p) { await c.songSite.renameList(p, p.to); return {}; },
  async "song-list-remove"(c, p) { await c.songSite.removeList(p); return {}; },
  "song-peek": (c, p) => c.songSite.peek(p),
  "song-ai": (c, p) => c.songSite.askAi(p.turns),
  "song-ai-about": (c) => c.songSite.ai(),
  async "song-find"(c, p) { return { song: await c.songSite.find(p) }; },
  "song-shared": (c, p) => c.songSite.shared(text(p.text, "内容", { max: 5000 })),
  "songs-add-all": (c, p) => { c.songSite.addAll(p); },
  "songs-save-all": (c, p) => c.songSite.saveAll(p),
  "songs-stop": (c) => { c.songSite.stopWork(); },
  "songs-sign-in": (c, p) => c.songSite.signIn(p.name, p.password),
  async "songs-sign-out"(c) { await c.songSite.signOut(); return { user: c.songSite.user }; },
  "songs-rules": (c) => c.songSite.rules(),
  async "songs-rule"(c, p) { await c.songSite.setRule(String(p.part), String(p.key ?? "on"), p.on); return {}; },

  "alert-test": (c) => { c.alerts.test(8000); },
  "update-check": async (c) => ({ found: await c.updates.check() }),
  "update-download": (c) => { c.updates.download(); },
  "update-cancel": (c) => { c.updates.cancel(); },

  /* ---- screen share, TeamSpeak 6 ---- */

  "share-start": (c, p) => shareAction(c, (s) => s.publish({ name: text(p.name, "名字", { max: 200 }), audio: p.audio, source: p.source, ask: p.ask })),
  "share-stop": (c) => shareAction(c, (s) => s.stop()),
  "share-accept": (c, p) => shareAction(c, (s) => s.accept(id(p.viewer, "成员"), p.offer)),
  "share-drop": (c, p) => shareAction(c, (s) => s.drop(id(p.viewer, "成员"))),
  "share-deny": (c, p) => shareAction(c, (s) => s.deny(id(p.viewer, "成员"))),
  "share-watch": (c, p) => shareAction(c, (s) => s.watch(streamID(p.stream))),
  "share-answer": (c, p) => shareAction(c, (s) => s.answer(streamID(p.stream), p.answer)),
  "share-leave": (c, p) => shareAction(c, (s) => s.leave(streamID(p.stream))),
  "share-candidate": (c, p) => shareAction(c, (s) => s.sendCandidate(p)),
  "share-reset": (c) => shareAction(c, (s) => s.reset()),

  /* ---- identity ---- */

  /** The identity is this user's account on every server: shown only on request. */
  async "identity-export"(c) {
    return c.exportIdentity();
  },
};
