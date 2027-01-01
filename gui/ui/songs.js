// Our own page for song requests: what plays, the list, searching, lyrics.
// Everything comes through src/gui/song-site.mjs; the site's own page is the
// other choice, see music-host.js.
import { S, act, changed, forget, h, ic, setVoice } from "./core.js";
import { iceButton, littleFlake, playButton } from "./crystals.js";
import { crystal } from "./scenery.js";
import { ask, fail, hint, line, openMenu, slider, toast, toggle } from "./overlay.js";
import { openAi } from "./song-ai.js";
import { openAccount, roleName } from "./song-account.js";
import { openImport, openLists, putAway } from "./song-lists.js";
import { softEdge } from "./song-edge.js";
import { addButton, at, cover, order, row, takeItems, under } from "./song-rows.js";
import { around, lateBy, minutes, placeOf } from "./song-time.js";
import { chooseLyrics, lyricsChoice, lyricsPane } from "./song-words.js";

const $ = (id) => document.getElementById(id);
const TICK_MS = 250;
const WATCH_MS = 15_000; // the other side forgets us after 40 seconds
const TYPING_MS = 650;

export const isOwn = () => Boolean(S.state?.settings.musicUrl) && S.state.settings.musicPage === "own";
/** Two taps on "next" would skip two songs for everybody. */
async function press(button, run) {
  button.disabled = true;
  try { await run(); } catch (error) { fail(error); } finally { setTimeout(() => { button.disabled = false; }, 700); }
}

const local = {
  searching: false, query: "", source: "", // what is typed
  found: { key: "", songs: [], lists: [], more: false, phase: "" }, // "" | "loading" | "more" | "ready" | "failed"
  history: null, words: false, before: false, borrowed: "", finished: null,
};

/* ---------------- looking at it ---------------- */

let watching = false;
let watchTimer = 0;
/** The site is asked only while the song is in sight: here, or in the room of the channel. */
function watch() {
  const on = isOwn() && (S.local.page === "music" || S.local.page === "channels") && !document.hidden;
  if (on === watching) return;
  watching = on;
  clearInterval(watchTimer);
  const say = () => act("songs-watch", { on: watching }).catch(() => {});
  say();
  if (on) watchTimer = setInterval(say, WATCH_MS);
}

/** Who has typed the password on the site's own page need not do it again. */
function borrow() {
  let cookies = "";
  try { cookies = window.OTS3Shell?.musicCookies?.(S.state.settings.musicUrl) ?? ""; } catch { /* an older app */ }
  if (!cookies.includes("site_auth") || cookies === local.borrowed) return;
  local.borrowed = cookies;
  act("songs-borrow", { cookies }).catch(() => {});
}

/* ---------------- lyrics ---------------- */

const lyrics = { key: "", lines: [], phase: "" }; // phase: "loading" | "ready" | "failed"

function follow(song) {
  if (lyrics.key === (song?.key ?? "")) return;
  Object.assign(lyrics, { key: song?.key ?? "", lines: [], phase: song ? "loading" : "" });
  if (!song) return;
  const load = async (again) => {
    try {
      const { lines } = await act("song-lyrics", { key: song.key });
      if (lyrics.key !== song.key) return;
      Object.assign(lyrics, { lines, phase: "ready" });
    } catch {
      if (lyrics.key !== song.key) return;
      if (again) return void setTimeout(() => { if (lyrics.key === song.key) load(false); }, 6000);
      lyrics.phase = "failed";
    }
    now?.words();
    if (lyrics.phase === "ready") byWord(song);
  };
  load(true);
}

/** Then, when somebody has written it down, the time of every word. */
async function byWord(song) {
  const { lines } = await act("song-words", { key: song.key }).catch(() => ({ lines: null }));
  if (!lines || lyrics.key !== song.key) return;
  lyrics.lines = lines;
  now?.words();
}

/** What plays, for whoever else shows it: { song, player, lines, place }. */
export function songHere() {
  const player = (isOwn() && !["password", "bot"].includes(S.state.songs?.phase) && S.state.songs?.player) || null;
  const song = player?.song ?? null;
  if (song) follow(song);
  return { song, player, lines: song && lyrics.key === song.key ? lyrics.lines : [], place: song ? Math.max(0, placeOf(player) - lateBy(S.state)) : 0 };
}

/* ---------------- what plays ---------------- */

const MODES = { seq: ["queue", "按顺序放"], loop: ["repeat", "列表循环"], random: ["shuffle", "随机放"], rloop: ["repeat-once", "随机循环"] };
let now = null; // the moving parts of the player

function buildNow() {
  let player = S.state.songs.player;
  let dragging = false;

  const flake = crystal("fern", 0.38);
  const picture = h("button", { class: "song-cover", "aria-label": "只看歌词", onclick: () => turn(!local.words) });
  const pane = lyricsPane({ now: () => placeOf(player) - lateBy(S.state), open: () => turn(true), jump: (time) => order("seek", time).catch(fail) });
  const name = h("h3");
  const artist = h("p");
  const passed = h("span");
  const all = h("span");
  const seek = slider({ max: 1000, value: 0, label: "放到哪里，所有人一起跳", oninput: (v) => { dragging = true; passed.textContent = minutes((v / 1000) * player.duration); }, onchange: (v) => { dragging = false; seek.input.blur(); order("seek", (v / 1000) * player.duration).catch(fail); } });
  seek.classList.add("ice");
  const mode = iceButton("播放顺序", "loop", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu(Object.entries(MODES).map(([key, [icon, text]]) => ({ icon, text, checked: player.mode === key, run: () => order("mode", key).catch(fail) })), { x: r.left, y: r.top - 210 });
  });
  const play = playButton((e) => press(e.currentTarget, () => order("play", !player.playing)));
  const loud = iceButton("机器人的音量，对所有人", "loud", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const shown = h("output", {}, `${player.volume}`);
    const knob = slider({ value: player.volume, label: "机器人的音量", oninput: (v) => { shown.textContent = v; }, onchange: (v) => order("volume", v).catch(fail) });
    knob.classList.add("ice");
    openMenu([h("div", { class: "song-loud" }, ic("speaker-high", 20), knob, shown)], { x: r.right - 260, y: r.top - 70 });
  });
  const node = h("section", { class: "song-now", "aria-label": "正在放" }, picture, h("div", { class: "song-names" }, name, artist), pane.node,
    h("div", { class: "song-time" }, passed, seek, all),
    h("div", { class: "song-buttons" }, mode, iceButton("上一首", "prev", (e) => press(e.currentTarget, () => order("prev")), 30), play, iceButton("下一首", "next", (e) => press(e.currentTarget, () => order("next")), 30), loud));

  /** The cover makes room for the lyrics, or comes back. */
  function turn(on) {
    if (local.words === on) return;
    const from = picture.getBoundingClientRect();
    local.words = on;
    node.classList.toggle("reading", on);
    picture.setAttribute("aria-label", on ? "看封面" : "只看歌词");
    const to = picture.getBoundingClientRect();
    if (from.width && to.width) picture.animate([{ transformOrigin: "0 0", transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})` }, { transformOrigin: "0 0", transform: "none" }], { duration: 280, easing: "cubic-bezier(.2, .8, .2, 1)" });
    if (from.width !== to.width) pane.node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280 });
    pane.follow();
  }

  node.classList.toggle("reading", local.words);
  return {
    node, turn, pane,
    words() { pane.show(lyrics.lines, lyrics.phase); },
    update() {
      player = S.state.songs.player;
      const { song } = player;
      if (changed("songNow", [song, player.connected])) {
        picture.replaceChildren(flake.node, cover(song, "big"));
        name.textContent = song?.name ?? (player.connected ? "没有在放歌" : "机器人不在线");
        artist.textContent = song ? [under(song), song.by && `${song.by} 点的`, song.from].filter(Boolean).join("，") : player.connected ? "搜一首，加进来就放" : "等它连上服务器";
        if (!song) turn(false);
        node.classList.toggle("silent", !song);
        seek.input.disabled = !player.duration;
        pane.show(lyrics.lines, lyrics.phase);
      }
      if (changed("songButtons", [player.playing, player.mode, player.volume])) {
        play.show(player.playing);
        mode.show(player.mode);
        mode.setAttribute("aria-label", `${MODES[player.mode][1]}，点一下换`);
        loud.show(player.volume === 0 ? "mute" : player.volume < 40 ? "quiet" : "loud");
      }
    },
    move(running) {
      const place = player.song ? placeOf(player) : 0;
      if (!dragging) { passed.textContent = minutes(place); seek.set(player.duration ? (place / player.duration) * 1000 : 0); }
      all.textContent = player.duration ? minutes(player.duration) : "";
      flake.show(player.song && player.duration ? place / player.duration : 0);
      pane.run(running);
    },
  };
}

let timer = 0;
/** Moves the line and the words; runs only while something is there to move. */
function tick() {
  clearTimeout(timer);
  const player = S.state?.songs?.player;
  if (!now || !player || !isOwn()) return;
  const running = player.playing && !document.hidden && S.local.page === "music" && !local.searching;
  now.move(running);
  if (running) timer = setTimeout(tick, TICK_MS);
}

/* ---------------- the list ---------------- */

const queueRow = ([song, index]) => row(song, { run: (e) => openMenu([
  { icon: "play:fill", text: "现在就放这首", run: () => order("at", { index, key: song.key }).catch(fail) },
  { icon: "playlist", text: "放进歌单…", run: () => putAway(song) },
  { icon: "trash", text: "从队列里去掉", danger: true, run: () => order("remove", { index, key: song.key }).catch(fail) },
], at(e)) });

function drawQueue(host) {
  const { player } = S.state.songs;
  const { before, after } = around(player);
  if (!changed("songQueue", [player.queue.map((s) => s.key), player.index, local.before])) return;
  const top = host.scrollTop;
  host.replaceChildren(...[
    before.length ? h("button", { class: "soft-btn song-before", onclick: () => { local.before = !local.before; forget("songQueue"); draw(); } }, ic(local.before ? "caret-up:bold" : "clock-counter-clockwise:fill", 17), local.before ? "收起前面的" : `前面还有 ${before.length} 首`) : null,
    local.before && before.length ? h("div", { class: "card songs gone" }, before.map(queueRow)) : null,
    h("div", { class: "song-label" }, h("h3", { class: "label" }, after.length ? `接下来 ${after.length} 首` : "接下来"), after.length ? h("button", { class: "text-btn", onclick: clear }, "清空") : null),
    after.length ? h("div", { class: "card songs" }, after.map(queueRow)) : h("div", { class: "card song-empty" }, h("img", { class: "ermine", src: "media/ermine-think.webp", alt: "", draggable: "false" }), h("p", {}, "后面没有歌了"), h("button", { class: "pill primary", onclick: () => search(true) }, ic("magnifying-glass", 18), "去点一首"), h("button", { class: "text-btn", onclick: openAi }, "不知道听什么？让 AI 挑")),
  ].filter(Boolean));
  host.scrollTop = top;
}

async function clear() {
  if (await ask({ title: "清空队列？", text: "排着的歌全部去掉，所有人都一样。", ok: "清空", danger: true })) order("clear").catch(fail);
}

/* ---------------- searching ---------------- */

let typing = 0;
let asked = 0;

/** Opens or closes the search. */
function search(on) {
  local.searching = on;
  if (!on) { local.query = ""; clearTimeout(typing); if (page) page.input.value = ""; page?.input.blur(); } else page?.input.focus();
  if (on && !local.history) act("song-history").then(({ songs }) => { local.history = songs; forget("songFound"); draw(); }).catch(() => { local.history = null; });
  draw();
}
/** The back button. */
export function closeSongs() {
  if (S.local.page !== "music" || !isOwn() || !local.searching) return false;
  search(false);
  return true;
}

async function find(more = false) {
  clearTimeout(typing);
  const query = local.query.trim();
  const source = local.source || S.state.songs.source;
  const key = `${source} ${query}`;
  const { found } = local;
  if (!query) { asked += 1; Object.assign(found, { key: "", songs: [], lists: [], more: false, phase: "" }); return void draw(); }
  if (LINK.test(query)) return void draw();
  if (more ? found.phase !== "ready" || !found.more : found.key === key && found.phase !== "failed") return;
  const mine = ++asked;
  if (more) found.phase = "more"; else Object.assign(found, { key, songs: [], lists: [], more: false, phase: "loading" });
  draw();
  try {
    const answer = await act("song-search", { query, source, offset: more ? found.songs.length : 0 });
    if (mine !== asked) return;
    const known = new Set(found.songs.map((s) => s.key));
    const fresh = answer.songs.filter((s) => !known.has(s.key) && known.add(s.key));
    Object.assign(found, { songs: [...found.songs, ...fresh], lists: more ? found.lists : answer.lists ?? [], more: answer.more && fresh.length > 0, phase: "ready" });
  } catch (error) {
    if (mine !== asked) return;
    Object.assign(found, more ? { phase: "ready", more: false } : { phase: "failed", why: error.message });
  }
  draw();
}

const foundRow = (song) => row(song, { side: addButton(song), run: (e) => openMenu([...takeItems(song), { icon: "playlist", text: "放进歌单…", run: () => putAway(song) }], at(e)) });

/** Lists of the place that was searched. */
const foundLists = (lists) => h("div", { class: "found-lists" }, lists.map((list) => h("button", { onclick: () => openImport({ found: list }) }, cover(list, "large"), h("b", {}, list.name), h("small", {}, list.count ? `${list.count} 首` : "歌单"))));
const LINK = /https?:\/\/|^spotify:/i;

function drawFound(host) {
  const { found } = local;
  if (!changed("songFound", [found.key, found.songs.length, found.phase, found.more, Boolean(local.history), local.query.trim() === "", LINK.test(local.query)])) return;
  const blank = !local.query.trim();
  const same = host.dataset.key === found.key && !blank;
  const top = same ? host.scrollTop : 0;
  host.dataset.key = found.key;
  host.replaceChildren(...(LINK.test(local.query) ? [
    h("div", { class: "card song-empty" }, ic("link", 30), h("p", {}, "这是一条链接"), h("button", { class: "pill primary", onclick: () => openImport({ link: local.query }) }, ic("download-simple", 18), "当成歌单导入")),
  ] : blank ? [
    h("button", { class: "soft-btn song-before", onclick: () => openImport() }, ic("download-simple", 17), "用链接导入歌单"),
    h("h3", { class: "label" }, "最近放过"),
    local.history?.length ? h("div", { class: "card songs" }, local.history.map(foundRow)) : h("p", { class: "empty" }, local.history ? "还没放过歌" : "正在看…"),
  ] : [
    found.lists.length ? foundLists(found.lists) : null,
    found.songs.length ? h("div", { class: "card songs" }, found.songs.map(foundRow)) : null,
    found.phase === "loading" ? h("p", { class: "empty" }, "正在搜…") : found.phase === "failed" ? h("p", { class: "empty" }, found.why) : found.phase === "ready" && !found.songs.length ? h("p", { class: "empty" }, "没有搜到，换个来源试试") : null,
    found.phase === "more" || found.more ? h("p", { class: "empty small" }, "再往下还有") : null,
  ]).filter(Boolean));
  host.scrollTop = top;
}

/* ---------------- the page ---------------- */

let page = null;

function build() {
  const input = h("input", { type: "search", placeholder: "搜歌名、歌手", autocomplete: "off", enterkeyhint: "search", "aria-label": "搜歌", onfocus: () => { if (!local.searching) search(true); },
    oninput: (e) => {
      local.query = input.value;
      clearTimeout(typing);
      if (e.isComposing) return;
      // YouTube does not like many questions: there only when it is sent off.
      if (!local.query.trim() || (local.source || S.state.songs.source) !== "youtube") typing = setTimeout(find, local.query.trim() ? TYPING_MS : 0);
      draw();
    },
    onkeydown: (e) => { if (e.key === "Enter" && !e.isComposing) { local.query = input.value; input.blur(); find(); } } });
  input.addEventListener("compositionend", () => input.dispatchEvent(new InputEvent("input")));
  const leave = h("button", { class: "text-btn song-leave", onclick: () => search(false) }, "取消");
  const sources = h("div", { class: "song-sources", role: "radiogroup", "aria-label": "从哪里搜" });
  const job = h("div", { class: "song-job glass", role: "status", hidden: true });
  const list = h("div", { class: "song-list scroll" });
  list.addEventListener("scroll", () => { if (local.searching && list.scrollTop + list.clientHeight > list.scrollHeight - 500) find(true); }, { passive: true });
  const main = h("div", { class: "song-main" }, job, h("div", { class: "song-top" }, h("label", { class: "search" }, ic("magnifying-glass", 19), input), h("button", { class: "ai-open", "aria-label": "AI 点歌", title: "AI 点歌", onclick: openAi }, littleFlake(), "AI"), leave), sources, list);
  const gate = h("div", { class: "song-gate" });
  page = { input, sources, job, list, main, gate };
  $("songPage").append(main, gate);
  softEdge($("songPage"), () => (now ? [...now.node.children] : []));
}

/** Something with many songs: how far it is. And what became of it. */
function drawJob() {
  const { job, finished } = S.state.songs;
  if (changed("songJob", job)) {
    page.job.hidden = !job;
    if (job) page.job.replaceChildren(h("div", { class: "line-text" }, h("b", {}, `${job.what}：${job.name}`), h("small", {}, `${job.done} / ${job.total} 首${job.missed.length ? `，${job.missed.length} 首没找到` : ""}`)), h("button", { class: "text-btn", onclick: () => act("songs-stop").catch(fail) }, "停"), h("i", { vars: { "--n": job.total ? job.done / job.total : 0 } }));
  }
  const at = finished?.at ?? 0;
  if (local.finished !== null && at > local.finished) toast(finished.words, finished.failed ? { icon: "warning-circle:fill" } : { icon: "music-notes:fill" });
  local.finished = at;
}

/** Before it plays: the password, which bot, or what is wrong. */
function drawGate() {
  const { phase, message } = S.state.songs;
  if (!changed("songGate", [phase, message])) return;
  const byLogin = (icon, title, text, field, ok, run) => {
    const go = h("button", { type: "submit", class: "pill primary wide" }, ok);
    const wrong = h("p", { class: "song-wrong", role: "alert" });
    const form = h("form", { class: "card", onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = true;
      wrong.textContent = "";
      try { await run(field.value); field.blur(); } catch (error) { wrong.textContent = error.message; } finally { go.disabled = false; }
    } }, h("span", { class: "login-mark" }, ic(icon, 34)), h("h3", {}, title), hint(text, "center"), field, wrong, go, toSite());
    page.gate.replaceChildren(form);
  };
  if (phase === "password") byLogin("lock-key:fill", "点歌站要口令", "和点歌网站是同一个，填一次就记住。", h("input", { class: "text-input", type: "password", placeholder: "口令", autocomplete: "off", "aria-label": "点歌站的口令" }), "进去", (password) => act("songs-login", { password }));
  else if (phase === "bot") byLogin("music-notes:fill", "哪一个机器人？", "没查出来，填一下机器人的编号，在点歌站的接口清单里。", h("input", { class: "text-input", placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", autocomplete: "off", "aria-label": "机器人的编号" }), "好了", (id) => act("songs-bot", { id }));
  else {
    page.gate.replaceChildren(h("div", { class: "song-wait" }, ic("music-notes", 38), h("p", {}, phase === "error" ? message : "正在连点歌站…"), phase === "error" ? hint("会自动再试。", "center") : null, phase === "error" ? toSite() : null));
  }
}
const toSite = () => h("button", { type: "button", class: "text-btn", onclick: () => choose("site") }, "用网站的页面");
export const choose = (musicPage) => setVoice({ musicPage }).catch(fail);

function draw() {
  if (!page || !S.state) return;
  const { songs } = S.state;
  const inside = Boolean(songs.player) && !["password", "bot"].includes(songs.phase);
  page.main.hidden = !inside;
  page.gate.hidden = inside;
  if (!inside) { if (now) { now.node.remove(); now = null; for (const key of ["songNow", "songButtons", "songQueue", "songFound"]) forget(key); } return void drawGate(); }
  forget("songGate");
  if (!now) { now = buildNow(); $("songPage").prepend(now.node); }
  $("songPage").dataset.searching = String(local.searching);
  $("songPage").dataset.trouble = songs.phase === "error" ? songs.message : "";
  follow(songs.player.song);
  now.update();
  drawJob();
  if (changed("songSources", [songs.sources, local.source || songs.source])) {
    const chosen = local.source || songs.source;
    page.sources.replaceChildren(...songs.sources.map((s) => h("button", { role: "radio", "aria-checked": String(s.id === chosen), onclick: () => { local.source = s.id; draw(); find(); } }, s.name)));
  }
  if (changed("songSide", local.searching)) { forget("songQueue"); forget("songFound"); page.list.scrollTop = 0; }
  if (local.searching) drawFound(page.list); else drawQueue(page.list);
  tick();
}

let ready = false;
/** Called with every change of the state. */
export function renderSongs() {
  const own = isOwn();
  if (!ready) {
    ready = true;
    document.addEventListener("visibilitychange", () => { if (S.state) { watch(); draw(); } });
  }
  $("songPage").hidden = !own;
  $("musicSlot").hidden = own;
  $("songLists").hidden = !own || !S.state.songs.player || ["password", "bot"].includes(S.state.songs.phase);
  if (own && !page) build();
  watch();
  if (own && S.state.songs.phase === "password") borrow();
  if (own) draw(); else { clearTimeout(timer); now?.move(false); }
}

/** How the lyrics are shown: a little earlier or later (0.3 s with each tap, heard at once), and with or without the flake. */
function openLyricsMenu(x, y) {
  const said = (v) => (v ? `已经${v > 0 ? "提前" : "推后"} ${Math.abs(v).toFixed(1)} 秒` : "没有调过");
  const shown = h("output", {}, said(lyricsChoice().shift));
  const back = h("button", { class: "text-btn", onclick: () => set(0) }, "还原");
  const set = (v) => {
    const shift = Math.max(-5, Math.min(5, Math.round(v * 10) / 10));
    chooseLyrics({ shift });
    shown.textContent = said(shift);
    back.hidden = shift === 0;
    now?.pane.step();
  };
  const by = (step, text, sub) => h("button", { class: "soft-btn", onclick: () => set(lyricsChoice().shift + step) }, h("b", {}, text), h("small", {}, sub));
  back.hidden = lyricsChoice().shift === 0;
  openMenu([h("div", { class: "lyrics-menu" }, h("b", {}, "歌词和声音对不上？"),
    h("div", { class: "lyrics-by" }, by(0.3, "字慢了", "点一下，提前"), by(-0.3, "字快了", "点一下，推后")),
    h("div", { class: "spread" }, shown, back), line({ text: "小雪花跟着唱", right: toggle(lyricsChoice().flake, "小雪花跟着唱", (flake) => { chooseLyrics({ flake }); now?.pane.step(); }) }))], { x, y });
}

export { openLists };

/** The button at the right of the head. */
export function openSongMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  const where = { x: r.right - 210, y: r.bottom + 8 };
  if (!isOwn()) return void openMenu([{ icon: "music-notes", text: "换成软件自己的点歌页", run: () => choose("own") }], where);
  const { phase, player, user } = S.state.songs;
  const inside = Boolean(player) && !["password", "off", "bot"].includes(phase);
  openMenu([
    inside && player.song ? { icon: "playlist", text: "把这首放进歌单…", run: () => putAway(player.song) } : null,
    inside ? { icon: "microphone-stage", text: "歌词对不上，调一下", run: () => openLyricsMenu(r.right - 270, r.bottom + 8) } : null,
    inside ? { icon: "user-gear", text: "点歌站账号", hint: roleName(user), run: openAccount } : null,
    { icon: "arrow-clockwise", text: "刷新", run: () => { act("songs-watch", { on: false }).then(() => act("songs-watch", { on: true })).catch(fail); } },
    { icon: "globe", text: "换成网站的页面", run: () => choose("site") },
    inside && player.queue.length ? { icon: "trash", text: "清空队列", danger: true, run: clear } : null,
    ["password", "off"].includes(phase) ? null : { icon: "sign-out", text: "退出点歌站", run: () => act("songs-logout").catch(fail) },
  ].filter(Boolean), where);
}
