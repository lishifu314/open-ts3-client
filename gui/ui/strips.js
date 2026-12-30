// Phones: the bar of our voice above the tabs. Where it is is a setting; a long
// press on it changes it on the spot.
import { S, setVoice } from "./core.js";
import { fail, group, hint, onHold, openMenu, segmented } from "./overlay.js";

const PLACES = [{ value: "all", text: "所有页面" }, { value: "channels", text: "只在频道" }];
const keep = (voiceStrip) => setVoice({ voiceStrip }).catch(fail);

/** Whether it belongs on the page that is open now. */
export const stripHere = () => S.state.settings.voiceStrip === "all" || S.local.page === "channels";

export function wireStrip(node) {
  onHold(node, (e) => openMenu(PLACES.map(({ value, text }) => ({ text, checked: S.state.settings.voiceStrip === value, run: () => keep(value) })), { x: e.clientX, y: e.clientY - 130 }));
}

export const stripSettings = () => [group("语音条放在", segmented(PLACES, S.state.settings.voiceStrip, keep, "语音条放在哪里"), hint("长按那一条也能改。"))];
