// The channel we are in, as a room: everybody sits around the song that plays,
// on a snow crystal that grows with it. Whoever talks lights up like a lamp.
import { S, avatar, changed, forget, h, ic, nameOf, notesKey, selfId } from "./core.js";
import { fail, onHold } from "./overlay.js";
import { memberMenu, see } from "./people.js";
import { crystal, paintWash } from "./scenery.js";
import { openPanel, setPage } from "./shell.js";
import { streamOf } from "./share.js";
import { openAi } from "./song-ai.js";
import { songHere } from "./songs.js";
import { cover, order } from "./song-rows.js";
import { lineAt } from "./song-time.js";
import { toggleSound } from "./voice.js";

const MAX_SEATS = 12;
/** Where people sit, in degrees, 0 at the right: on the arms of the crystal as long as there are enough. */
const ARMS = { 1: [-90], 2: [-90, 90], 3: [-90, 30, 150], 4: [-150, -30, 30, 150], 5: [-90, -30, 30, 150, 210], 6: [-90, -30, 30, 90, 150, 210] };
export const seatsFor = (n) => ARMS[n] ?? Array.from({ length: n }, (_, i) => -90 + (i * 360) / n);

/** What one should know about somebody at a glance: one sign, the most telling. */
function sign(c) {
  const mine = c.id === selfId();
  const v = S.state.voice;
  if (c.isRequestingTalk) return ["hand-palm:fill", "申请发言", "ice"];
  if (c.isRecording) return ["record:fill", "正在录音", "bad"];
  if (c.isMuted) return ["speaker-slash:fill", "你把他静音了", "warn"];
  if (c.isAway) return ["moon:fill", c.awayMessage || "离开", "gold"];
  if (mine ? v.outputMuted : c.isOutputMuted) return ["speaker-slash:fill", "没在听", "bad"];
  if (mine ? v.inputMuted || !v.active : c.isInputMuted) return ["microphone-slash:fill", mine && !v.active ? "语音没开" : "闭麦", ""];
  return null;
}

function seat(c, angle) {
  const mine = c.id === selfId();
  const mark = sign(c);
  const shares = streamOf(c.id) || (mine && S.state.streams.mine);
  const rad = (angle * Math.PI) / 180;
  const node = h("button", { class: `seat${angle === -90 ? " top" : ""}`, dataset: { client: c.id }, vars: { "--x": Math.cos(rad).toFixed(4), "--y": Math.sin(rad).toFixed(4) },
    "aria-label": `${nameOf(c)}${mark ? `，${mark[1]}` : ""}`, onclick: (e) => (mine ? setPage("me") : memberMenu(c, e.currentTarget, e)) },
    h("span", { class: "seat-face" }, avatar(c, 62, { ring: false }), mark ? h("i", { class: `seat-sign ${mark[2]}`, title: mark[1] }, ic(mark[0], 13)) : null),
    h("span", { class: "seat-name" }, nameOf(c)));
  if (shares && !mine) node.append(h("span", { class: "seat-watch", role: "button", onclick: (e) => { e.stopPropagation(); see(c); } }, ic("monitor-play:fill", 14), "看"));
  if (!mine) onHold(node, (e) => memberMenu(c, node, e));
  return node;
}

let room = null;

function build() {
  const seats = h("div", { class: "seats" });
  const flake = crystal("seat", 0.38);
  const middle = h("button", { class: "room-song", onclick: () => (S.state.settings.musicUrl ? setPage("music") : openPanel(true)) });
  const now = h("p", { class: "room-line", "aria-live": "off" });
  const tools = h("div", { class: "room-tools" });
  const topic = h("p", { class: "room-topic" });
  const node = h("section", { class: "room" }, topic, h("div", { class: "scene" }, flake.node, middle, seats), now, tools);
  return { node, seats, flake, middle, now, tools, topic, timer: 0, line: "" };
}

const small = (icon, label, onclick, cls = "") => h("button", { class: `round ${cls}`, title: label, "aria-label": label, onclick }, ic(icon, 21));

function drawTools(song, player) {
  const v = S.state.voice;
  if (!changed("roomTools", [song?.key, song?.name, player?.playing, player?.connected, v.outputMuted, v.active, S.state.settings.musicUrl, S.state.songs?.phase])) return;
  const busy = (run) => async (e) => { e.stopPropagation(); const b = e.currentTarget; b.disabled = true; try { await run(); } catch (error) { fail(error); } finally { setTimeout(() => { b.disabled = false; }, 700); } };
  const middle = song ? h("div", { class: "room-pill glass" }, h("button", { class: "room-name", onclick: () => setPage("music") }, song.name),
    h("button", { class: "room-key", "aria-label": player.playing ? "暂停，所有人一起停" : "接着放", onclick: busy(() => order("play", !player.playing)) }, ic(player.playing ? "pause:fill" : "play:fill", 20)),
    h("button", { class: "room-key", "aria-label": "下一首", onclick: busy(() => order("next")) }, ic("skip-forward:fill", 20)))
    : player && S.state.songs.phase !== "password" ? h("div", { class: "room-ask" }, h("button", { class: "pill primary", onclick: () => setPage("music") }, ic("music-notes:fill", 18), "点一首"), h("button", { class: "pill", onclick: () => openAi() }, "让白鼬挑"))
      : h("button", { class: "pill room-voice", onclick: () => openPanel(true) }, "语音设置");
  room.tools.replaceChildren(
    small(v.outputMuted ? "speaker-slash:fill" : "speaker-high:fill", v.outputMuted ? "恢复收听" : "静音扬声器", toggleSound, v.outputMuted ? "off" : ""),
    middle,
    small("sliders-horizontal", "语音设置和音量", () => openPanel(true)));
}

/** The line that is being sung; with the times of the words, how far. */
function sing() {
  clearTimeout(room.timer);
  const { song, player, lines, place } = songHere();
  if (!room.node.isConnected || S.local.page !== "channels") return;
  room.flake.show(song && player.duration ? place / player.duration : 0);
  let done = "";
  let rest = "";
  if (song) {
    const at = lineAt(lines, place);
    const line = lines[at];
    if (line?.words?.length) {
      for (const [from, , text] of line.words) if (from <= place) done += text; else rest += text;
    } else done = line?.text || song.name;
  } else { done = S.state.songs?.player ? "现在很安静" : ""; }
  const key = `${done}|${rest}`;
  if (key !== room.line) {
    const fresh = `${done}${rest}` !== room.line.replace("|", "");
    room.line = key;
    room.now.replaceChildren(done, rest ? h("s", {}, rest) : "");
    if (fresh) room.now.animate([{ opacity: 0, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
  }
  if (song && player.playing && !document.hidden) room.timer = setTimeout(sing, 200);
}

/** The room of this channel. The same node every time, only what changed is drawn anew. */
export function renderRoom(ch, members) {
  room ??= build();
  const { song, player } = songHere();
  const key = [members, S.state.voice.inputMuted, S.state.voice.outputMuted, S.state.voice.active, S.state.streams.list, Boolean(S.state.streams.mine), selfId(), notesKey()];
  if (changed("roomSeats", key)) {
    const mine = members.filter((c) => c.id === selfId());
    const all = [...mine, ...members.filter((c) => c.id !== selfId())];
    const more = all.length > MAX_SEATS ? all.length - (MAX_SEATS - 1) : 0;
    const shown = more ? all.slice(0, MAX_SEATS - 1) : all;
    const angles = seatsFor(shown.length + (more ? 1 : 0));
    const nodes = shown.map((c, i) => seat(c, angles[i]));
    if (more) {
      const rad = (angles.at(-1) * Math.PI) / 180;
      nodes.push(h("button", { class: "seat", vars: { "--x": Math.cos(rad).toFixed(4), "--y": Math.sin(rad).toFixed(4) }, "aria-label": `还有 ${more} 个人`, onclick: () => openPanel(true) },
        h("span", { class: "seat-face more" }, `+${more}`), h("span", { class: "seat-name" }, "都有谁")));
    }
    room.node.dataset.many = shown.length > 8 ? "2" : shown.length > 6 ? "1" : "0";
    room.seats.replaceChildren(...nodes);
  }
  room.topic.textContent = ch.topic ?? "";
  room.topic.hidden = !ch.topic;
  if (changed("roomSong", [song?.key, song?.cover, Boolean(player)])) {
    room.middle.replaceChildren(song ? cover(song, "") : h("img", { class: "room-ermine", src: "media/ermine-listen.webp", alt: "", draggable: "false" }));
    room.middle.setAttribute("aria-label", song ? `正在放 ${song.name}` : "点歌");
  }
  room.node.classList.toggle("paused", Boolean(song) && !player.playing);
  drawTools(song, player);
  sing();
  return room.node;
}

/** Everywhere: the colours of the song behind the page. */
export function renderScenery() {
  const { song, player } = songHere();
  paintWash(song && player.playing && song.cover ? String(song.cover) : "");
}

export function forgetRoom() { for (const key of ["roomSeats", "roomSong", "roomTools"]) forget(key); }
