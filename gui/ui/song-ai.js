// "Something for a snowy night": the AI of the song site picks songs, and we look
// for each of them on the site. What was said stays until the app is closed.
import { S, act, h, ic } from "./core.js";
import { littleFlake } from "./crystals.js";
import { fail, openDialog, openMenu } from "./overlay.js";
import { addButton, at, row, takeItems } from "./song-rows.js";
import { putAway } from "./song-lists.js";

const IDEAS = ["照着现在这首的感觉，再来五首", "深夜开黑，别太吵，能聊天", "来点两千年前后的华语 R&B", "我想唱歌，挑几首大家都会的", "下雪天听的，安静一点"];
const AT_ONCE = 3; // searches at the same time

const talk = []; // { role: "user", text } | { role: "assistant", say, songs: [{ name, artist, song: undefined | null | song }], phase: "asking" | "looking" | "ready" | "failed", why }
let about = null; // { there, model }, asked once
let open = null; // the dialog, while it is there

/** What the AI gets to see of it: its own answers as it gave them. */
const turns = () => talk.filter((x) => x.role === "user" || x.phase === "ready").map((x) => (x.role === "user" ? { role: "user", content: x.text }
  : { role: "assistant", content: JSON.stringify({ say: x.say, songs: x.songs.map(({ name, artist }) => ({ name, artist })) }) }));

export function openAi() {
  const list = h("div", { class: "ai-talk scroll" });
  const input = h("textarea", { class: "ai-input", rows: 1, placeholder: "想听什么，说一句就行", maxlength: 300, "aria-label": "想听什么", enterkeyhint: "send" });
  const send = h("button", { class: "round primary", type: "submit", "aria-label": "问" }, ic("arrow-up:bold", 20));
  const grow = () => { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 110)}px`; };
  const go = (text) => { if (!text.trim() || busy()) return; input.value = ""; grow(); question(text.trim()); };
  const form = h("form", { class: "ai-form", onsubmit: (e) => { e.preventDefault(); go(input.value); } }, input, send);
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(input.value); } });
  const sub = h("small", {}, "说心情、说场合，哼不出名字的也行");
  open = { list, send, go };
  openDialog({ title: "AI 点歌", width: 560, height: 760, cls: "tall ai", body: [list, form], onClose: () => { open = null; } });
  list.before(sub);
  draw(true);
  about ??= act("song-ai-about").catch(() => null);
  about.then?.((x) => { about = x ?? null; if (x?.model) sub.textContent = `${x.model}，大家共用`; else if (x && !x.there) sub.textContent = "这个点歌站好像没有开 AI"; });
}
const busy = () => ["asking", "looking"].includes(talk.at(-1)?.phase);

/* ---------------- asking ---------------- */

async function question(text) {
  talk.push({ role: "user", text });
  const answer = { role: "assistant", say: "", songs: [], phase: "asking" };
  const said = turns();
  talk.push(answer);
  draw(true);
  try {
    const { say, picks } = await act("song-ai", { turns: said });
    Object.assign(answer, { say, songs: picks.map((x) => ({ ...x, song: undefined })), phase: picks.length ? "looking" : "ready" });
  } catch (error) {
    Object.assign(answer, { phase: "failed", why: error.message });
    return void draw(true);
  }
  draw(true);
  const left = [...answer.songs];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      one.song = await act("song-find", { name: one.name, artist: one.artist }).then((x) => x.song, () => null);
      draw();
    }
  }));
  answer.phase = "ready";
  draw(true);
}

async function addAll(button, songs) {
  button.disabled = true;
  try {
    await act("songs-add-all", { keys: songs.map((x) => x.key), name: "AI 挑的", instead: false });
    button.replaceChildren(ic("check:bold", 18), "加进队列了");
  } catch (error) { button.disabled = false; fail(error); }
}

/* ---------------- what is seen ---------------- */

/** The ermine, who answers. A flake turns beside it while it thinks. */
function mark(turning) {
  const flake = turning ? littleFlake() : null;
  flake?.animate([{ rotate: "0deg" }, { rotate: "360deg" }], { duration: 2600, iterations: Infinity });
  return h("span", { class: "ai-mark", "aria-hidden": "true" }, h("img", { src: "media/ermine-face.webp", alt: "", draggable: "false" }), flake);
}

const pick = (one) => (one.song ? row(one.song, { side: addButton(one.song), run: (e) => openMenu([...takeItems(one.song), { icon: "playlist", text: "放进歌单…", run: () => putAway(one.song) }], at(e)) })
  : h("div", { class: `song-row ai-look ${one.song === null ? "none" : ""}` }, h("span", { class: "cover" }, ic(one.song === null ? "question" : "music-notes:fill", 20)),
    h("span", { class: "line-text" }, h("b", {}, one.name), h("small", {}, one.song === null ? `${one.artist ? `${one.artist}，` : ""}机器人那边没有这首` : one.artist || "正在找…"))));

function answerNode(x, last) {
  if (x.phase === "asking") return h("div", { class: "ai-answer" }, mark(true), h("p", { class: "ai-wait", role: "status" }, "正在想…"));
  if (x.phase === "failed") {
    return h("div", { class: "ai-answer" }, mark(false), h("div", {}, h("p", { class: "ai-wrong", role: "alert" }, x.why), last ? h("button", { class: "text-btn", onclick: () => { const { text } = talk.at(-2); talk.length -= 2; question(text); } }, "再问一次") : null));
  }
  const found = x.songs.filter((one) => one.song).map((one) => one.song);
  return h("div", { class: "ai-answer" }, mark(x.phase === "looking"), h("div", {}, h("p", {}, x.say),
    x.songs.length ? h("div", { class: "card songs" }, x.songs.map(pick)) : null,
    found.length > 1 && x.phase === "ready" ? h("button", { class: "pill primary wide", onclick: (e) => addAll(e.currentTarget, found) }, ic("list-plus", 20), `全部加进队列，${found.length} 首`) : null));
}

function draw(down = false) {
  if (!open) return;
  const { list, send, go } = open;
  const top = list.scrollTop;
  send.disabled = busy();
  list.replaceChildren(...(talk.length ? talk.map((x, i) => (x.role === "user" ? h("p", { class: "ai-said" }, x.text) : answerNode(x, i === talk.length - 1)))
    : [h("div", { class: "ai-start" }, h("img", { class: "ermine", src: "media/ermine-listen.webp", alt: "", draggable: "false" }), h("h3", {}, "想听什么？"), h("div", { class: "ai-ideas" }, IDEAS.slice(S.state.songs.player?.song ? 0 : 1).map((idea) => h("button", { onclick: () => go(idea) }, idea))))]));
  list.scrollTop = down ? list.scrollHeight : top;
  // The newest question at the top, if all of it does not fit.
  const said = down && [...list.querySelectorAll(".ai-said")].at(-1);
  if (said && list.scrollHeight - said.offsetTop > list.clientHeight) list.scrollTop = said.offsetTop - list.offsetTop - 10;
}
