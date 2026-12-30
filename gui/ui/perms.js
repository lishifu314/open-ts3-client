// Permission editor, privilege keys, bans and complaints.
import { S, act, can, channelById, copyText, dayLabel, clock, duration, h, hereId, ic, iconButton, isPhone, tile } from "./core.js";
import { ask, attempt, card, group, hint, line, openDialog, openMenu, segmented, toast, toggle } from "./overlay.js";
import { NAMES, OTHER, SECTIONS } from "./perm-names.js";
import { channelGroups, groupLook, serverGroups } from "./people.js";

const isFlag = (name) => name.startsWith("b_");
const section = new Map(SECTIONS.flatMap(([title, rows]) => Object.keys(rows).map((name) => [name, title])));

/** `first`: { target: "server-group"|"channel-group"|"client"|"channel", id, name }. */
export function openPermissions(first) {
  const ofGroups = first.target.endsWith("-group");
  let target = first.target;
  let id = first.id ?? (target === "server-group" ? serverGroups() : channelGroups()).at(0)?.id ?? 0;
  let table = []; // every permission: { name, description }
  let saved = new Map(); // name -> { value, negated, skip } on the server
  let draft = new Map(); // name -> the same, or null for "not set"
  let query = "";
  let onlySet = !ofGroups;

  const list = h("div", { class: "perm-list" });
  const side = h("div", { class: "perm-side" });
  const members = h("div", { class: "perm-members" });
  const search = h("label", { class: "search" }, ic("magnifying-glass", 19), h("input", { type: "search", placeholder: "搜权限，中文或代号都行", "aria-label": "搜权限", oninput: (e) => { query = e.target.value.trim().toLowerCase(); draw(); } }));
  const filter = h("button", { class: "pill filter", "aria-pressed": String(onlySet), onclick: () => { onlySet = !onlySet; filter.setAttribute("aria-pressed", String(onlySet)); draw(); } }, ic("funnel", 18), "只看给过的");
  const undo = h("button", { class: "pill", onclick: () => { draft = new Map(); draw(); } }, "撤销");
  const save = h("button", { class: "pill primary", onclick: submit }, "保存");
  const status = h("span", { class: "foot-note" });

  // Which columns the server keeps for this kind of holder.
  const hasSkip = () => target === "server-group" || target === "client";
  const hasNegate = () => target === "server-group";

  const current = (name) => (draft.has(name) ? draft.get(name) : saved.get(name) ?? null);
  const same = (a, b) => (a === null || b === null ? a === b : a.value === b.value && a.negated === b.negated && a.skip === b.skip);
  function edit(name, patch) {
    const next = patch === null ? null : { value: 0, negated: false, skip: false, ...(current(name) ?? {}), ...patch };
    if (same(next, saved.get(name) ?? null)) draft.delete(name); else draft.set(name, next);
    redrawRow(name);
    foot();
  }

  const box = (on, label, run) => h("button", { class: "tick", role: "checkbox", "aria-checked": String(on), "aria-label": label, title: label, onclick: run }, h("i", {}, ic("check:bold", 14)));

  function row(p) {
    const now = current(p.name);
    const title = NAMES.get(p.name) ?? p.description ?? p.name;
    const value = isFlag(p.name)
      ? toggle(Boolean(now?.value), title, (on) => edit(p.name, on ? { value: 1 } : saved.get(p.name) && !saved.get(p.name).value ? { value: 0 } : null))
      : h("input", { class: "number", type: "number", min: -1, value: now?.value ?? "", placeholder: "没给", "aria-label": title, onchange: (e) => edit(p.name, e.target.value === "" ? null : { value: Math.trunc(Number(e.target.value)) || 0 }) });
    return h("div", { class: `perm${draft.has(p.name) ? " dirty" : ""}${now ? " set" : ""}`, dataset: { perm: p.name } },
      h("span", { class: "line-text" }, h("b", {}, title), h("small", { class: "selectable" }, p.name)),
      h("span", { class: "perm-value" }, value),
      hasSkip() ? box(Boolean(now?.skip), "跳过频道里的设置", () => { if (now) edit(p.name, { skip: !now.skip }); }) : null,
      hasNegate() ? box(Boolean(now?.negated), "取反，取最小的数字", () => { if (now) edit(p.name, { negated: !now.negated }); }) : null);
  }
  function redrawRow(name) {
    const old = list.querySelector(`[data-perm="${name}"]`);
    const p = table.find((x) => x.name === name);
    if (old && p) old.replaceWith(row(p));
  }

  function draw() {
    const shown = table.filter((p) => {
      if (onlySet && !current(p.name) && !saved.has(p.name)) return false;
      if (!query) return !/needed_modify_power_/.test(p.name) || saved.has(p.name);
      return p.name.includes(query) || (NAMES.get(p.name) ?? "").includes(query) || (p.description ?? "").toLowerCase().includes(query);
    });
    const bySection = new Map([...SECTIONS.map(([title]) => title), OTHER].map((title) => [title, []]));
    for (const p of shown) bySection.get(section.get(p.name) ?? OTHER).push(p);
    const order = [...NAMES.keys()];
    const nodes = [];
    for (const [title, rows] of bySection) {
      if (!rows.length) continue;
      rows.sort((a, b) => (order.indexOf(a.name) + 1 || 1e4) - (order.indexOf(b.name) + 1 || 1e4));
      nodes.push(h("details", { open: title !== OTHER || Boolean(query) || onlySet }, h("summary", {}, ic("caret-down:bold", 14), title, h("small", {}, String(rows.length))), rows.map(row)));
    }
    const top = list.scrollTop;
    list.replaceChildren(h("div", { class: "perm perm-head", "aria-hidden": "true" }, h("span", {}, "权限"), h("span", {}, "值"), hasSkip() ? h("span", {}, "跳过") : null, hasNegate() ? h("span", {}, "取反") : null),
      ...(nodes.length ? nodes : [h("p", { class: "empty" }, query ? "没有找到这项权限" : table.length ? "还没有单独给过权限" : "正在读取…")]));
    list.scrollTop = top;
    list.dataset.columns = String(2 + hasSkip() + hasNegate());
    foot();
  }

  function foot() {
    status.textContent = draft.size ? `改了 ${draft.size} 处，保存后马上生效` : "";
    save.textContent = isPhone() && draft.size ? `保存 ${draft.size} 处改动` : "保存";
    save.disabled = undo.disabled = draft.size === 0;
    dialog.node.classList.toggle("changed", draft.size > 0);
  }

  async function submit() {
    save.disabled = true;
    const set = [];
    const remove = [];
    for (const [name, now] of draft) if (now) set.push({ name, ...now }); else remove.push(name);
    try {
      await act("permissions-save", { target, id, set, remove });
      toast("权限改好了", { icon: "check:bold" });
      dialog.setError("");
    } catch (error) {
      dialog.setError(error.message);
      foot();
      return;
    }
    load();
  }

  let loading = 0;
  async function load() {
    const mine = ++loading;
    draft = new Map();
    list.classList.add("busy");
    dialog.setTitle(ofGroups ? "权限管理" : target === "channel" ? "频道权限" : "单独给权限");
    try {
      const data = await act("permissions", { target, id });
      if (mine !== loading) return;
      table = data.all;
      saved = new Map(data.set.map((r) => [r.name, { value: r.value, negated: r.negated, skip: r.skip }]));
      for (const name of saved.keys()) if (!table.some((p) => p.name === name)) table.push({ name, description: "" });
      dialog.setError("");
    } catch (error) {
      if (mine !== loading) return;
      saved = new Map();
      dialog.setError(error.message);
    }
    list.classList.remove("busy");
    draw();
    if (ofGroups) drawMembers();
  }

  /** Leaving unsaved changes behind needs a yes. */
  const leave = async () => !draft.size || ask({ title: "改动还没保存", text: "离开就不改了。", ok: "不改了", danger: true });

  /* ---- groups on the left, members on the right ---- */

  const groups = () => (target === "server-group" ? serverGroups() : channelGroups());
  const defaultGroup = () => (target === "server-group" ? S.state.groups.defaultServerGroup : S.state.groups.defaultChannelGroup);

  function drawSide() {
    if (!ofGroups) return;
    const kind = target === "channel-group" ? "channel" : "server";
    side.replaceChildren(
      segmented([{ value: "server-group", text: "服务器组" }, { value: "channel-group", text: "频道组" }], target, async (v) => {
        if (!await leave()) return drawSide();
        target = v; id = groups()[0]?.id ?? 0; drawSide(); return load();
      }, "哪种组"),
      h("div", { class: "group-list" }, groups().map((g) => {
        const item = h("button", { class: "group-item", "aria-current": g.id === id ? "true" : null, onclick: async () => { if (g.id !== id && await leave()) { id = g.id; drawSide(); load(); } } },
          tile(groupLook(g.name, kind === "channel"), 34), h("b", {}, g.name), g.id === defaultGroup() ? h("small", {}, "默认") : null);
        return item;
      }),
      can(kind === "channel" ? "b_virtualserver_channelgroup_create" : "b_virtualserver_servergroup_create") ? h("button", { class: "soft-btn", onclick: () => createGroup(kind) }, ic("plus:bold", 16), "新建组") : null));
    side.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function createGroup(kind) {
    const from = groups().find((g) => g.id === id);
    const name = await ask({ title: "新建组", text: from ? `先照着 ${from.name} 的权限来，建好再改。` : "", ok: "新建", input: { placeholder: "组名", max: 30 } });
    if (!name || !name.trim()) return;
    const made = await attempt(() => act("group-create", { kind, name: name.trim(), copyFrom: from?.id }))();
    if (made) waitForGroups(() => { id = made.groupID; drawSide(); load(); });
  }
  /** The server tells everybody about new groups a moment later. */
  const waitForGroups = (then) => setTimeout(then, 500);

  function groupMenu(e) {
    const g = groups().find((x) => x.id === id);
    if (!g) return;
    const kind = target === "channel-group" ? "channel" : "server";
    const r = e.currentTarget.getBoundingClientRect();
    openMenu([
      { icon: "pencil-simple", text: "改组名", run: async () => {
        const name = await ask({ title: "改组名", ok: "改名", input: { value: g.name, max: 30 } });
        if (name && name.trim() && name.trim() !== g.name && await attempt(() => act("group-rename", { kind, groupID: id, name: name.trim() }))()) waitForGroups(drawSide);
      } },
      can("b_virtualserver_token_add") ? { icon: "key", text: "生成这个组的密钥", run: () => openKeyCreate(kind, id) } : null,
      { icon: "trash", text: "删除这个组", danger: true, run: async () => {
        if (!await ask({ title: `删除 ${g.name}？`, text: "组里的人会失去这个组的权限，不能恢复。", ok: "删除", danger: true })) return;
        if (await attempt(() => act("group-delete", { kind, groupID: id, force: true }))()) waitForGroups(() => { id = groups()[0]?.id ?? 0; drawSide(); load(); });
      } },
    ], { x: r.right - 220, y: r.bottom + 6 });
  }

  async function drawMembers() {
    const mine = loading;
    const g = groups().find((x) => x.id === id);
    if (!g) return void members.replaceChildren();
    const kind = target === "channel-group" ? "channel" : "server";
    let rows = null;
    try { rows = (await act("group-members", { kind, groupID: id })).members; } catch { /* not allowed to see */ }
    if (mine !== loading) return;
    const online = new Map(S.state.clients.map((c) => [c.databaseID, c]));
    const fixed = kind === "channel" || id === defaultGroup();
    const listed = (rows ?? []).filter((m) => m.name || online.has(m.databaseID));
    members.replaceChildren(
      h("button", { class: "label", onclick: () => { if (isPhone()) members.classList.toggle("open"); } }, rows ? `组里 ${rows.length} 人` : "看不到组里有谁", ic("caret-down:bold", 14)),
      h("div", { class: "member-list" }, listed.slice(0, 200).map((m) => {
        const live = online.get(m.databaseID);
        const name = live?.nickname ?? m.name;
        return h("div", { class: "line bare" }, h("span", { class: "line-text" }, h("b", {}, name), h("small", {}, m.channelID ? `在 ${channelById(m.channelID)?.name ?? "某个频道"}` : live ? "在线" : "不在线")),
          fixed ? null : iconButton("x:bold", `把 ${name} 移出去`, async () => {
            if (await attempt(() => act("server-group", { databaseID: m.databaseID, groupID: id, member: false }))()) drawMembers();
          }, { class: "plain", size: 15 }));
      }), fixed ? null : h("button", { class: "soft-btn", onclick: () => addMember(rows ?? []) }, ic("user-plus", 18), "加人")));
  }

  function addMember(rows) {
    const inside = new Set(rows.map((m) => m.databaseID));
    const free = S.state.clients.filter((c) => c.type === 0 && c.databaseID && !inside.has(c.databaseID));
    const picker = openDialog({
      title: "加到组里", sheet: true, width: 400,
      body: free.length ? card(free.map((c) => line({ text: c.nickname, sub: `在 ${channelById(c.channelID)?.name ?? "别的频道"}`, onclick: async () => {
        picker.close();
        if (await attempt(() => act("server-group", { databaseID: c.databaseID, groupID: id, member: true }))()) drawMembers();
      } }))) : hint("在线的人都已经在组里了。不在线的，可以给他生成一个权限密钥。"),
    });
  }

  const closing = { ok: false };
  const dialog = openDialog({
    title: "权限管理", sub: ofGroups ? "" : first.name, width: ofGroups ? 1160 : 720, height: 704, cls: `perms ${ofGroups ? "with-groups" : ""}`,
    action: ofGroups ? iconButton("dots-three-vertical", "这个组", groupMenu) : null,
    body: [ofGroups ? side : null, h("div", { class: "perm-main" }, h("div", { class: "perm-tools" }, search, filter), list), ofGroups ? members : null],
    foot: [status, undo, save],
  });
  // Closing with unsaved changes asks first.
  const close = dialog.close;
  dialog.close = async (done) => {
    if (closing.ok || dialog.closed) return close(done);
    if (!await leave()) return undefined;
    closing.ok = true;
    return close(done);
  };
  drawSide();
  draw();
  load();
}

/* ---------------- privilege keys ---------------- */

export async function openKeyUse() {
  const key = await ask({ title: "使用权限密钥", text: "管理员给你的一串字符。用完就失效，权限马上到账。", ok: "使用", input: { placeholder: "粘贴密钥", max: 200 } });
  if (key && key.trim()) await attempt(() => act("key-use", { key }), "权限到账了")();
}

export function openKeyCreate(kind = "server", groupID = 0) {
  let mode = kind;
  const select = h("select", { class: "select", "aria-label": "给哪个组" });
  const place = h("select", { class: "select", "aria-label": "哪个频道" }, S.state.channels.map((c) => h("option", { value: String(c.id) }, c.name)));
  place.value = String(hereId());
  const placeLine = line({ text: "频道", right: place });
  const fill = () => {
    const list = mode === "channel" ? channelGroups() : serverGroups();
    select.replaceChildren(...list.map((g) => h("option", { value: String(g.id) }, g.name)));
    if (groupID && list.some((g) => g.id === groupID)) select.value = String(groupID);
    placeLine.hidden = mode !== "channel";
  };
  fill();
  const note = h("input", { class: "text-input", placeholder: "给谁的，自己看", maxLength: 60, "aria-label": "备注" });
  openDialog({
    title: "生成权限密钥", width: 440, sheet: true,
    body: [segmented([{ value: "server", text: "服务器组" }, { value: "channel", text: "频道组" }], mode, (v) => { mode = v; fill(); }, "哪种组"),
      card(line({ text: "组", right: select }), placeLine, line({ text: "备注", right: h("span", { class: "grow" }, note) })),
      hint("谁先用这串密钥，谁就进这个组。只能用一次。")],
    ok: { text: "生成", run: async () => {
      const { key } = await act("key-create", { kind: mode, groupID: Number(select.value), channelID: Number(place.value), description: note.value });
      showKey(key);
    } },
  });
}

function showKey(key) {
  openDialog({
    title: "密钥好了", width: 440, sheet: true, body: [card(h("p", { class: "code selectable big" }, key)), hint("发给对方，让他在 我 › 使用权限密钥 里粘贴。")],
    foot: h("button", { class: "pill primary", onclick: async () => toast(await copyText(key) ? "复制好了" : "复制不了，长按选中再复制") }, ic("copy", 20), "复制"),
  });
}

export function openKeyList() {
  const body = h("div", { class: "stack-gap" }, hint("正在读取…"));
  const dialog = openDialog({ title: "没用过的密钥", width: 520, sheet: true, body, foot: can("b_virtualserver_token_add") ? h("button", { class: "pill primary", onclick: () => openKeyCreate() }, ic("plus:bold", 16), "生成密钥") : null });
  const load = async () => {
    try {
      const { keys } = await act("key-list");
      body.replaceChildren(keys.length ? card(keys.map((k) => {
        const g = k.serverGroupID ? serverGroups().find((x) => x.id === k.serverGroupID) : channelGroups().find((x) => x.id === k.channelGroupID);
        return h("div", { class: "line bare" }, h("span", { class: "line-text" }, h("b", {}, `${g?.name ?? "未知组"}${k.channelID ? `，${channelById(k.channelID)?.name ?? "某个频道"}` : ""}`), h("small", {}, [k.description, k.ts ? dayLabel(k.ts) : ""].filter(Boolean).join("，") || k.key)),
          iconButton("copy", "复制密钥", async () => toast(await copyText(k.key) ? "复制好了" : "复制不了"), { class: "plain", size: 20 }),
          iconButton("trash", "删除密钥", async () => { if (await attempt(() => act("key-delete", { key: k.key }))()) load(); }, { class: "plain", size: 20 }));
      })) : hint("没有"));
    } catch (error) { body.replaceChildren(); dialog.setError(error.message); }
  };
  load();
}

/* ---------------- bans and complaints ---------------- */

export function openBans() {
  const bans = h("section", { class: "card" });
  const complaints = h("section", { class: "card" });
  const dialog = openDialog({ title: "封禁和投诉", width: 560, body: [group("封禁", bans), group("投诉", complaints)] });
  const empty = (text) => h("p", { class: "empty" }, text);
  const loadBans = async () => {
    try {
      const rows = (await act("ban-list")).bans;
      bans.replaceChildren(...(rows.length ? rows.map((b) => h("div", { class: "line bare" },
        h("span", { class: "line-text" }, h("b", {}, b.name || "没有名字"), h("small", {}, [b.kind === "ip" ? "按 IP" : "", b.durationMs ? `${duration(b.durationMs)}，到 ${dayLabel(b.ts + b.durationMs)} ${clock(b.ts + b.durationMs)}` : "永久", b.reason, b.by ? `${b.by} 封的` : ""].filter(Boolean).join("，"))),
        h("button", { class: "text-btn", onclick: async () => { if (await attempt(() => act("ban-delete", { id: b.id }))()) loadBans(); } }, "解除"))) : [empty("没有人被封禁")]));
    } catch (error) { bans.replaceChildren(empty(error.message)); }
  };
  const loadComplaints = async () => {
    try {
      const rows = (await act("complaint-list")).complaints;
      complaints.replaceChildren(...(rows.length ? rows.map((c) => h("div", { class: "line bare" },
        h("span", { class: "line-text wrap" }, h("b", {}, c.target), h("small", {}, `${c.text}（${c.from}${c.ts ? `，${dayLabel(c.ts)}` : ""}）`)),
        h("button", { class: "text-btn", onclick: async () => { if (await attempt(() => act("complaint-delete", c))()) loadComplaints(); } }, "处理完了"))) : [empty("没有投诉")]));
    } catch (error) { complaints.replaceChildren(empty(error.message)); }
  };
  loadBans();
  loadComplaints();
  return dialog;
}
