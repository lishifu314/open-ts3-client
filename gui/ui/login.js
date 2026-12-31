// The page before a connection: saved servers and the connect form.
import { S, api, avatar, changed, h, iconButton, render, setVoice } from "./core.js";
import { ask, attempt, fail, openMenu } from "./overlay.js";
import { crystal } from "./scenery.js";

const $ = (id) => document.getElementById(id);
let busy = false;
let note = "";
let flake = null; // behind the sign: it grows while the connection is made
let growing = null;

/** Nobody can say how far a connection is: quickly at first, then ever slower, and all of it once we are in. */
function grow(on) {
  if (Boolean(growing) === on) return;
  clearInterval(growing);
  growing = null;
  const from = performance.now();
  if (on) growing = setInterval(() => flake.show(1 - Math.exp((from - performance.now()) / 2600)), 90);
  else flake.show(0);
}

function fill(p) {
  const f = $("connectForm");
  f.reset();
  f.dataset.id = p?.id ?? "";
  for (const key of ["name", "address", "nickname", "serverPassword", "defaultChannel", "channelPassword", "identityFile"]) f.elements[key].value = p?.[key] ?? "";
  // The backend makes up a name when none was given; that is not one to edit.
  if (p && p.name === `${p.nickname} @ ${p.address}`) f.elements.name.value = "";
}

async function connect(payload) {
  if (busy) return;
  busy = true;
  note = "";
  render();
  try {
    await api("/api/connect", payload);
  } catch (error) {
    note = error.message;
  } finally {
    busy = false;
    render();
  }
}

export function renderLogin() {
  const profiles = S.state.profiles;
  const resuming = S.state.resuming && S.state.phase === "disconnected"; // it tries again by itself
  const connecting = S.state.phase === "connecting" || busy || resuming;
  const form = S.local.formOpen || !profiles.length;
  if (!flake) { flake = crystal("fern", 0.26); $("loginFlake").replaceWith(flake.node); }
  grow(connecting);
  $("connectForm").hidden = !form;
  $("savedBox").hidden = form;
  $("formBack").hidden = !profiles.length;
  $("login").toggleAttribute("data-busy", connecting && !resuming);
  $("loginStatus").textContent = resuming ? "连不上，过一会儿自动再试" : connecting ? `正在连接 ${S.state.address || "服务器"}…` : form ? "填好服务器地址和昵称" : "点一个服务器就能进去";
  const message = note || (S.state.phase === "disconnected" && !busy ? S.state.error : "") || "";
  $("connectError").textContent = message;
  $("connectError").hidden = !message;
  $("connectStop").hidden = !connecting;
  $("autoConnect").checked = S.state.settings.autoConnect;
  $("connectBtn").disabled = connecting;
  $("connectBtn").textContent = connecting ? "连接中…" : "连接";
  if (!changed("profiles", profiles)) return;
  $("profileList").replaceChildren(...profiles.map((p) => {
    const named = p.name && p.name !== `${p.nickname} @ ${p.address}`;
    const title = named ? p.name : p.address.replace(/:9987$/, "");
    const menu = (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      openMenu([
        { icon: "pencil-simple", text: "修改", run: () => { fill(p); S.local.formOpen = true; render(); } },
        { icon: "trash", text: "删除", danger: true, run: async () => { if (await ask({ title: `删除 ${title}？`, text: "只删这台设备上保存的地址和密码。", ok: "删除", danger: true })) attempt(() => api("/api/profiles/delete", { id: p.id }))(); } },
      ], { x: r.right - 160, y: r.bottom + 4 });
    };
    return h("div", { class: "line" },
      h("button", { class: "line-main", onclick: () => connect({ profile: p, settings: {} }) }, avatar({ nickname: title }, 46, { ring: false }), h("span", { class: "line-text" }, h("b", {}, title), h("small", {}, `${named ? `${p.address.replace(/:9987$/, "")}，` : ""}昵称 ${p.nickname}`))),
      iconButton("dots-three-vertical", `${title}的菜单`, menu, { class: "plain" }));
  }));
}

export function wireLogin() {
  const f = $("connectForm");
  $("newServer").addEventListener("click", () => {
    fill(null);
    const last = S.state.profiles.find((p) => p.id === S.state.lastProfileId);
    f.elements.nickname.value = last?.nickname ?? "";
    S.local.formOpen = true;
    render();
    f.elements.address.focus();
  });
  $("autoConnect").addEventListener("change", (e) => setVoice({ autoConnect: e.target.checked }).catch(fail));
  $("connectStop").addEventListener("click", () => api("/api/disconnect", {}).catch(fail));
  $("formBack").addEventListener("click", () => { S.local.formOpen = false; note = ""; render(); });
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = (key) => f.elements[key].value;
    connect({
      profile: { id: f.dataset.id || undefined, name: v("name").trim(), address: v("address").trim(), nickname: v("nickname").trim(), serverPassword: v("serverPassword"), defaultChannel: v("defaultChannel").trim(), channelPassword: v("channelPassword"), identityFile: v("identityFile").trim() },
      save: f.elements.save.checked,
      settings: { autoReconnect: f.elements.autoReconnect.checked, autoVoice: f.elements.autoVoice.checked },
    });
  });
}

export const syncLoginSwitches = () => {
  const f = $("connectForm");
  f.elements.autoReconnect.checked = S.state.settings.autoReconnect;
  f.elements.autoVoice.checked = S.state.settings.autoVoice;
};
