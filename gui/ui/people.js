// What can be done with one person: menu, groups, move, kick, ban, details.
import { S, act, avatar, can, channelById, channelLook, clientById, duration, h, hereId, ic, isPhone, nameOf, noteOf, selfId, spacerText, tile } from "./core.js";
import { ask, attempt, card, group, hint, line, openDialog, openMenu, slider, toggle } from "./overlay.js";
import { childrenIndex } from "./channels.js";
import { openKeyCreate, openPermissions } from "./perms.js";
import { streamOf, watch } from "./share.js";
import { openPrivate, setPage, showChat } from "./shell.js";
import { lockWhisper } from "./whisper.js";

const GROUP_LOOK = [
  [/管理|admin|owner|服主|腐竹/i, "crown-simple", "amber"],
  [/操作|operator|moderator|版主|房管/i, "user-switch", "teal"],
  [/歌|音乐|dj|music|bot|机器人/i, "music-note", "ice"],
  [/访客|游客|guest|默认|普通|成员|normal/i, "user", "slate"],
  [/voice|发言|主播/i, "microphone", "violet"],
];
export function groupLook(name, channel = false) {
  const found = GROUP_LOOK.find(([pattern]) => pattern.test(name));
  if (found) return [found[1], found[2]];
  return channel ? ["shield-check", "rose"] : ["star", "blue"];
}

export const serverGroups = () => S.state.groups?.server ?? [];
export const channelGroups = () => S.state.groups?.channel ?? [];
const groupsOf = (c) => serverGroups().filter((g) => c.serverGroups.includes(g.id));

/** Current data of a person whose menu stays open while the state moves on. */
const fresh = (c) => clientById(c.id) ?? c;

function volumeRow(c) {
  const start = S.state.contacts[c.uid]?.volume ?? 100;
  const value = h("span", { class: "volume-value" }, `${start}%`);
  return h("div", { class: "volume-row", title: "只改变你听到的大小" }, ic("speaker-high:fill", 20),
    slider({ min: 0, max: 200, step: 5, value: start, mark: 100, label: `${c.nickname}的音量，只对你有效`, oninput: (v) => { value.textContent = `${v}%`; }, onchange: attempt((v) => act("contact", { uid: c.uid, name: c.nickname, volume: v })) }), value);
}

/** What we call someone, only here. Empty takes it away. */
export async function editNote({ uid, nickname }) {
  const note = await ask({ title: `给 ${nickname} 加备注`, text: "只有你看得到，叫他和回复他时还是用他的昵称。", ok: "保存", input: { value: noteOf(uid), placeholder: nickname, max: 30 } });
  if (note !== false) await attempt(() => act("contact", { uid, name: nickname, note: note.trim() }))();
}

const talkNeeded = (c) => (channelById(c.channelID)?.neededTalkPower ?? 0) > c.talkPower;

const actions = {
  poke: async (c) => {
    const text = await ask({ title: `戳 ${c.nickname} 一下`, ok: "戳", input: { placeholder: "可以带一句话", max: 100 } });
    if (text !== false) await attempt(() => act("poke", { clientID: c.id, uid: c.uid, text }), "戳过了")();
  },
  mute: (c) => attempt(() => act("mute-client", { clientID: c.id, muted: !fresh(c).isMuted }))(),
  quiet: (c) => attempt(() => act("contact", { uid: c.uid, name: c.nickname, quiet: !S.state.contacts[c.uid]?.quiet }))(),
  friend: (c) => attempt(() => act("contact", { uid: c.uid, name: c.nickname, friend: !S.state.contacts[c.uid]?.friend }))(),
  talker: (c) => attempt(() => act("talker", { clientID: c.id, allowed: !fresh(c).isTalker }))(),
  move: (c, channelID) => attempt(() => act("move-client", { clientID: c.id, channelID, password: S.local.passwords.get(channelID) }))(),
  kick: async (c, from) => {
    const reason = await ask({ title: from === "server" ? `把 ${c.nickname} 踢出服务器？` : `把 ${c.nickname} 踢出频道？`, text: from === "server" ? "他可以马上重新连上来。不想让他回来就用封禁。" : "他会回到默认频道。", ok: "踢出", danger: true, input: { placeholder: "原因，可以不写", max: 40 } });
    if (reason !== false) await attempt(() => act("kick", { clientID: c.id, from, reason }))();
  },
  ban: async (c) => {
    const max = S.state.permissions?.i_client_ban_max_bantime;
    const times = [["10 分钟", 600], ["1 小时", 3600], ["1 天", 86400], ["7 天", 604800], ["30 天", 2592000], ["永久", 0]]
      .filter(([, s]) => max === undefined || max === -1 || max === 0 || (s > 0 && s <= max));
    const answer = await ask({ title: `封禁 ${c.nickname}？`, text: "按他的身份和 IP 封禁，期间连不上这个服务器。", ok: "封禁", danger: true, choices: times.map(([text, value]) => ({ text, value })), input: { placeholder: "原因，可以不写", max: 80 } });
    if (answer) await attempt(() => act("ban", { clientID: c.id, seconds: answer.choice, reason: answer.text }), "已封禁")();
  },
  complain: async (c) => {
    const text = await ask({ title: `投诉 ${c.nickname}`, text: "管理员能看到投诉内容和你的名字。", ok: "提交", input: { placeholder: "发生了什么", max: 200 } });
    if (text) await attempt(() => act("complain", { databaseID: c.databaseID, text }), "投诉已提交")();
  },
};

/** Channels as menu items or lines, in list order. */
function channelChoices(c) {
  const index = childrenIndex();
  const out = [];
  const walk = (parent, depth) => {
    for (const ch of index.get(parent) ?? []) {
      if (spacerText(ch) === null && ch.id !== c.channelID) out.push([ch, depth]);
      walk(ch.id, spacerText(ch) === null ? depth + 1 : depth);
    }
  };
  walk(0, 0);
  // The one we are in first: "bring them here" is the usual wish.
  return out.sort((a, b) => (b[0].id === hereId()) - (a[0].id === hereId()));
}

const setServerGroup = (c, g) => attempt(async () => {
  const member = !fresh(c).serverGroups.includes(g.id);
  await act("server-group", { databaseID: c.databaseID, groupID: g.id, member });
})();
const setChannelGroup = (c, g) => attempt(() => act("channel-group", { databaseID: c.databaseID, groupID: g.id, channelID: c.channelID }))();

const canGroup = () => can("i_group_member_add_power", "i_group_member_remove_power");
const joinedFor = new Map(); // person and session -> when they connected, from the server
async function subtitleOf(c, node) {
  const key = `${c.id} ${c.uid}`;
  try {
    if (!joinedFor.has(key)) {
      const { info } = await act("client-info", { clientID: c.id });
      if (info.connectedMs) joinedFor.set(key, Date.now() - info.connectedMs);
    }
    const since = joinedFor.get(key);
    if (since) node.textContent = node.dataset.short ? `已连接 ${duration(Date.now() - since)}` : `在 ${channelById(c.channelID)?.name ?? "别的频道"}，已连接 ${duration(Date.now() - since)}`;
  } catch { /* not allowed to see: the channel is enough */ }
}

/** Show the screen that this person shares. */
export function see(c) {
  if (S.local.page !== "private") setPage("channels");
  showChat(true);
  watch(streamOf(c.id));
}

/** `find` searches the open conversation with this one. */
export function memberMenu(c, anchor, event = null, { find = null } = {}) {
  if (c.id === selfId()) return;
  if (isPhone()) return void memberSheet(c, find);
  const small = h("small", { dataset: { short: "1" } }, `在 ${channelById(c.channelID)?.name ?? "别的频道"}`);
  subtitleOf(c, small);
  const groupItems = () => [
    ...serverGroups().map((g) => ({ tile: tile(groupLook(g.name), 28), text: g.name, checked: c.serverGroups.includes(g.id), disabled: g.id === S.state.groups.defaultServerGroup, run: () => setServerGroup(c, g) })),
    "-", { icon: "sliders-horizontal", text: "管理权限组", run: () => openPermissions({ target: "server-group" }) },
  ];
  const channelGroupItems = () => channelGroups().map((g) => ({ tile: tile(groupLook(g.name, true), 28), text: g.name, checked: c.channelGroupID === g.id, run: () => setChannelGroup(c, g) }));
  const r = anchor?.getBoundingClientRect();
  openMenu([
    h("div", { class: "menu-head" }, avatar(c, 36), h("div", {}, h("b", {}, nameOf(c)), small)),
    "-",
    streamOf(c.id) ? { icon: "monitor-play", text: "看他的屏幕", run: () => see(c) } : null,
    c.uid ? { icon: "chat-circle-dots", text: "私聊", run: () => openPrivate(c.uid, c.nickname) } : null,
    can("i_client_whisper_power") ? { icon: "ear", text: "密语", run: () => lockWhisper(c) } : null,
    can("i_client_poke_power") ? { icon: "hand-pointing", text: "戳一下", run: () => actions.poke(c) } : null,
    can("i_client_move_power") ? { icon: "arrows-left-right", text: "移到频道", sub: () => channelChoices(c).map(([ch]) => ({ tile: tile(channelLook(ch), 26), text: ch.name, hint: ch.id === hereId() ? "你这里" : "", run: () => actions.move(c, ch.id) })) } : null,
    "-",
    volumeRow(c),
    { icon: "speaker-slash", text: "只对我静音", checked: c.isMuted, run: () => actions.mute(c) },
    c.uid ? { icon: "pencil-simple", text: "备注", hint: noteOf(c.uid), run: () => editNote(c) } : null,
    c.uid ? { icon: "bell", text: "他的消息提醒我", checked: !S.state.contacts[c.uid]?.quiet, run: () => actions.quiet(c) } : null,
    c.uid ? { icon: "star", text: "好友", checked: Boolean(S.state.contacts[c.uid]?.friend), run: () => actions.friend(c) } : null,
    talkNeeded(c) || c.isTalker ? { icon: "microphone", text: "允许说话", checked: c.isTalker, run: () => actions.talker(c) } : null,
    "-",
    canGroup() ? { icon: "shield-check", text: "服务器组", sub: groupItems } : null,
    canGroup() ? { icon: "users-three", text: "频道组", sub: channelGroupItems } : null,
    canGroup() ? { icon: "sliders-horizontal", text: "单独给某项权限", run: () => openPermissions({ target: "client", id: c.databaseID, name: c.nickname }) } : null,
    { icon: "info", text: "详细信息", run: () => showInfo(c) },
    { icon: "warning-circle", text: "投诉", run: () => actions.complain(c) },
    can("i_client_kick_from_channel_power", "i_client_kick_from_server_power", "i_client_ban_power") ? "-" : null,
    can("i_client_kick_from_channel_power") ? { icon: "sign-out", text: "踢出频道", danger: true, run: () => actions.kick(c, "channel") } : null,
    can("i_client_kick_from_server_power") ? { icon: "plugs", text: "踢出服务器", danger: true, run: () => actions.kick(c, "server") } : null,
    can("i_client_ban_power") ? { icon: "prohibit", text: "封禁", danger: true, run: () => actions.ban(c) } : null,
  ], { cls: "person", ...(event?.clientX ? { x: event.clientX, y: event.clientY } : { x: (r?.right ?? 200) - 40, y: r?.top ?? 100 }) });
}

function memberSheet(c, find = null) {
  const small = h("p", { class: "quiet" }, `在 ${channelById(c.channelID)?.name ?? "别的频道"}${c.isAway ? "，离开" : ""}`);
  subtitleOf(c, small);
  const big = (icon, text, tone, run) => h("button", { class: `big-action glass ${tone}`, onclick: () => { dialog.close(); run(); } }, ic(`${icon}:fill`, 26), text);
  const go = (props, run) => line({ ...props, onclick: () => { dialog.close(); run(); } });
  const chips = groupsOf(c).map((g) => { const [icon, color] = groupLook(g.name); return h("span", { class: "tag", dataset: { color } }, ic(`${icon}:fill`, 15), g.name); });
  const dialog = openDialog({
    title: nameOf(c), sheet: true, cls: "person-sheet", width: 420,
    body: [
      h("div", { class: "person-head" }, avatar(c, 84), h("div", {}, h("h2", {}, nameOf(c)), noteOf(c.uid) ? h("p", { class: "quiet" }, `昵称 ${c.nickname}`) : null, small, h("div", { class: "tags" }, chips))),
      h("div", { class: "big-actions" },
        c.uid ? big("chat-circle-dots", "私聊", "sky", () => openPrivate(c.uid, c.nickname)) : null,
        can("i_client_whisper_power") && c.uid ? big("ear", "密语", "lilac", () => lockWhisper(c)) : null,
        can("i_client_poke_power") ? big("hand-pointing", "戳一下", "gold", () => actions.poke(c)) : null,
        can("i_client_move_power") ? big("arrows-left-right", "移到频道", "mint", () => pickChannel(c)) : null),
      streamOf(c.id) ? h("button", { class: "pill primary wide", onclick: () => { dialog.close(); see(c); } }, ic("monitor-play:fill", 21), "看他的屏幕") : null,
      card(volumeRow(c)),
      c.uid ? card(
        find ? go({ left: ic("magnifying-glass", 24), text: "搜索聊天记录", more: true }, find) : null,
        go({ left: ic("pencil-simple", 24), text: "备注", value: noteOf(c.uid) || "没有写", more: true }, () => editNote(c)),
        line({ left: ic("star", 24), text: "好友", right: toggle(Boolean(S.state.contacts[c.uid]?.friend), "好友", () => actions.friend(c)) }),
        line({ left: ic("bell", 24), text: "他的消息提醒我", right: toggle(!S.state.contacts[c.uid]?.quiet, "他的消息提醒我", () => actions.quiet(c)) })) : null,
      card(
        canGroup() ? go({ left: ic("shield-check", 24), text: "给权限", value: groupsOf(c).map((g) => g.name).join("、"), more: true }, () => openGroups(c)) : null,
        line({ left: ic("speaker-slash", 24), text: "只对我静音", right: toggle(c.isMuted, "只对我静音", () => actions.mute(c)) }),
        talkNeeded(c) || c.isTalker ? line({ left: ic("microphone", 24), text: "允许说话", right: toggle(c.isTalker, "允许说话", () => actions.talker(c)) }) : null,
        go({ left: ic("info", 24), text: "详细信息", more: true }, () => showInfo(c)),
        go({ left: ic("warning-circle", 24), text: "投诉", more: true }, () => actions.complain(c))),
      can("i_client_kick_from_channel_power", "i_client_kick_from_server_power", "i_client_ban_power") ? card(
        can("i_client_kick_from_channel_power") ? go({ left: ic("sign-out", 24), text: "踢出频道", danger: true }, () => actions.kick(c, "channel")) : null,
        can("i_client_kick_from_server_power") ? go({ left: ic("plugs", 24), text: "踢出服务器", danger: true }, () => actions.kick(c, "server")) : null,
        can("i_client_ban_power") ? go({ left: ic("prohibit", 24), text: "封禁", danger: true }, () => actions.ban(c)) : null) : null,
    ],
  });
}

/** Someone who is not online: { uid, nickname, avatar }. */
export function openContact(who, { find = null } = {}) {
  const go = (props, run) => line({ ...props, onclick: () => { dialog.close(); run(); } });
  const dialog = openDialog({
    title: nameOf(who), sheet: true, cls: "person-sheet", width: 420,
    body: [
      h("div", { class: "person-head" }, avatar({ ...who, nickname: nameOf(who) }, 84), h("div", {}, h("h2", {}, nameOf(who)), noteOf(who.uid) ? h("p", { class: "quiet" }, `昵称 ${who.nickname}`) : null, h("p", { class: "quiet" }, "不在线"))),
      card(
        find ? go({ left: ic("magnifying-glass", 24), text: "搜索聊天记录", more: true }, find) : null,
        go({ left: ic("pencil-simple", 24), text: "备注", value: noteOf(who.uid) || "没有写", more: true }, () => editNote(who)),
        line({ left: ic("star", 24), text: "好友", right: toggle(Boolean(S.state.contacts[who.uid]?.friend), "好友", () => actions.friend(who)) }),
        line({ left: ic("bell", 24), text: "他的消息提醒我", right: toggle(!S.state.contacts[who.uid]?.quiet, "他的消息提醒我", () => actions.quiet(who)) })),
      group("唯一标识", card(h("p", { class: "code selectable" }, who.uid))),
    ],
  });
}

function pickChannel(c) {
  const dialog = openDialog({
    title: `把 ${nameOf(c)} 移到`, sheet: true, width: 420,
    body: card(channelChoices(c).map(([ch, depth]) => {
      const row = line({ left: tile(channelLook(ch), 38), text: ch.name, sub: ch.id === hereId() ? "你在这里" : "", onclick: () => { dialog.close(); actions.move(c, ch.id); } });
      row.style.paddingLeft = `${14 + Math.min(depth, 3) * 18}px`;
      return row;
    })),
  });
}

/** "CN" -> "中国" */
function regionName(code) {
  try { return /^[A-Z]{2}$/.test(code) ? new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(code) : ""; } catch { return code; }
}

async function showInfo(c) {
  const body = h("div", { class: "stack-gap" }, hint("正在读取…"));
  const dialog = openDialog({ title: nameOf(c), sub: groupsOf(c).map((g) => g.name).join("、"), body, width: 460, sheet: true });
  try {
    const { info } = await act("client-info", { clientID: c.id });
    const row = (text, value) => (value ? line({ text, value: String(value) }) : null);
    const day = (ts) => new Date(ts).toLocaleDateString("zh-CN");
    body.replaceChildren(
      ...[info.description ? card(h("p", { class: "description selectable" }, info.description)) : null,
        card(row("连接了", info.connectedMs ? duration(info.connectedMs) : ""), row("没说话", info.idleMs > 60000 ? duration(info.idleMs) : ""), row("延迟", info.pingMs !== null ? `${info.pingMs} ms${info.loss ? `，丢包 ${info.loss}%` : ""}` : ""),
          row("客户端", info.client), row("地区", regionName(info.country)), row("第一次来", info.createdAt ? day(info.createdAt) : ""), row("来过", info.connections ? `${info.connections} 次` : ""))].filter(Boolean),
      group("唯一标识", card(h("p", { class: "code selectable" }, info.uid || "看不到"))));
  } catch (error) {
    body.replaceChildren();
    dialog.setError(error.message);
  }
}

/* ---------------- groups page ---------------- */

export function openGroups(c) {
  const servers = h("section", { class: "card" });
  const channels = h("section", { class: "card" });
  const channelName = channelById(c.channelID)?.name ?? "";
  const mine = new Set(c.serverGroups);
  let inChannel = c.channelGroupID;

  const draw = () => {
    servers.replaceChildren(...serverGroups().map((g) => {
      const fallback = g.id === S.state.groups.defaultServerGroup;
      const box = toggle(mine.has(g.id), g.name, async (on, input) => {
        input.disabled = true;
        try {
          await act("server-group", { databaseID: c.databaseID, groupID: g.id, member: on });
          if (on) mine.add(g.id); else mine.delete(g.id);
          dialog.setError("");
        } catch (error) { dialog.setError(error.message); }
        draw();
      }, { disabled: fallback });
      return line({ left: tile(groupLook(g.name), 38), text: g.name, sub: fallback ? "没选别的组时默认是它" : "", right: box });
    }));
    channels.replaceChildren(...channelGroups().map((g) => h("button", {
      class: "line", role: "radio", "aria-checked": String(g.id === inChannel), onclick: async () => {
        try { await act("channel-group", { databaseID: c.databaseID, groupID: g.id, channelID: c.channelID }); inChannel = g.id; dialog.setError(""); } catch (error) { dialog.setError(error.message); }
        draw();
      },
    }, tile(groupLook(g.name, true), 38), h("span", { class: "line-text" }, h("b", {}, g.name)), h("i", { class: "radio" }, ic("check:bold", 15)))));
  };
  const dialog = openDialog({
    title: "给权限", width: 480,
    action: h("button", { class: "round", "aria-label": "单独给某项权限", title: "单独给某项权限", onclick: () => openPermissions({ target: "client", id: c.databaseID, name: c.nickname }) }, ic("sliders-horizontal", 22)),
    body: [
      h("div", { class: "who glass" }, avatar(c, 50), h("div", {}, h("b", {}, c.nickname), h("small", {}, "改完马上生效，不用重连"))),
      serverGroups().length ? group("整个服务器，可以多选", servers) : hint("看不到服务器组"),
      channelGroups().length ? group(`只在 ${channelName} 频道，选一个`, channels) : null,
      can("b_virtualserver_token_add") ? card(line({ left: ic("key", 24), text: "生成权限密钥", sub: "发给还没上线的人，用一次就失效", more: true, onclick: () => openKeyCreate() })) : null,
    ],
  });
  draw();
}
