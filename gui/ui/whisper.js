// Whispering to one person, and the button that is held to talk or to whisper.
import { S, act, api, changed, clientById, clientByUid, forget, h, ic, nameOf, render } from "./core.js";
import { fail, toast } from "./overlay.js";
import { openPrivate } from "./shell.js";
import { privateMode } from "./talk.js";

const $ = (id) => document.getElementById(id);

let whisperStart = 0;
let whisperLocked = false;

export function renderWhisper() {
  const bar = $("whisperBar");
  const target = S.state.whisper;
  const person = target?.clientIDs.length ? clientById(target.clientIDs[0]) : null;
  bar.hidden = !person;
  if (!person || !changed("whisper", [nameOf(person), whisperLocked])) return;
  bar.replaceChildren(
    h("div", { class: "whisper-text" }, h("b", {}, `正在对${nameOf(person)}密语`), h("small", {}, whisperLocked ? "频道里其他人听不到，点右边结束" : "频道里其他人听不到，松开结束"), h("span", { class: "wave", "aria-hidden": "true" }, Array.from({ length: 20 }, () => h("i")))),
    h("button", { class: "whisper-stop", "aria-label": "结束密语", onclick: () => stopWhisper() }, ic("ear:fill", 34)));
}

export async function startWhisper(client) {
  whisperStart = Date.now();
  whisperLocked = false;
  forget("whisper");
  try {
    await act("whisper", { clientIDs: [client.id] });
  } catch (error) {
    whisperStart = 0;
    fail(error);
  }
}

export function stopWhisper() {
  whisperStart = 0;
  whisperLocked = false;
  return act("whisper", { off: true }).catch(() => {});
}

/** Whisper that stays on until it is ended: for menus, where nothing can be held. */
export async function lockWhisper(client) {
  openPrivate(client.uid, client.nickname);
  await startWhisper(client);
  whisperLocked = whisperStart > 0;
  forget("whisper");
  render();
}

export function wireHold() {
  const button = $("hold");
  let held = false;
  const down = (e) => {
    if (e.button > 0 || held) return;
    e.preventDefault();
    button.setPointerCapture?.(e.pointerId);
    if (privateMode()) {
      const peer = clientByUid(S.local.peer);
      if (S.state.whisper) return void stopWhisper();
      if (peer) { held = true; startWhisper(peer); }
      return;
    }
    if (!S.state.voice.active) return void api("/api/voice", { enabled: true }).catch(fail);
    if (S.state.voice.inputMuted) return void api("/api/mute", { input: false }).then(() => toast("麦克风开了", { icon: "microphone:fill" })).catch(fail);
    held = true;
    button.classList.add("on");
    act("ptt", { active: true }).catch(fail);
  };
  const up = () => {
    if (!held) return;
    held = false;
    button.classList.remove("on");
    if (!privateMode()) return void act("ptt", { active: false }).catch(() => {});
    // A short tap keeps the whisper on, so both hands are free.
    if (Date.now() - whisperStart < 280) {
      whisperLocked = true;
      forget("whisper");
      render();
    } else stopWhisper();
  };
  button.addEventListener("pointerdown", down);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, up);
  button.addEventListener("contextmenu", (e) => e.preventDefault());
  // Keyboard: Enter or space start and end it.
  button.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) down({ button: 0, preventDefault: () => e.preventDefault() }); });
  button.addEventListener("keyup", (e) => { if (e.key === "Enter" || e.key === " ") up(); });
  window.addEventListener("blur", up);
}
