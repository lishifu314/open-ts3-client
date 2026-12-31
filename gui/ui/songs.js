// Our own page for song requests: what plays, the list, searching, lyrics.
// Everything comes through src/gui/song-site.mjs; the site's own page is the
// other choice, see music-host.js.
import { S, act, changed, forget, h, ic, iconButton, setVoice } from "./core.js";
import { ask, fail, hint, openMenu, segmented, slider, toast } from "./overlay.js";
import { around, lateBy, lineAt, minutes, placeOf } from "./song-time.js";

const $ = (id) => document.getElementById(id);
const TICK_MS = 250;
const WATCH_MS = 15_000; // the other side forgets us after 40 seconds
const TYPING_MS = 650;
const HANDS_OFF_MS = 4000; // after scrolling by hand the lyrics stay where they are for so long

export const isOwn = () => Boolean(S.state?.settings.musicUrl) && S.state.settings.musicPage === "own";
const order = (what, value) => act("song-order", { what, value });
/** Two taps on "next" would skip two songs for everybody. */
async function press(button, run) {
  button.disabled = true;
  try { await run(); } catch (error) { fail(error); } finally { setTimeout(() => { button.disabled = false; }, 700); }
}

const local = {
  searching: false, query: "", source: "", // what is typed
  found: { key: "", songs: [], more: false, phase: "" }, // "" | "loading" | "more" | "ready" | "failed"
  history: null, added: new Set(), words: false, before: false, borrowed: "",
};

function cover(song, cls = "") {
  const node = h("span", { class: `cover ${cls}` }, ic("music-notes:fill", 20));
  if (!song?.cover) return node;
  const img = h("img", { src: `/api/song-cover?key=${song.cover}`, alt: "", loading: "lazy", draggable: "false" });
  img.addEventListener("error", () => img.remove());
  node.append(img);
  return node;
}
const under = (song) => [song.artist || "未知歌手", song.album].filter(Boolean).join("，");

/* ---------------- looking at it ---------------- */

let watching = false;
let watchTimer = 0;
/** The site is asked only while this page is in sight. */
function watch() {
  const on = isOwn() && S.local.page === "music" && !document.hidden;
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
    tick();
  };
  load(true);
}

/* ---------------- what plays ---------------- */

const MODES = { seq: ["queue", "按顺序放"], loop: ["repeat", "列表循环"], random: ["shuffle", "随机放"], rloop: ["repeat-once", "随机循环"] };
let now = null; // the moving parts of the player

function buildNow() {
  let player = S.state.songs.player;
  let touchedAt = 0;
  let dragging = false;
  let active = -2;

  const glow = h("div", { class: "song-glow", "aria-hidden": "true" });
  const picture = h("button", { class: "song-cover", "aria-label": "看歌词", onclick: () => turn(true) });
  const pane = h("div", { class: "song-words", onclick: (e) => { if (!e.target.closest(".word-go, .word")) turn(false); } });
  for (const type of ["touchmove", "wheel", "pointerdown"]) pane.addEventListener(type, () => { touchedAt = Date.now(); }, { passive: true });
  const name = h("h3");
  const artist = h("p");
  const sung = h("button", { class: "song-sung", "aria-label": "看歌词", onclick: () => turn(!local.words) });
  const passed = h("span");
  const all = h("span");
  const seek = slider({ max: 1000, value: 0, label: "放到哪里，所有人一起跳", oninput: (v) => { dragging = true; passed.textContent = minutes((v / 1000) * player.duration); }, onchange: (v) => { dragging = false; seek.input.blur(); order("seek", (v / 1000) * player.duration).catch(fail); } });
  const mode = h("button", { class: "round flat", onclick: (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu(Object.entries(MODES).map(([key, [icon, text]]) => ({ icon, text, checked: player.mode === key, run: () => order("mode", key).catch(fail) })), { x: r.left, y: r.top - 210 });
  } });
  const play = h("button", { class: "round primary song-play", onclick: (e) => press(e.currentTarget, () => order("play", !player.playing)) });
  const loud = iconButton("speaker-high", "机器人的音量，对所有人", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const shown = h("output", {}, `${player.volume}`);
    const knob = slider({ value: player.volume, label: "机器人的音量", oninput: (v) => { shown.textContent = v; }, onchange: (v) => order("volume", v).catch(fail) });
    openMenu([h("div", { class: "song-loud" }, ic("speaker-high", 20), knob, shown)], { x: r.right - 260, y: r.top - 70 });
  }, { class: "flat", size: 22 });
  const node = h("section", { class: "song-now", "aria-label": "正在放" }, glow, h("div", { class: "song-stage" }, picture, pane, iconButton("x:bold", "看封面", () => turn(false), { class: "flat song-back", size: 16 })), h("div", { class: "song-names" }, name, artist), sung,
    h("div", { class: "song-time" }, passed, seek, all),
    h("div", { class: "song-buttons" }, mode, iconButton("skip-back:fill", "上一首", (e) => press(e.currentTarget, () => order("prev")), { class: "flat", size: 25 }), play,
      iconButton("skip-forward:fill", "下一首", (e) => press(e.currentTarget, () => order("next")), { class: "flat", size: 25 }), loud));

  function turn(on) {
    local.words = on;
    node.classList.toggle("reading", on);
    if (on) { touchedAt = 0; words(); }
    tick();
  }

  function words() {
    active = -2;
    if (!local.words) return;
    if (!lyrics.lines.length) return void pane.replaceChildren(h("p", { class: "song-none" }, { loading: "正在找歌词…", failed: "歌词没取到", "": "" }[lyrics.phase] ?? "这首没有歌词"));
    pane.replaceChildren(...lyrics.lines.map((line) => {
      const word = h("div", { class: "word" }, h("span", {}, line.text || "…"), line.translation ? h("small", {}, line.translation) : null);
      // Everybody jumps along: so not by a stray touch, but by a button that comes with it.
      word.addEventListener("click", () => {
        const had = word.querySelector(".word-go");
        for (const old of pane.querySelectorAll(".word-go")) old.remove();
        if (!had) word.append(h("button", { class: "pill word-go", onclick: (e) => { e.stopPropagation(); e.currentTarget.remove(); touchedAt = 0; order("seek", line.time).catch(fail); } }, ic("play:fill", 14), `从 ${minutes(line.time)} 放`));
      });
      return word;
    }));
  }

  node.classList.toggle("reading", local.words);
  return {
    node, words,
    update() {
      player = S.state.songs.player;
      const { song } = player;
      if (changed("songNow", [song, player.connected])) {
        picture.replaceChildren(cover(song, "big"));
        glow.style.backgroundImage = song?.cover ? `url("/api/song-cover?key=${song.cover}")` : "";
        name.textContent = song?.name ?? (player.connected ? "没有在放歌" : "机器人不在线");
        artist.textContent = song ? [under(song), song.by && `${song.by} 点的`, song.from].filter(Boolean).join("，") : player.connected ? "搜一首，加进来就放" : "等它连上服务器";
        if (!song && local.words) turn(false);
        seek.input.disabled = !player.duration;
        words();
      }
      if (changed("songButtons", [player.playing, player.mode])) {
        play.replaceChildren(ic(player.playing ? "pause:fill" : "play:fill", 29));
        play.setAttribute("aria-label", player.playing ? "暂停，所有人一起停" : "接着放");
        const [icon, text] = MODES[player.mode];
        mode.replaceChildren(ic(icon, 22));
        mode.setAttribute("aria-label", `${text}，点一下换`);
      }
    },
    move() {
      const place = player.song ? placeOf(player) : 0;
      if (!dragging) { passed.textContent = minutes(place); seek.set(player.duration ? (place / player.duration) * 1000 : 0); }
      all.textContent = player.duration ? minutes(player.duration) : "";
      const at = lineAt(lyrics.lines, place - lateBy(S.state));
      const line = lyrics.lines[at]?.text ?? "";
      if (sung.textContent !== line) sung.textContent = line;
      if (!local.words || !lyrics.lines.length || at === active) return;
      const first = active === -2;
      const lines = pane.querySelectorAll(".word");
      lines[active]?.classList.remove("now");
      lines[at]?.classList.add("now");
      active = at;
      if (Date.now() - touchedAt < HANDS_OFF_MS) return;
      const target = lines[Math.max(0, at)];
      if (target) pane.scrollTo({ top: target.offsetTop - pane.clientHeight / 2 + target.offsetHeight / 2, behavior: first ? "instant" : "smooth" });
    },
  };
}

let timer = 0;
/** Moves the line and the words; runs only while something is there to move. */
function tick() {
  clearTimeout(timer);
  const player = S.state?.songs?.player;
  if (!now || !player || !isOwn()) return;
  now.move();
  if (player.playing && !document.hidden && S.local.page === "music") timer = setTimeout(tick, TICK_MS);
}

/* ---------------- the list ---------------- */

function row(song, { side = null, run, cls = "" }) {
  return h("div", { class: `song-row ${cls}` },
    h("button", { class: "song-open", onclick: run }, cover(song), h("span", { class: "line-text" }, h("b", {}, song.name), h("small", {}, [under(song), song.by && `${song.by} 点的`].filter(Boolean).join("，"))), song.duration ? h("time", {}, minutes(song.duration)) : null), side);
}

const at = (e) => { const r = e.currentTarget.getBoundingClientRect(); return { x: Math.min(e.clientX || r.left + 80, innerWidth - 230), y: Math.min((e.clientY || r.bottom) + 6, innerHeight - 190) }; };

const queueRow = ([song, index]) => row(song, { run: (e) => openMenu([
  { icon: "play:fill", text: "现在就放这首", run: () => order("at", { index, key: song.key }).catch(fail) },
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
    after.length ? h("div", { class: "card songs" }, after.map(queueRow)) : h("div", { class: "card song-empty" }, ic("music-notes", 30), h("p", {}, "后面没有歌了"), h("button", { class: "pill primary", onclick: () => search(true) }, ic("magnifying-glass", 18), "去点一首")),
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
  if (!query) { asked += 1; Object.assign(found, { key: "", songs: [], more: false, phase: "" }); return void draw(); }
  if (more ? found.phase !== "ready" || !found.more : found.key === key && found.phase !== "failed") return;
  const mine = ++asked;
  if (more) found.phase = "more"; else Object.assign(found, { key, songs: [], more: false, phase: "loading" });
  draw();
  try {
    const answer = await act("song-search", { query, source, offset: more ? found.songs.length : 0 });
    if (mine !== asked) return;
    const known = new Set(found.songs.map((s) => s.key));
    const fresh = answer.songs.filter((s) => !known.has(s.key) && known.add(s.key));
    Object.assign(found, { songs: [...found.songs, ...fresh], more: answer.more && fresh.length > 0, phase: "ready" });
  } catch (error) {
    if (mine !== asked) return;
    Object.assign(found, more ? { phase: "ready", more: false } : { phase: "failed", why: error.message });
  }
  draw();
}

async function take(song, what, button = null) {
  const words = { add: "加进队列了", after: "排在下一首了", now: "马上放" };
  if (button) button.disabled = true;
  try {
    await order(what, song.key);
    local.added.add(song.key);
    if (button) button.replaceChildren(ic("check:bold", 18)); else toast(`${words[what]}：${song.name}`, { icon: "music-notes:fill" });
  } catch (error) { fail(error); if (button) button.disabled = false; }
}

const foundRow = (song) => row(song, {
  run: (e) => openMenu([
    { icon: "queue", text: "加进队列", run: () => take(song, "add") },
    { icon: "skip-forward:fill", text: "下一首放", run: () => take(song, "after") },
    { icon: "play:fill", text: "马上放", run: () => take(song, "now") },
  ], at(e)),
  side: h("button", { class: "round song-add", "aria-label": `把 ${song.name} 加进队列`, onclick: (e) => take(song, "add", e.currentTarget) }, ic(local.added.has(song.key) ? "check:bold" : "plus:bold", 18)),
});

function drawFound(host) {
  const { found } = local;
  if (!changed("songFound", [found.key, found.songs.length, found.phase, found.more, Boolean(local.history), local.query.trim() === ""])) return;
  const blank = !local.query.trim();
  const same = host.dataset.key === found.key && !blank;
  const top = same ? host.scrollTop : 0;
  host.dataset.key = found.key;
  host.replaceChildren(...(blank ? [
    h("h3", { class: "label" }, "最近放过"),
    local.history?.length ? h("div", { class: "card songs" }, local.history.map(foundRow)) : h("p", { class: "empty" }, local.history ? "还没放过歌" : "正在看…"),
  ] : [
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
  const list = h("div", { class: "song-list scroll" });
  list.addEventListener("scroll", () => { if (local.searching && list.scrollTop + list.clientHeight > list.scrollHeight - 500) find(true); }, { passive: true });
  const main = h("div", { class: "song-main" }, h("div", { class: "song-top" }, h("label", { class: "search" }, ic("magnifying-glass", 19), input), leave), sources, list);
  const gate = h("div", { class: "song-gate" });
  page = { input, sources, list, main, gate };
  $("songPage").append(main, gate);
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
  if (changed("songSources", [songs.sources, local.source || songs.source])) {
    const chosen = local.source || songs.source;
    page.sources.replaceChildren(...songs.sources.map((s) => h("button", { role: "radio", "aria-checked": String(s.id === chosen), onclick: () => { local.source = s.id; draw(); find(); } }, s.name)));
  }
  if (changed("songSide", local.searching)) { forget("songQueue"); forget("songFound"); page.list.scrollTop = 0; }
  if (local.searching) drawFound(page.list); else drawQueue(page.list);
  tick();
}

let kind = null;
/** Called with every change of the state. */
export function renderSongs() {
  const own = isOwn();
  if (!kind) {
    kind = segmented([{ value: "own", text: "原生" }, { value: "site", text: "网站" }], own ? "own" : "site", choose, "用哪一种点歌页面");
    $("musicKind").append(kind);
    document.addEventListener("visibilitychange", () => { if (S.state) { watch(); draw(); } });
  }
  kind.set(own ? "own" : "site");
  $("songPage").hidden = !own;
  $("musicSlot").hidden = own;
  if (own && !page) build();
  watch();
  if (own && S.state.songs.phase === "password") borrow();
  if (own) draw(); else clearTimeout(timer);
}

/** The button at the right of the head. */
export function openSongMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  openMenu([
    { icon: "arrow-clockwise", text: "刷新", run: () => { act("songs-watch", { on: false }).then(() => act("songs-watch", { on: true })).catch(fail); } },
    S.state.songs.player?.queue.length ? { icon: "trash", text: "清空队列", danger: true, run: clear } : null,
    ["password", "off"].includes(S.state.songs.phase) ? null : { icon: "sign-out", text: "退出点歌站", run: () => act("songs-logout").catch(fail) },
  ].filter(Boolean), { x: r.right - 190, y: r.bottom + 8 });
}
