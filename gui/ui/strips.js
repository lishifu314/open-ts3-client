// Phones: the two bars above the tabs, what plays and our voice. Where they are
// is a setting; a long press on one of them changes it on the spot.
import { S, setVoice } from "./core.js";
import { fail, group, hint, onHold, openMenu, segmented, toast } from "./overlay.js";

const PLACES = [{ value: "all", text: "所有页面" }, { value: "channels", text: "只在频道" }, { value: "off", text: "不显示" }];
const BARS = {
  songStrip: { name: "正在放的歌", places: PLACES },
  voiceStrip: { name: "语音条", places: PLACES.slice(0, 2) }, // the way to the voice panel must stay
};

/** Whether this bar belongs on the page that is open now. */
export const stripHere = (setting) => { const place = S.state.settings[setting]; return place === "all" || (place === "channels" && S.local.page === "channels"); };

const keep = (setting, value) => setVoice({ [setting]: value }).catch(fail);

export function wireStrip(node, setting) {
  const { name, places } = BARS[setting];
  onHold(node, (e) => openMenu(places.map(({ value, text }) => ({
    text: value === "off" ? `不显示${name}` : text, checked: S.state.settings[setting] === value,
    run: () => { keep(setting, value); if (value === "off") toast("收起来了，在 我 → 外观 里能再打开"); },
  })), { x: e.clientX, y: e.clientY - 170 }));
}

export const stripSettings = () => [
  ...Object.entries(BARS).map(([setting, { name, places }]) => group(`${name}放在`, segmented(places, S.state.settings[setting], (value) => keep(setting, value), `${name}放在哪里`))),
  hint("长按那一条也能改。"),
];
