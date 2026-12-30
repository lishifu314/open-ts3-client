// The lyrics over a game: the line that is sung, and under it the translation or
// the next line. Reads the same event stream as the main page.
import { artistOf, heardBot, lateBy, lineAt, placeOf } from "./ui/song-time.js";

const now = document.getElementById("now");
const next = document.getElementById("next");
let state = {};
let words = { key: "", lines: [] };
let timer = null;

async function follow(song) {
  if (words.key === song.key) return;
  words = { key: song.key, lines: [] };
  const mine = words;
  for (let tries = 0; tries < 3 && words === mine; tries += 1) {
    try {
      const res = await fetch("/api/action/song-lyrics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: song.key }) });
      const answer = await res.json();
      if (!answer.ok) throw new Error(answer.error);
      mine.lines = answer.lines;
      return void draw();
    } catch { await new Promise((resolve) => { setTimeout(resolve, 5000); }); }
  }
}

function put(node, text, moving = false) {
  if (node.textContent === text) return;
  node.textContent = text;
  if (!moving) return;
  node.classList.remove("in");
  void node.offsetWidth; // starts the animation again
  node.classList.add("in");
}

function draw() {
  clearTimeout(timer);
  document.body.dataset.spot = state.settings?.lyrics ?? "bottom";
  const bot = state.phase === "connected" ? heardBot(state) : null;
  if (!bot) { put(now, ""); put(next, ""); return; }
  follow(bot.song);
  document.body.classList.toggle("waiting", !bot.playing);
  const { lines } = words;
  const at = lineAt(lines, placeOf(bot) - lateBy(state));
  if (!lines[at]?.text) { // before the first line, or no lyrics at all
    put(now, lines.length && at >= 0 ? "" : bot.song.name);
    put(next, lines.length && at >= 0 ? "" : artistOf(bot.song));
  } else {
    put(now, lines[at].text, true);
    put(next, lines[at].translation || lines[at + 1]?.text || "");
  }
  if (bot.playing) timer = setTimeout(draw, 150);
}

new EventSource("/api/events").addEventListener("state", (e) => {
  try { state = { ...state, ...JSON.parse(e.data) }; } catch { return; }
  draw();
});
