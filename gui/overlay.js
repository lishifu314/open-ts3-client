// Who is talking, over a game. Reads the same event stream as the main page.
const list = document.getElementById("talkers");
const MIC_OFF = "M213.92,218.62l-160-176A8,8,0,0,0,42.08,53.38L80,95.09V128a48,48,0,0,0,69.11,43.12l11.1,12.2A63.41,63.41,0,0,1,128,192a64.07,64.07,0,0,1-64-64,8,8,0,0,0-16,0,80.11,80.11,0,0,0,72,79.6V240a8,8,0,0,0,16,0V207.59a78.83,78.83,0,0,0,35.16-12.22l30.92,34a8,8,0,1,0,11.84-10.76Z";
let state = {};
let shown = "";

function face(c) {
  const node = document.createElement("span");
  node.className = "face";
  const letter = () => { node.textContent = ([...c.nickname.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "#").toUpperCase(); };
  if (!c.uid || !c.avatar) { letter(); return node; }
  const img = document.createElement("img");
  img.src = `/api/avatar?uid=${encodeURIComponent(c.uid)}&hash=${c.avatar}`;
  img.alt = "";
  img.onerror = letter;
  node.append(img);
  return node;
}

function draw() {
  const s = state;
  document.body.dataset.corner = s.settings?.overlayCorner ?? "tl";
  const talking = new Set(s.speaking ?? []);
  const here = s.self?.channelID ?? 0;
  const mode = s.settings?.overlay ?? "off";
  const rows = s.phase === "connected" && mode !== "off"
    ? s.clients.filter((c) => c.type === 0 && c.channelID === here && (mode === "all" || talking.has(c.id))).slice(0, 12)
      .map((c) => ({ ...c, live: talking.has(c.id), off: c.id === s.self.id ? s.voice.inputMuted || !s.voice.active : c.isInputMuted }))
    : [];
  const key = JSON.stringify(rows.map((c) => [c.id, c.nickname, c.avatar, c.live, c.off]));
  if (key === shown) return;
  shown = key;
  list.replaceChildren(...rows.map((c) => {
    const row = document.createElement("li");
    row.classList.toggle("live", c.live);
    const name = document.createElement("b");
    name.textContent = c.nickname;
    row.append(face(c), name);
    if (c.off) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 256 256");
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", MIC_OFF);
      svg.append(p);
      row.append(svg);
    }
    return row;
  }));
}

new EventSource("/api/events").addEventListener("state", (e) => {
  try { state = { ...state, ...JSON.parse(e.data) }; } catch { return; }
  draw();
});
