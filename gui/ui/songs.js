// What the music bot plays: a bar in the channel, and a view with the cover, the
// lyrics and the list. It comes from the song-request site, see src/gui/song-site.mjs.
import { S, act, changed, h, ic, iconButton, isPhone, setVoice } from "./core.js";
import { attempt, fail, hint, openDialog, segmented, slider } from "./overlay.js";
import { setPage } from "./shell.js";
import { stripHere } from "./strips.js";
import { artistOf, heardBot, lateBy, lineAt, minutes, placeOf, playingHere } from "./song-time.js";

const $ = (id) => document.getElementById(id);
const TICK_MS = 200;
const HANDS_OFF_MS = 4000; // after scrolling by hand the lyrics stay where they are for so long

/** The song that this person, a bot, is playing; "" for everybody else. */
export const songOf = (clientID) => playingHere(S.state).find((x) => x.client.id === clientID && x.bot.playing)?.bot.song.name ?? "";
/** Changes when a row that names a song has to be drawn again. */
export const songsKey = () => playingHere(S.state).map((x) => [x.client.id, x.bot.playing, x.bot.song.name]);

const order = (bot, what, value) => act("song-order", { bot: bot.id, what, value });
const toggle = (bot) => order(bot, "pause", bot.playing);

function cover(song, cls = "") {
  const node = h("span", { class: `cover ${cls}` }, ic("music-notes:fill", 20));
  if (!song.cover) return node;
  const img = h("img", { src: `/api/song-cover?key=${song.cover}`, alt: "", loading: "lazy", draggable: "false" });
  img.addEventListener("error", () => img.remove());
  node.append(img);
  return node;
}

/* ---------------- lyrics ---------------- */

const lyrics = { key: "", lines: [], phase: "" }; // phase: "loading" | "ready" | "failed"

function follow(song) {
  if (lyrics.key === song.key) return;
  Object.assign(lyrics, { key: song.key, lines: [], phase: "loading" });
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
    view?.lyrics();
    tick();
  };
  load(true);
}

const heardAt = (bot) => placeOf(bot) - lateBy(S.state);

/* ---------------- the bar ---------------- */

const bars = new Map(); // element id -> its moving parts

function buildBar(host, bot) {
  const { song } = bot;
  const { can } = S.state.songs;
  const line = h("small", {}, artistOf(song));
  const done = h("i", { class: "song-done", "aria-hidden": "true" });
  host.replaceChildren(
    h("button", { class: "song-open", onclick: openSong, "aria-label": `正在放 ${song.name}，打开歌词` }, cover(song), h("span", { class: "line-text" }, h("b", {}, song.name), line)),
    ...[can.pause ? iconButton(bot.playing ? "pause:fill" : "play:fill", bot.playing ? "暂停，所有人一起停" : "接着放", () => toggle(bot).catch(fail), { class: "flat", size: 20 }) : null,
      can.next ? iconButton("skip-forward:fill", "下一首", (e) => press(e.currentTarget, () => order(bot, "next")), { class: "flat", size: 20 }) : null].filter(Boolean), done);
  bars.set(host.id, { line, done });
}

/** Two taps on "next" would skip two songs for everybody. */
async function press(button, run) {
  button.disabled = true;
  try { await run(); } catch (error) { fail(error); } finally { setTimeout(() => { button.disabled = false; }, 900); }
}

export function renderSongs() {
  const bot = heardBot(S.state);
  if (bot) follow(bot.song);
  for (const [id, here] of [["songBar", S.local.page === "channels"], ["songStrip", stripHere("songStrip")]]) {
    const host = $(id);
    host.hidden = !bot || !here;
    if (host.hidden) { bars.delete(id); host.replaceChildren(); changed(id, ""); continue; }
    if (changed(id, [bot.id, bot.song, bot.playing, S.state.songs.can])) buildBar(host, bot);
  }
  view?.update(bot);
  tick();
}

let timer = null;
/** Moves the line and the words; runs only while something is there to move. */
function tick() {
  clearTimeout(timer);
  const bot = heardBot(S.state);
  if (!bot || (!bars.size && !view)) return;
  const place = placeOf(bot);
  const at = lineAt(lyrics.lines, heardAt(bot));
  for (const { line, done } of bars.values()) {
    done.style.setProperty("--done", bot.duration ? (place / bot.duration).toFixed(4) : 0);
    const text = lyrics.lines[at]?.text || artistOf(bot.song);
    if (line.textContent !== text) line.textContent = text;
    line.classList.toggle("sung", Boolean(lyrics.lines[at]?.text));
  }
  view?.move(bot, place, at);
  if (bot.playing && !document.hidden) timer = setTimeout(tick, TICK_MS);
}

/* ---------------- the view ---------------- */

let view = null;
const MODES = { seq: ["queue", "按顺序"], loop: ["repeat", "列表循环"], random: ["shuffle", "随机"], rloop: ["shuffle", "随机循环"] };
const NEXT_MODE = { seq: "loop", loop: "random", random: "rloop", rloop: "seq" };

export function openSong() {
  if (view) return;
  let bot = heardBot(S.state);
  if (!bot) return;
  let tab = "lyrics";
  let active = -2;
  let touchedAt = 0;
  let dragging = false;

  const picture = h("div", { class: "song-cover" });
  const name = h("h3", {});
  const artist = h("p", {});
  const by = h("p", { class: "song-by" });
  const back = h("div", { class: "song-back", "aria-hidden": "true" });
  const now = h("span", {});
  const all = h("span", {});
  const seek = slider({ min: 0, max: 1000, value: 0, label: "播放进度，所有人一起跳", oninput: (v) => { dragging = true; now.textContent = minutes((v / 1000) * bot.duration); }, onchange: (v) => { dragging = false; order(bot, "seek", (v / 1000) * bot.duration).catch(fail); seek.input.blur(); } });
  const buttons = h("div", { class: "song-buttons" });
  const volume = slider({ value: bot.volume, label: "机器人的音量，对所有人", onchange: (v) => { order(bot, "volume", v).catch(fail); volume.input.blur(); } });
  const loud = h("div", { class: "song-volume", title: "机器人的音量，对所有人" }, ic("speaker-high", 18), volume);
  const pane = h("div", { class: "song-pane" });
  const tabs = segmented([{ value: "lyrics", text: "歌词" }, { value: "queue", text: "排队" }], tab, (next) => { tab = next; draw(); }, "看什么");
  for (const type of ["wheel", "touchmove", "pointerdown"]) pane.addEventListener(type, () => { touchedAt = Date.now(); }, { passive: true });

  const dialog = openDialog({
    title: "正在放", width: 940, height: 640, cls: "song-view tall",
    action: h("button", { class: "round", "aria-label": "去点歌", title: "去点歌", onclick: () => { dialog.close(); setPage("music"); } }, ic("plus:bold", 20)),
    body: [h("div", { class: "song-side" }, picture, h("div", { class: "song-names" }, name, artist, by), h("div", { class: "song-control" }, h("div", { class: "song-time" }, now, seek, all), buttons, loud)), h("div", { class: "song-main" }, tabs, pane)],
    onClose: () => { view = null; tick(); },
  });
  dialog.node.querySelector(".dlg-box").prepend(back); // behind the head as well

  function drawLyrics() {
    active = -2;
    pane.className = "song-pane words";
    if (!lyrics.lines.length) return void pane.replaceChildren(h("p", { class: "song-none" }, { loading: "正在找歌词…", failed: "歌词没取到，换一首或者过会儿再看" }[lyrics.phase] ?? "这首没有歌词"));
    const can = S.state.songs.can.seek;
    pane.replaceChildren(...lyrics.lines.map((line) => {
      const node = h("div", { class: "word" }, h("span", {}, line.text || "…"), line.translation ? h("small", {}, line.translation) : null);
      if (!can) return node;
      // Everybody jumps along: so not by a stray touch, but by a button that comes with it.
      node.addEventListener("click", () => {
        const had = node.querySelector(".word-go");
        for (const old of pane.querySelectorAll(".word-go")) old.remove();
        if (!had) node.append(h("button", { class: "pill word-go", onclick: (e) => { e.stopPropagation(); e.currentTarget.remove(); touchedAt = 0; order(bot, "seek", line.time).catch(fail); } }, ic("play:fill", 14), `从 ${minutes(line.time)} 放`));
      });
      return node;
    }));
  }

  function drawQueue() {
    pane.className = "song-pane queue";
    const rows = bot.queue.length ? bot.queue : [bot.song];
    let marked = false;
    pane.replaceChildren(...rows.map((song) => {
      const here = !marked && song.key === bot.song.key;
      marked ||= here;
      return h("div", { class: `song-row${here ? " on-air" : ""}` }, cover(song), h("span", { class: "line-text" }, h("b", {}, song.name), h("small", {}, [artistOf(song), song.by && `${song.by} 点的`].filter(Boolean).join(" · "))), here ? ic("music-notes:fill", 18) : h("small", {}, song.duration ? minutes(song.duration) : ""));
    }), hint("点歌、插队、删歌在“点歌”页里。", "center"));
    pane.querySelector(".on-air")?.scrollIntoView({ block: "center" });
  }

  const draw = () => { if (tab === "lyrics") drawLyrics(); else drawQueue(); tick(); };

  view = {
    lyrics: () => { if (tab === "lyrics") drawLyrics(); },
    update(next) {
      if (!next) { dialog.close(); return; } // it stopped, or we went elsewhere
      const old = bot;
      bot = next;
      const { can } = S.state.songs;
      if (changed("songView", [bot.id, bot.song, can, isPhone()]) || old.id !== bot.id) {
        picture.replaceChildren(cover(bot.song, "big"));
        back.style.backgroundImage = bot.song.cover ? `url("/api/song-cover?key=${bot.song.cover}")` : "";
        name.textContent = bot.song.name;
        artist.textContent = [artistOf(bot.song), bot.song.album].filter(Boolean).join(" · ");
        by.textContent = bot.song.by ? `${bot.song.by} 点的` : "";
        seek.input.disabled = !can.seek || !bot.duration;
        loud.hidden = !can.volume;
        if (tab === "lyrics") drawLyrics();
      }
      if (changed("songButtons", [bot.id, bot.playing, bot.mode, can])) {
        const [icon, text] = MODES[bot.mode];
        buttons.replaceChildren(...[
          can.mode ? iconButton(icon, `${text}，点一下换`, () => order(bot, "mode", NEXT_MODE[bot.mode]).catch(fail), { class: "flat", size: 22 }) : null,
          can.prev ? iconButton("skip-back:fill", "上一首", (e) => press(e.currentTarget, () => order(bot, "prev")), { class: "flat", size: 24 }) : null,
          can.pause ? h("button", { class: "round primary song-play", "aria-label": bot.playing ? "暂停" : "接着放", title: bot.playing ? "暂停，所有人一起停" : "接着放", onclick: () => toggle(bot).catch(fail) }, ic(bot.playing ? "pause:fill" : "play:fill", 28)) : null,
          can.next ? iconButton("skip-forward:fill", "下一首", (e) => press(e.currentTarget, () => order(bot, "next")), { class: "flat", size: 24 }) : null,
          window.desktop?.setLook ? floating() : null,
        ].filter(Boolean));
      }
      volume.set(bot.volume);
      if (changed("songQueue", [bot.queue.map((s) => s.key), bot.song.key])) {
        tabs.children[1].textContent = bot.queue.length > 1 ? `排队 ${bot.queue.length}` : "排队";
        if (tab === "queue") drawQueue();
      }
    },
    move(playing, place, at) {
      if (!dragging) {
        now.textContent = minutes(place);
        seek.set(playing.duration ? (place / playing.duration) * 1000 : 0);
      }
      all.textContent = playing.duration ? minutes(playing.duration) : "";
      if (tab !== "lyrics" || !lyrics.lines.length || at === active) return;
      const first = active === -2;
      const words = pane.querySelectorAll(".word");
      words[active]?.classList.remove("now");
      words[at]?.classList.add("now");
      active = at;
      if (Date.now() - touchedAt < HANDS_OFF_MS) return;
      const node = words[Math.max(0, at)];
      if (node) pane.scrollTo({ top: node.offsetTop - pane.clientHeight / 2 + node.offsetHeight / 2, behavior: first ? "instant" : "smooth" });
    },
  };
  for (const key of ["songView", "songButtons", "songQueue"]) changed(key, "");
  view.update(bot);
  tick();
}

/** The lyrics over everything, games included. Only the desktop app has it. */
function floating() {
  const on = S.state.settings.lyrics !== "off";
  const button = iconButton("subtitles", on ? "收起桌面歌词" : "桌面歌词，会浮在游戏上面", attempt(async () => {
    await setVoice({ lyrics: S.state.settings.lyrics === "off" ? "bottom" : "off" });
    changed("songButtons", "");
    view?.update(heardBot(S.state));
  }), { class: `flat${on ? " on" : ""}`, size: 22 });
  return button;
}

export function wireSongs() {
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S.state) tick(); });
}
