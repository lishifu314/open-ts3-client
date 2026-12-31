// What all lists of songs share: covers, rows, and what a tap on a song offers.
import { act, h, ic } from "./core.js";
import { fail, toast } from "./overlay.js";
import { minutes } from "./song-time.js";

export const order = (what, value) => act("song-order", { what, value });

export function cover(song, cls = "") {
  const node = h("span", { class: `cover ${cls}` }, ic("music-notes:fill", 20));
  if (!song?.cover) return node;
  const img = h("img", { src: `/api/song-cover?key=${song.cover}`, alt: "", loading: "lazy", draggable: "false" });
  img.addEventListener("error", () => img.remove());
  node.append(img);
  return node;
}
export const under = (song) => [song.artist || "未知歌手", song.album].filter(Boolean).join("，");

export function row(song, { side = null, run, cls = "" }) {
  return h("div", { class: `song-row ${cls}` },
    h("button", { class: "song-open", onclick: run }, cover(song), h("span", { class: "line-text" }, h("b", {}, song.name), h("small", {}, [under(song), song.by && `${song.by} 点的`].filter(Boolean).join("，"))), song.duration ? h("time", {}, minutes(song.duration)) : null), side);
}

/** Where a menu opens for a tap on a row. */
export const at = (e) => { const r = e.currentTarget.getBoundingClientRect(); return { x: Math.min(e.clientX || r.left + 80, innerWidth - 230), y: Math.min((e.clientY || r.bottom) + 6, innerHeight - 190) }; };

export const added = new Set();
const WORDS = { add: "加进队列了", after: "排在下一首了", now: "马上放" };
export async function take(song, what, button = null) {
  if (button) button.disabled = true;
  try {
    await order(what, song.key);
    added.add(song.key);
    if (button) button.replaceChildren(ic("check:bold", 18)); else toast(`${WORDS[what]}：${song.name}`, { icon: "music-notes:fill" });
  } catch (error) { fail(error); if (button) button.disabled = false; }
}

export const takeItems = (song) => [
  { icon: "queue", text: "加进队列", run: () => take(song, "add") },
  { icon: "skip-forward:fill", text: "下一首放", run: () => take(song, "after") },
  { icon: "play:fill", text: "马上放", run: () => take(song, "now") },
];
export const addButton = (song) => h("button", { class: "round song-add", "aria-label": `把 ${song.name} 加进队列`, onclick: (e) => take(song, "add", e.currentTarget) }, ic(added.has(song.key) ? "check:bold" : "plus:bold", 18));
