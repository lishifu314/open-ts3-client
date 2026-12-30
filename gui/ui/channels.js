// Channel list, channel menu, and the form that creates or edits a channel.
import { S, TILE_COLORS, TILE_ICONS, act, api, avatar, can, changed, channelById, channelLook, clientById, h, hereId, ic, isPhone, people, peopleIn, render, selfId, spacerText, tile } from "./core.js";
import { ask, attempt, card, fail, group, hint, line, onHold, openDialog, openMenu, openRowMenu, segmented, slider, toast, toggle } from "./overlay.js";
import { memberMenu, see } from "./people.js";
import { openFiles } from "./files.js";
import { openPermissions } from "./perms.js";
import { showChat } from "./shell.js";
import { streamOf } from "./share.js";
import { songOf, songsKey } from "./songs.js";
import { bandwidth, codecName, codecText } from "./codec.js";

const $ = (id) => document.getElementById(id);

/* ---------------- the tree ---------------- */

/** Parent id -> children. TeamSpeak's `order` names the sibling a channel comes after. */
export function childrenIndex(channels = S.state.channels) {
  const index = new Map();
  for (const ch of channels) {
    if (!index.has(ch.parentID)) index.set(ch.parentID, []);
    index.get(ch.parentID).push(ch);
  }
  for (const [parent, list] of index) {
    const after = new Map(list.map((ch) => [ch.order, ch]));
    const sorted = [];
    for (let ch = after.get(0); ch && !sorted.includes(ch); ch = after.get(ch.id)) sorted.push(ch);
    // Channels we cannot see leave gaps in the chain: keep the server's list order for the rest.
    index.set(parent, [...sorted, ...list.filter((ch) => !sorted.includes(ch))]);
  }
  return index;
}

function statusIcons(c) {
  const out = [];
  const mine = c.id === selfId();
  const v = S.state.voice;
  if (c.isRequestingTalk) out.push(["hand-palm:fill", "申请发言", "ice"]);
  if (c.isRecording) out.push(["record:fill", "正在录音", "bad"]);
  if (mine && S.state.streams.mine) out.push(["monitor:fill", "在共享屏幕", "ice"]);
  if (S.state.contacts[c.uid]?.friend) out.push(["star:fill", "好友", "gold"]);
  if (c.isMuted) out.push(["speaker-slash:fill", "你把他静音了", "warn"]);
  if (c.isAway) out.push(["moon:fill", c.awayMessage || "离开", "gold"]);
  if (mine ? v.outputMuted : c.isOutputMuted) out.push(["speaker-slash:fill", "没在听", "bad"]);
  else if (mine ? v.inputMuted || !v.active : c.isInputMuted) out.push(["microphone-slash:fill", mine && !v.active ? "语音没开" : "闭麦", "bad"]);
  else out.push(["microphone:fill", "麦克风开着", ""]);
  return out.map(([name, title, tone]) => { const i = ic(name, 18); return h("span", { class: `state ${tone}`, title }, i); });
}

const level = () => h("span", { class: "lvl", "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i"), h("i"));

/** The row is a button itself, and a button cannot hold another one. */
function watchChip(c) {
  const go = (e) => { e.stopPropagation(); e.preventDefault(); see(c); };
  return h("span", { class: "watch-chip", role: "button", tabindex: "0", "aria-label": `看 ${c.nickname} 的屏幕`, onclick: go, onkeydown: (e) => { if (["Enter", " "].includes(e.key)) go(e); } }, ic("monitor-play:fill", 16), "观看");
}

export function memberRow(c, size = 34) {
  const mine = c.id === selfId();
  const row = h("button", { class: "member", dataset: { member: c.id }, onclick: (e) => (mine ? null : memberMenu(c, e.currentTarget, e)) },
    avatar(c, size), h("span", { class: "member-name" }, h("b", {}, c.nickname), mine ? h("small", {}, "我") : songOf(c.id) ? h("small", { class: "song-small" }, ic("music-note:fill", 13), songOf(c.id)) : c.isAway && c.awayMessage ? h("small", {}, c.awayMessage) : null),
    h("span", { class: "member-state" }, streamOf(c.id) ? watchChip(c) : null, level(), statusIcons(c)));
  if (!mine) onHold(row, (e) => memberMenu(c, row, e));
  if (can("i_client_move_power") || mine) {
    row.draggable = !isPhone();
    row.addEventListener("dragstart", (e) => { e.dataTransfer.setData("application/x-ts-client", String(c.id)); e.dataTransfer.effectAllowed = "move"; });
  }
  return row;
}

function subtitle(ch, members) {
  if (ch.maxClients >= 0 && members.length && members.length < ch.maxClients) return `还差 ${ch.maxClients - members.length} 人`;
  const away = members.find((m) => m.isAway && m.awayMessage);
  if (away) return `${away.nickname}：${away.awayMessage}`;
  if (ch.topic) return ch.topic;
  if (ch.hasPassword) return "需要密码";
  return members.length ? `${members.length} 人` : "空着";
}

function channelRow(ch, depth, members) {
  const open = S.local.expanded.has(ch.id) || Boolean(S.local.search.trim());
  const here = ch.id === hereId();
  const row = h("div", { class: "chan", dataset: { channel: ch.id }, vars: { "--depth": Math.min(depth, 4) } },
    h("button", { class: "chan-main", onclick: () => enter(ch) },
      tile(channelLook(ch), depth ? 36 : 46),
      h("span", { class: "line-text" }, h("b", {}, ch.name), h("small", {}, here ? "你在这里" : subtitle(ch, members)))),
    members.length ? h("button", { class: "chan-people", "aria-expanded": String(open), "aria-label": `${ch.name}里的 ${members.length} 个人`, onclick: () => {
      if (S.local.expanded.has(ch.id)) S.local.expanded.delete(ch.id); else S.local.expanded.add(ch.id);
      render();
    } }, open ? null : h("span", { class: "stack" }, members.slice(0, 4).map((m) => avatar(m, 26))),
    h("span", { class: "count" }, ch.maxClients >= 0 ? `${members.length}/${ch.maxClients}` : String(members.length)), ic(open ? "caret-down" : "caret-right", 14)) : ch.maxClients >= 0 ? h("span", { class: "count" }, `0/${ch.maxClients}`) : null);
  onHold(row, (e, touch) => channelMenu(ch, row, e, touch));
  acceptDrop(row, ch);
  const parts = [row];
  if (open && members.length) parts.push(h("div", { class: "chan-members", vars: { "--depth": Math.min(depth, 4) } }, members.map((m) => memberRow(m, 30))));
  return parts;
}

/** The channel we are in, on top, with everybody in it. */
function hereCard(ch, members) {
  const box = h("section", { class: "here", dataset: { channel: ch.id } },
    h("header", {},
      h("button", { class: "chan-main", onclick: () => showChat(true) }, tile(channelLook(ch), 46),
        h("span", { class: "line-text" }, h("b", {}, ch.name), h("small", {}, ch.topic || `${members.length} 人在这里`))),
      h("button", { class: "here-chat glass", "aria-label": S.local.unread ? `打开频道聊天，${S.local.unread} 条未读` : "打开频道聊天", onclick: () => showChat(true) },
        ic("chat-teardrop-text", 20), S.local.called ? h("b", { class: "badge", title: "有人叫你" }, "@") : null, S.local.unread ? h("b", { class: "badge" }, String(S.local.unread)) : null)),
    h("div", { class: "here-people" }, members.map((m) => memberRow(m))));
  onHold(box.querySelector("header"), (e, touch) => channelMenu(ch, box.querySelector("header"), e, touch));
  acceptDrop(box, ch);
  return box;
}

function acceptDrop(node, ch) {
  const has = (e) => e.dataTransfer?.types.includes("application/x-ts-client");
  node.addEventListener("dragover", (e) => { if (has(e)) { e.preventDefault(); node.classList.add("drop"); } });
  node.addEventListener("dragleave", (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove("drop"); });
  node.addEventListener("drop", (e) => {
    node.classList.remove("drop");
    if (!has(e)) return;
    e.preventDefault();
    const id = Number(e.dataTransfer.getData("application/x-ts-client"));
    if (id === selfId()) enter(ch);
    else if (clientById(id)?.channelID !== ch.id) attempt(() => act("move-client", { clientID: id, channelID: ch.id }))();
  });
}

export function renderChannels() {
  const query = S.local.search.trim().toLowerCase();
  const input = [S.state.streams.list, Boolean(S.state.streams.mine), S.state.channels, S.state.clients, S.state.channelIcons, S.state.contacts, hereId(), selfId(), query, S.local.unread, [...S.local.expanded], S.state.limitations, S.state.voice.inputMuted, S.state.voice.outputMuted, S.state.voice.active, isPhone(), songsKey()];
  if (!changed("channels", input)) return;
  const index = childrenIndex();
  const here = channelById(hereId());
  const cards = [];
  let current = null;
  const put = (nodes) => {
    if (!current) { current = h("section", { class: "card chans" }); cards.push(current); }
    current.append(...nodes);
  };
  const seen = new Set();
  const fits = (ch, members) => !query || ch.name.toLowerCase().includes(query) || members.some((m) => m.nickname.toLowerCase().includes(query));
  const walk = (ch, depth) => {
    if (seen.has(ch.id)) return;
    seen.add(ch.id);
    const children = index.get(ch.id) ?? [];
    const spacer = spacerText(ch);
    if (spacer !== null) {
      if (!query) { current = null; if (spacer) cards.push(h("h3", { class: "label" }, spacer)); }
    } else {
      const members = peopleIn(ch.id);
      // The current channel is the card on top; here it only stays as the parent of others.
      const twice = ch.id === hereId() && !query && !children.length;
      if (fits(ch, members) && !twice) put(channelRow(ch, query ? 0 : depth, ch.id === hereId() && !query ? [] : members));
    }
    for (const child of children) walk(child, depth + 1);
  };
  for (const ch of index.get(0) ?? []) walk(ch, 0);
  for (const ch of S.state.channels) walk(ch, 0); // parents we cannot see
  const pane = $("channelTree");
  const top = pane.scrollTop;
  const notes = S.state.limitations.length ? h("p", { class: "empty small" }, "你的权限只能看到一部分频道和人") : "";
  pane.replaceChildren(here && !query ? hereCard(here, peopleIn(here.id)) : "", ...cards,
    cards.some((c) => c.classList.contains("card")) || !query ? "" : h("p", { class: "empty" }, "没有找到频道或人"), notes);
  pane.scrollTop = top;
}

/* ---------------- entering ---------------- */

let entering = false;

export async function enter(ch) {
  if (ch.id === hereId()) return showChat(true);
  if (entering) return undefined; // a double click is one request
  entering = true;
  try { await join(ch); } finally { entering = false; }
  return undefined;
}

async function join(ch) {
  let password = "";
  if (ch.hasPassword) {
    password = S.local.passwords.get(ch.id) ?? await ask({ title: ch.name, text: "这个频道要密码", ok: "进入", input: { type: "password", placeholder: "频道密码" } });
    if (password === false) return;
  }
  try {
    await api("/api/join", { channelID: ch.id, password });
    if (password) S.local.passwords.set(ch.id, password);
    if (isPhone()) showChat(true);
  } catch (error) {
    S.local.passwords.delete(ch.id);
    fail(error);
  }
}

/* ---------------- menu ---------------- */

const deletePermission = (ch) => (ch.isPermanent ? "b_channel_delete_permanent" : ch.isSemiPermanent ? "b_channel_delete_semi_permanent" : "b_channel_delete_temporary");

export function channelMenu(ch, row, event, touch = false) {
  const here = ch.id === hereId();
  const inMine = people().filter((c) => c.channelID === hereId() && c.id !== selfId()).length;
  const items = [
    here ? null : { icon: "sign-in", text: "进入频道", run: () => enter(ch) },
    here ? { icon: "chat-teardrop-text", text: "打开聊天", run: () => showChat(true) } : null,
    !here && inMine && can("i_client_move_power") ? { icon: "users-three", text: "把这边的人都带过去", run: () => moveEveryone(ch) } : null,
    { icon: "folder-open", text: "频道文件", run: () => openFiles(ch.id) },
    { icon: "info", text: "频道介绍", run: () => channelInfo(ch) },
    "-",
    can("b_channel_modify_name") ? { icon: "pencil-simple", text: "编辑频道", run: () => openChannelEditor(ch.id) } : null,
    can("b_channel_create_child") ? { icon: "folder-simple-plus", text: "新建子频道", run: () => openChannelEditor(0, ch.id) } : null,
    { icon: "shield-check", text: "频道权限", run: () => openPermissions({ target: "channel", id: ch.id, name: ch.name }) },
    can("b_channel_modify_name") ? { icon: "arrows-down-up", text: "调整位置", run: () => openMove(ch) } : null,
    can(deletePermission(ch)) ? "-" : null,
    can(deletePermission(ch)) ? { icon: "trash", text: "删除频道", danger: true, run: () => removeChannel(ch) } : null,
  ];
  if (touch || isPhone()) openRowMenu(row, items);
  else openMenu(items, { x: event.clientX, y: event.clientY });
}

async function moveEveryone(ch) {
  const from = channelById(hereId());
  const all = people().filter((c) => c.channelID === hereId()).length;
  if (!await ask({ title: `带大家去 ${ch.name}？`, text: `${from.name} 里的 ${all} 个人都会过去，包括你。`, ok: "都过去" })) return;
  await attempt(() => act("move-everyone", { channelID: ch.id, password: S.local.passwords.get(ch.id) }))();
}

async function removeChannel(ch) {
  const members = peopleIn(ch.id).length;
  const text = members ? `里面还有 ${members} 个人，会被移出去。子频道和频道文件也会一起删掉，不能恢复。` : "子频道和频道文件也会一起删掉，不能恢复。";
  if (!await ask({ title: `删除 ${ch.name}？`, text, ok: "删除", danger: true })) return;
  await attempt(() => act("channel-delete", { channelID: ch.id, force: members > 0 }))();
}

async function channelInfo(ch) {
  const body = h("div", { class: "stack-gap" }, hint("正在读取…"));
  const dialog = openDialog({ title: ch.name, sub: ch.topic, body, width: 460, sheet: true });
  try {
    const { channel } = await act("channel-info", { channelID: ch.id });
    const kinds = { default: "默认频道，新来的人先到这里", permanent: "永久", semi: "半永久，服务器重启后消失", temporary: "临时，人走光就删掉" };
    body.replaceChildren(
      channel.description ? card(h("p", { class: "description selectable" }, channel.description)) : hint("没有写介绍"),
      card(line({ text: "留多久", value: kinds[channel.type] }), line({ text: "编解码器", value: codecText(channel.music, channel.quality) }),
        line({ text: "人数", value: channel.maxClients >= 0 ? `最多 ${channel.maxClients}` : "不限" }), channel.talkPower > 0 ? line({ text: "说话", value: "要批准" }) : null));
  } catch (error) {
    body.replaceChildren();
    dialog.setError(error.message);
  }
}

/* ---------------- place in the list ---------------- */

/** Two selects: under which channel, and after which sibling. */
function placeFields(value, exclude = 0) {
  const index = childrenIndex();
  const under = (id) => { const out = new Set([id]); for (const x of out) for (const c of index.get(x) ?? []) out.add(c.id); return out; };
  const banned = exclude ? under(exclude) : new Set();
  const label = (ch) => { const s = spacerText(ch); return s === null ? ch.name : s ? `— ${s} —` : "———"; };
  const options = [];
  const walk = (parent, depth) => { for (const ch of index.get(parent) ?? []) { if (banned.has(ch.id) || spacerText(ch) !== null) continue; options.push([ch.id, `${"　".repeat(depth)}${ch.name}`]); walk(ch.id, depth + 1); } };
  walk(0, 0);
  const parent = h("select", { class: "select", "aria-label": "上级频道" }, h("option", { value: "0" }, "最外层"), options.map(([id, name]) => h("option", { value: String(id) }, name)));
  const after = h("select", { class: "select", "aria-label": "排在谁后面" });
  const fill = (chosen) => {
    const siblings = (index.get(Number(parent.value)) ?? []).filter((c) => c.id !== exclude);
    after.replaceChildren(h("option", { value: "0" }, "排在最前面"), ...siblings.map((c) => h("option", { value: String(c.id) }, `在 ${label(c)} 后面`)));
    after.value = String(chosen ?? siblings.at(-1)?.id ?? 0);
    if (!after.value) after.value = "0";
  };
  parent.value = String(value.parentID ?? 0);
  if (!parent.value) parent.value = "0";
  fill(value.order);
  parent.addEventListener("change", () => fill());
  return { nodes: [line({ text: "上级", right: parent }), line({ text: "位置", right: after })], read: () => ({ parentID: Number(parent.value), order: Number(after.value) }) };
}

function openMove(ch) {
  const place = placeFields({ parentID: ch.parentID, order: ch.order }, ch.id);
  openDialog({ title: "调整位置", sub: ch.name, width: 420, sheet: true, body: card(place.nodes), ok: { text: "移动", run: () => act("channel-edit", { channelID: ch.id, ...place.read() }) } });
}

/* ---------------- create / edit ---------------- */

function pickIcon(current, onPick) {
  let [icon, color] = current;
  const preview = h("div", { class: "icon-preview" });
  const icons = h("div", { class: "icon-grid", role: "radiogroup", "aria-label": "图标" });
  const colors = h("div", { class: "color-row", role: "radiogroup", "aria-label": "颜色" });
  const draw = () => {
    preview.replaceChildren(tile([icon, color], 76));
    icons.replaceChildren(...TILE_ICONS.map((name) => h("button", { role: "radio", "aria-checked": String(name === icon), "aria-label": name, onclick: () => { icon = name; draw(); } }, ic(`${name}:fill`, 24))));
    colors.replaceChildren(...TILE_COLORS.map((name) => h("button", { role: "radio", "aria-checked": String(name === color), "aria-label": name, onclick: () => { color = name; draw(); } }, h("span", { class: "tile", vars: { "--s": "34px" }, dataset: { color: name } }))));
  };
  draw();
  openDialog({ title: "频道图标", width: 440, sheet: true, body: [preview, colors, icons, hint("图标只显示在这台设备上，不会改服务器。")], ok: { text: "用这个", run: () => onPick([icon, color]) } });
}

const CODEC_HINT = {
  voice: "最适合说话",
  music: "最适合放音乐，立体声",
};

const KIND_HINT = {
  temporary: "人走光了，频道就自动删掉",
  semi: "一直留着，服务器重启后消失",
  permanent: "一直留着，重启也在",
};

export async function openChannelEditor(channelID = 0, parentID = 0) {
  const existing = channelID ? channelById(channelID) : null;
  let full = null;
  if (existing) {
    try { full = (await act("channel-info", { channelID })).channel; } catch (error) { return fail(error); }
  }
  const kinds = [["temporary", "临时", "b_channel_create_temporary"], ["semi", "半永久", "b_channel_create_semi_permanent"], ["permanent", "永久", "b_channel_create_permanent"]]
    .map(([value, text, permission]) => ({ value, text, disabled: !existing && !can(permission), title: can(permission) ? "" : "你没有这个权限" }));
  if (!existing && kinds.every((k) => k.disabled)) return void toast("你在这个服务器上没有建频道的权限", { tone: "bad", icon: "warning-circle:fill" });

  const f = full ?? { name: "", topic: "", description: "", hasPassword: false, type: kinds.find((k) => !k.disabled).value, music: false, quality: 7, maxClients: -1, talkPower: 0, parentID, order: undefined };
  let look = existing ? channelLook(existing) : ["chats", "teal"];
  let iconChanged = false;
  let removePassword = false;

  const field = (name, value, props = {}) => h("input", { class: "text-input", name, value, "aria-label": props.placeholder, autocomplete: "off", ...props });
  const name = field("name", f.name, { placeholder: "频道名称", maxLength: 40, class: "text-input big-name" });
  const topic = field("topic", f.topic, { placeholder: "主题，一句话说明", maxLength: 100, class: "text-input big-topic" });
  const password = field("password", "", { type: "password", placeholder: f.hasPassword ? "已经有密码，不改就留空" : "不填就谁都能进", autocomplete: "new-password" });
  const clear = f.hasPassword ? h("button", { class: "text-btn", onclick: () => { removePassword = !removePassword; password.disabled = removePassword; password.value = ""; clear.textContent = removePassword ? "不取消了" : "取消密码"; } }, "取消密码") : null;
  const description = h("textarea", { class: "text-input", rows: 6, value: f.description, placeholder: "写点介绍，进来的人能看到", "aria-label": "介绍", maxLength: 2000 });
  const iconButton = h("button", { class: "icon-edit", "aria-label": "换图标", onclick: () => pickIcon(look, (picked) => { look = picked; iconChanged = true; drawIcon(); }) });
  const drawIcon = () => iconButton.replaceChildren(tile(look, 60), h("i", {}, ic("pencil-simple:fill", 14)));
  drawIcon();

  let type = f.type;
  const kindHint = hint(KIND_HINT[type] ?? "默认频道一直留着");
  const enterSwitch = toggle(true, "建好后进去", null);
  const syncEnter = () => { enterSwitch.disabled = type === "temporary"; if (type === "temporary") enterSwitch.checked = true; };
  const kind = type === "default" ? null : segmented(kinds, type, (v) => { type = v; kindHint.textContent = KIND_HINT[v]; syncEnter(); }, "留多久");
  syncEnter();

  const rate = h("span", { class: "accent" });
  let quality = f.quality;
  let music = f.music;
  const drawRate = () => { rate.textContent = `${quality} 档，${bandwidth(music, quality)} KiB/s`; };
  const codec = segmented([{ value: "voice", text: codecName(false) }, { value: "music", text: codecName(true) }], music ? "music" : "voice", (v) => { music = v === "music"; codecHint.textContent = CODEC_HINT[v]; drawRate(); }, "音频编解码器");
  const codecHint = hint(CODEC_HINT[music ? "music" : "voice"]);
  drawRate();

  const limit = h("input", { type: "number", class: "number", min: 1, max: 999, value: f.maxClients > 0 ? f.maxClients : 6, "aria-label": "最多几人" });
  const limited = toggle(f.maxClients >= 0, "限制人数", (on) => { limit.hidden = !on; });
  limit.hidden = !limited.checked;
  const approve = toggle(f.talkPower > 0, "要批准才能说话", null);
  const place = existing ? null : placeFields({ parentID: f.parentID, order: f.order });

  const read = () => {
    const out = {
      name: name.value, topic: topic.value, description: description.value, music, quality,
      maxClients: limited.checked ? Number(limit.value) : null, talkPower: approve.checked ? Math.max(1, f.talkPower) : 0,
    };
    if (kind) out.type = type;
    if (removePassword) out.password = "";
    else if (password.value) out.password = password.value;
    if (iconChanged || !existing) out.icon = look.join(":");
    return out;
  };

  const dialog = openDialog({
    title: existing ? "编辑频道" : "创建频道", width: 860, cls: "editor",
    body: [
      h("div", { class: "col" },
        h("div", { class: "name-card glass" }, iconButton, h("div", {}, name, topic)),
        card(line({ text: "密码", right: h("span", { class: "grow" }, password, clear) })),
        group("介绍", description)),
      h("div", { class: "col" },
        place ? card(place.nodes) : null,
        kind ? h("div", { class: "group" }, kind, kindHint) : null,
        h("div", { class: "group" }, codec,
          card(h("div", { class: "line tall-line" }, h("div", { class: "spread" }, h("b", {}, "音频质量"), rate), slider({ min: 0, max: 10, value: quality, label: "音频质量", oninput: (v) => { quality = v; drawRate(); } }))), codecHint),
        card(line({ text: "限制人数", right: h("span", { class: "with-number" }, limit, limited) }), line({ text: "进来要批准才能说话", right: approve }), existing ? null : line({ text: "建好后进去", right: enterSwitch }))),
    ],
    ok: {
      text: existing ? "保存" : "创建",
      disabled: () => !name.value.trim(),
      run: async () => {
        const form = read();
        if (!existing) {
          const { channelID: created } = await act("channel-create", { ...form, ...place.read(), enter: enterSwitch.checked });
          if (form.password) S.local.passwords.set(created, form.password);
          toast(`${form.name.trim()} 建好了`, { icon: "check:bold" });
          return;
        }
        const patch = { channelID };
        for (const [key, value] of Object.entries(form)) {
          const old = key === "maxClients" ? (f.maxClients >= 0 ? f.maxClients : null) : f[key];
          if (key === "password" || key === "icon" || value !== old) patch[key] = value;
        }
        await act("channel-edit", patch);
        if (patch.password) S.local.passwords.set(channelID, patch.password);
      },
    },
  });
  name.addEventListener("input", dialog.refreshOk);
  dialog.refreshOk();
  if (!isPhone()) { name.focus(); name.select(); }
  return undefined;
}
