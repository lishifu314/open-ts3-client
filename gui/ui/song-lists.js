// The lists of the song site, which everybody shares: looking into them, putting
// them into the queue, changing them, and bringing one over from another program.
import { S, act, h, ic, iconButton } from "./core.js";
import { ask, card, closeAll, fail, hint, line, openDialog, openMenu, toast } from "./overlay.js";
import { addButton, at, cover, row, takeItems } from "./song-rows.js";

const PLACES = "网易云、QQ 音乐、酷狗、YouTube、Spotify";
const MANY = 200; // songs in one list of the site
const below = (e, wide = 190) => { const r = e.currentTarget.getBoundingClientRect(); return { x: r.right - wide, y: r.bottom + 8 }; };
const wait = (text) => h("p", { class: "empty" }, text);

/** Four covers as one, or one. */
function covers(keys, cls = "") {
  if (keys.length < 4) return cover({ cover: keys[0] }, cls);
  return h("span", { class: `cover four ${cls}` }, keys.slice(0, 4).map((key) => h("img", { src: `/api/song-cover?key=${key}`, alt: "", loading: "lazy", draggable: "false" })));
}

/* ---------------- all of them ---------------- */

export function openLists() {
  const body = h("div", { class: "song-lists" }, wait("正在读歌单…"));
  const load = async () => {
    try {
      const { lists } = await act("song-lists");
      body.replaceChildren(lists.length ? h("div", { class: "card songs" }, lists.map((list) => h("button", { class: "song-open list-open", onclick: () => openList(list, load) },
        covers(list.covers), h("span", { class: "line-text" }, h("b", {}, list.name), h("small", {}, `${list.count} 首`)), ic("caret-right:bold", 16)))) : wait("还没有歌单，从上面导入一张，或者把队列存下来"));
    } catch (error) { body.replaceChildren(wait(error.message), h("button", { class: "pill", onclick: load }, "再读一次")); }
  };
  const songs = S.state.songs.player?.queue ?? [];
  openDialog({ title: "歌单", sub: "点歌站上大家共用的", width: 560, height: 720, cls: "tall", body: [
    card(line({ left: ic("download-simple", 24), text: "导入歌单", sub: `粘贴${PLACES} 的链接`, more: true, onclick: () => openImport({ done: load }) }),
      songs.length ? line({ left: ic("floppy-disk", 24), text: "把队列存成歌单", sub: `现在排着的 ${songs.length} 首`, more: true, onclick: () => saveAs({ songs, name: "", done: load }) }) : null),
    body] });
  load();
}

/** Asks for a name, and what to do when there is one already. */
async function saveAs({ songs, name, title = "存成歌单", done = null }) {
  const wanted = await ask({ title, ok: "存下来", input: { value: name, placeholder: "歌单名字", max: 34 } });
  if (!wanted?.trim()) return false;
  try { return await save({ songs, name: wanted.trim(), done }); } catch (error) { fail(error); return false; }
}
async function save({ songs, name, done = null }) {
  const keys = songs.map((song) => song.key);
  const { exists } = await act("songs-save-all", { keys, name });
  if (exists) {
    if (!await ask({ title: `换掉“${name}”？`, text: "已经有一张叫这个名字。换掉以后，原来里面的歌就没有了，大家都一样。", ok: "换掉", danger: true })) return false;
    await act("songs-save-all", { keys, name, replace: true });
  }
  if (done) setTimeout(done, 900);
  return true;
}

/* ---------------- one of them ---------------- */

async function addAll(songs, name, instead = false) {
  if (instead && !await ask({ title: "换掉现在的队列？", text: `排着的歌全部去掉，换成“${name}”的 ${songs.length} 首。所有人都一样。`, ok: "换掉", danger: true })) return;
  try { await act("songs-add-all", { keys: songs.map((song) => song.key), name, instead }); closeAll(); } catch (error) { fail(error); }
}
const allButtons = (songs, name) => h("div", { class: "list-buttons" },
  h("button", { class: "pill primary", onclick: () => addAll(songs, name) }, ic("list-plus", 20), "全部加进队列"),
  h("button", { class: "pill", onclick: () => addAll(songs, name, true) }, ic("swap", 20), "换掉队列"));

function openList(list, changed) {
  const body = h("div", { class: "song-lists" }, wait("正在读…"));
  let name = list.name;
  const again = () => { load(); changed(); };
  const load = async () => {
    try {
      const { songs } = await act("song-list", { id: list.id, name });
      const rows = songs.map((song, index) => row(song, { side: addButton(song), run: (e) => openMenu([...takeItems(song), "-",
        { icon: "trash", text: "从歌单里去掉", danger: true, run: () => act("song-list-take", { id: list.id, name, key: song.key, index }).then(again).catch(fail) }], at(e)) }));
      body.replaceChildren(...[
        h("div", { class: "list-head-card" }, covers(songs.map((s) => s.cover).filter(Boolean), "large"), h("div", {}, h("h3", {}, name), h("p", {}, `${songs.length} 首`))),
        songs.length ? allButtons(songs, name) : null,
        songs.length ? h("div", { class: "card songs" }, rows) : wait("里面还没有歌"),
      ].filter(Boolean));
    } catch (error) { body.replaceChildren(wait(error.message)); }
  };
  const rename = async () => {
    const next = await ask({ title: "改名字", ok: "改名", input: { value: name, max: 40 } });
    if (!next?.trim() || next.trim() === name) return;
    try {
      await act("song-list-rename", { id: list.id, name, to: next.trim() });
      name = next.trim();
      dialog.setTitle(name);
      again();
    } catch (error) { fail(error); }
  };
  const remove = async () => {
    if (!await ask({ title: `删掉“${name}”？`, text: "点歌站上就没有这张歌单了，大家都一样，不能恢复。", ok: "删掉", danger: true })) return;
    try { await act("song-list-remove", { id: list.id, name }); dialog.close(); changed(); } catch (error) { fail(error); }
  };
  const dialog = openDialog({ title: name, width: 560, height: 720, cls: "tall", body: [body],
    action: iconButton("dots-three-vertical", "更多", (e) => openMenu([{ icon: "pencil-simple", text: "改名字", run: rename }, { icon: "trash", text: "删掉歌单", danger: true, run: remove }], below(e)), { size: 20 }) });
  load();
}

/** Which list this song goes into. */
export async function putAway(song) {
  const body = h("div", { class: "song-lists" }, wait("正在读歌单…"));
  const dialog = openDialog({ title: "放进歌单", sub: song.name, width: 440, sheet: true, body: [
    card(line({ left: ic("plus:bold", 20), text: "新歌单…", onclick: async () => { if (await saveAs({ songs: [song], name: "", title: "新歌单" })) dialog.close(); } })), body] });
  try {
    const { lists } = await act("song-lists");
    body.replaceChildren(lists.length ? h("div", { class: "card songs" }, lists.map((list) => h("button", { class: "song-open list-open", onclick: async () => {
      try {
        const { name, already } = await act("song-list-add", { id: list.id, name: list.name, key: song.key });
        dialog.close();
        toast(already ? `“${name}”里已经有了` : `放进“${name}”了`, { icon: "playlist:fill" });
      } catch (error) { fail(error); }
    } }, covers(list.covers), h("span", { class: "line-text" }, h("b", {}, list.name), h("small", {}, `${list.count} 首`))))) : "");
  } catch (error) { body.replaceChildren(wait(error.message)); }
}

/* ---------------- from another program ---------------- */

/** `found`: a list that came up when searching. `link`: one that was typed there. */
export function openImport({ link = "", found = null, done = null } = {}) {
  const field = h("textarea", { class: "text-input song-link", rows: 2, placeholder: "把歌单的分享链接粘贴到这里", "aria-label": "歌单的链接", autocomplete: "off" });
  field.value = link;
  const look = h("button", { class: "pill primary wide", type: "button", onclick: () => read() }, "看看里面");
  const result = h("div", { class: "song-lists" });
  const from = h("div", { class: "song-lists" }, field, look, hint(`支持${PLACES} 的歌单，短链接也行。在那边点“分享 → 复制链接”。歌单要公开。`));
  openDialog({ title: found ? found.name : "导入歌单", width: 560, height: 720, cls: "tall", body: [found ? null : from, result].filter(Boolean) });
  if (found || link) read(); else field.focus();

  async function read() {
    const text = field.value.trim();
    if (!found && !text) return void field.focus();
    field.blur();
    look.disabled = true;
    result.replaceChildren(wait("正在读，歌多的话要等一会儿…"));
    try { show(await act("song-peek", found ? { platform: found.platform, id: found.id } : { link: text })); } catch (error) { result.replaceChildren(wait(error.message)); } finally { look.disabled = false; }
  }

  function show({ name, from: place, foreign, songs }) {
    const youtube = songs[0].key.startsWith("youtube:");
    result.replaceChildren(...[
      h("div", { class: "list-head-card" }, covers(songs.map((s) => s.cover).filter(Boolean), "large"), h("div", {}, h("h3", {}, name), h("p", {}, `${songs.length} 首，${place}`))),
      foreign ? hint("机器人放不了 Spotify 的歌，会一首一首在网易云和 QQ 音乐里找同一首，找不到的会告诉你。") : null,
      youtube && songs.length > 20 ? hint("YouTube 一次加太多会被限制，加得会慢一些。") : null,
      songs.length > MANY ? hint(`点歌站一张歌单最多 ${MANY} 首，存的时候会分成 ${Math.ceil(songs.length / MANY)} 张。`) : null,
      h("button", { class: "pill primary wide", onclick: async () => { if (await saveAs({ songs, name, title: "存成点歌站的歌单", done })) closeIfBusy(); } }, ic("floppy-disk", 20), "存成歌单"),
      allButtons(songs, name),
      h("div", { class: "card songs" }, songs.slice(0, 300).map((song) => row(song, foreign ? { run: () => {} } : { side: addButton(song), run: (e) => openMenu(takeItems(song), at(e)) }))),
      songs.length > 300 ? wait(`还有 ${songs.length - 300} 首`) : null,
    ].filter(Boolean));
  }
  /** Long work shows on the page below. */
  function closeIfBusy() { if (foreignWork()) closeAll(); }
  const foreignWork = () => (S.state.songs.job?.total ?? 0) > 1;
}
