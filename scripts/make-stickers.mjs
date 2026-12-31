// Draws the snowflake stickers into gui/stickers. The figure is our own: a soft
// snowflake with six rounded tips, which are its ears, arms and feet.
//   node scripts/make-stickers.mjs
//
// By itself every file is a still picture. With "#go" in the address it moves a
// few times, by CSS inside the SVG, and then rests as the still one; with "#on"
// it goes on. It does not ask whether the system wants less motion: phones say so
// whenever they save power, and who is sent a waving snowflake wants to see it
// wave. Whether they move at all is a setting (gui/ui/bbcode.js).
import fs from "node:fs";

const GLYPHS = JSON.parse(fs.readFileSync(new URL("./sticker-captions.json", import.meta.url), "utf8"));
const LINE = "#3468b8"; // around the figure
const INK = "#1c3768"; // face
const round = (n) => Math.round(n * 10) / 10;
const at = (x, y, content, more = "") => `<g transform="translate(${x} ${y})${more}">${content}</g>`;

/* ---------------- the figure ---------------- */

/** Around (120, 122). `tips`: how far each of the six reaches, from the right one clockwise. */
function flake(tips = [80, 80, 80, 80, 80, 80], valley = 62) {
  const p = (r, deg) => [120 + r * Math.cos((deg * Math.PI) / 180), 122 + r * Math.sin((deg * Math.PI) / 180)];
  const along = ([x, y], deg, d) => [x - d * Math.sin((deg * Math.PI) / 180), y + d * Math.cos((deg * Math.PI) / 180)];
  const say = (points) => points.map((q) => q.map(round).join(" ")).join(" ");
  let d = `M${say([p(tips[0], 0)])}`;
  for (let i = 0; i < 6; i += 1) {
    const here = i * 60;
    const next = tips[(i + 1) % 6];
    const tip = p(tips[i], here);
    const low = p(valley, here + 30);
    const top = p(next, here + 60);
    d += `C${say([along(tip, here, 26), along(low, here + 30, -11), low])}C${say([along(low, here + 30, 11), along(top, here + 60, -26), top])}`;
  }
  return `<path d="${d}Z"/>`;
}
/** An arm: a thick line with round ends. */
const limb = (d, w = 30) => `<path class="cap" d="${d}" stroke-width="${w}"/>`;

/** Parts drawn as one shape: every outline first, then every filling over them. */
function union(parts) {
  const all = parts.map((part) => (Array.isArray(part) ? `<g class="${part[1]}">${part[0]}</g>` : part)).join("");
  const wider = all.replaceAll(/stroke-width="(\d+)"/g, (_all, w) => `stroke-width="${Number(w) + 11}"`);
  return `<g class="edge" stroke-width="11">${wider}</g><g class="fill">${all}</g>`;
}

/** The fine lines of a snowflake, on the tips. */
function crystal(tips = [0, 1, 2, 3, 4, 5]) {
  return `<g fill="none" stroke="#b4d6fb" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">${tips.map((i) => `<path transform="rotate(${i * 60} 120 122)" d="M168 122h23M187 113l-9 9l9 9"/>`).join("")}</g>`;
}

const SHADOW = '<ellipse cx="120" cy="212" rx="50" ry="7" fill="#081a3a" opacity=".22"/>';

/* ---------------- the face, around (0, 0) = (120, 124) ---------------- */

const stroke = (d, w = 6, more = "") => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${more}/>`;
const both = (left, right = left) => at(-25, -4, left) + at(25, -4, right);
const mirror = (content) => `<g transform="scale(-1 1)">${content}</g>`;
const EYES = {
  open: `<g class="blink"><ellipse rx="9" ry="11.500" fill="${INK}"/><circle cx="-2.800" cy="-4.500" r="3.400" fill="#fff"/><circle cx="3" cy="4.500" r="1.700" fill="#fff" opacity=".8"/></g>`,
  happy: stroke("M-10 4Q0-11 10 4", 6.500),
  closed: stroke("M-10-2Q0 9 10-2"),
  squeeze: stroke("M-8-8L7 0L-8 8", 6.500),
  flat: stroke("M-10 0H10", 6.500),
  wide: `<circle r="15" fill="#fff" stroke="${INK}" stroke-width="5"/><circle r="4.500" fill="${INK}"/>`,
  wet: `<ellipse rx="13" ry="15" fill="${INK}"/><path d="M-10 6Q0 1 10 6Q7 15 0 15T-10 6Z" fill="#5fa3ec"/><circle cx="-4" cy="-6" r="5" fill="#fff"/><circle cx="5" cy="2" r="2.500" fill="#fff"/>`,
  star: '<path d="M0-14L4-4.500L14-4L6 3L9 13L0 7L-9 13L-6 3L-14-4L-4-4.500Z" fill="#ffc83d" stroke="#d98a1c" stroke-width="3" stroke-linejoin="round"/>',
  half: `<path d="M-10-3H10Q10 9 0 9T-10-3Z" fill="${INK}"/>${stroke("M-12-4H12", 5)}<circle cx="-2" cy="1" r="2.300" fill="#fff"/>`,
};
const MOUTHS = {
  smile: stroke("M-10 0Q0 11 10 0"),
  small: stroke("M-6 0Q0 6 6 0", 5.500),
  open: '<path d="M-15-3Q0 1 15-3Q15 18 0 18T-15-3Z" fill="#a5304f" stroke="#1c3768" stroke-width="5" stroke-linejoin="round"/><path d="M-9 11Q0 5 9 11Q5 15.500 0 15.500T-9 11Z" fill="#ff8ea6"/>',
  laugh: '<path d="M-22-5Q0 1 22-5Q22 27 0 27T-22-5Z" fill="#a5304f" stroke="#1c3768" stroke-width="5.500" stroke-linejoin="round"/><path d="M-14 16Q0 7 14 16Q9 24 0 24T-14 16Z" fill="#ff8ea6"/>',
  o: '<ellipse rx="7" ry="9" cy="4" fill="#a5304f" stroke="#1c3768" stroke-width="5"/>',
  scream: '<ellipse rx="11" ry="16" cy="10" fill="#a5304f" stroke="#1c3768" stroke-width="5"/>',
  flat: stroke("M-11 2H11"),
  wave: stroke("M-15 4q5-8 10 0t10 0t10 0"),
  sad: stroke("M-11 7Q0-5 11 7"),
  cat: stroke("M-13-1Q-7 9 0 0Q7 9 13-1"),
  smirk: stroke("M-10 3Q4 6 11-4"),
  wail: '<path d="M-17 16Q-20-5 0-5T17 16Q0 10-17 16Z" fill="#a5304f" stroke="#1c3768" stroke-width="5" stroke-linejoin="round"/>',
};
const BLUSH = (o = 0.75) => `<g fill="#ff9db5" opacity="${o}"><ellipse cx="-45" cy="13" rx="11" ry="7"/><ellipse cx="45" cy="13" rx="11" ry="7"/></g>`;
/** `eyes`: a name, or [left, right]. */
function face(eyes, mouth, { blush = 0.75, more = "", under = "", y = 20 } = {}) {
  const [left, right] = Array.isArray(eyes) ? eyes : [eyes, eyes];
  const second = right === "squeeze" ? mirror(EYES.squeeze) : EYES[right];
  return at(120, 124, `${under}${blush ? BLUSH(blush) : ""}${both(EYES[left], second)}${at(0, y, MOUTHS[mouth] ?? mouth)}${more}`);
}

/* ---------------- words ---------------- */

/** White letters with a dark rim, centred at the bottom. */
function caption(text, { size = 58, y = 226, cls = "" } = {}) {
  const k = size / 100;
  const gap = -2;
  const widths = [...text].map((c) => GLYPHS[c].w + gap);
  let x = -(widths.reduce((a, b) => a + b, 0) - gap) / 2;
  const letters = [...text].map((c, i) => {
    const d = `<path transform="translate(${round(x)} 0)" d="${GLYPHS[c].d}"/>`;
    x += widths[i];
    return d;
  }).join("");
  return `<g transform="translate(120 ${y}) scale(${k})"><g class="${cls}"><g class="rim">${letters}</g><g fill="#fff">${letters}</g></g></g>`;
}
const word = (text, x, y, size, color, turn = 0) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${size / 100})"><path d="${GLYPHS[text].d}" fill="none" stroke="#fff" stroke-width="22" stroke-linejoin="round"/><path d="${GLYPHS[text].d}" fill="${color}"/></g>`;

/* ---------------- a whole picture ---------------- */

const defs = `<linearGradient id="b" gradientUnits="userSpaceOnUse" x1="78" y1="46" x2="172" y2="206"><stop offset="0" stop-color="#fff"/><stop offset=".48" stop-color="#e6f3ff"/><stop offset="1" stop-color="#a9d1ff"/></linearGradient>`;
const base = `.edge{fill:${LINE};stroke:${LINE};stroke-linejoin:round}.fill{fill:url(#b)}.cap{fill:none;stroke-linecap:round;stroke-linejoin:round}.fill .cap{stroke:url(#b)}.rim{fill:#1f4f9f;stroke:#1f4f9f;stroke-width:21;stroke-linejoin:round}`;

/** The rules for moving, only for "#go" and "#on". Keyframes have no selector to change. */
function onGo(css) {
  let out = "";
  const all = [];
  for (let at = 0; at < css.length;) {
    const open = css.indexOf("{", at);
    let end = open + 1;
    for (let depth = 1; depth; end += 1) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
    const names = css[at] === "@" ? [] : css.slice(at, open).split(",");
    out += names.length ? names.map((s) => `:is(#go,#on):target ${s}`).join(",") + css.slice(open, end) : css.slice(at, end);
    all.push(...names);
    at = end;
  }
  return `${out}#on:target :is(${all.join(",")}){animation-iteration-count:infinite}`;
}

/** `rest` holds how it stands, `css` how it moves. */
function picture(name, { content, css = "", extra = "", rest = "" }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><g id="on"><g id="go"><style>${base}${rest}${css ? onGo(css) : ""}</style><defs>${defs}${extra}</defs>${content}</g></g></svg>`;
  fs.writeFileSync(new URL(`../gui/stickers/${name}.svg`, import.meta.url), svg.replaceAll(/(\.\d)00\b/g, "$1"));
  return svg.length;
}


/* ---------------- things ---------------- */

const drop = (x, y, r = 8, color = "#7cc0ff") => at(x, y, `<path d="M0 ${-r * 1.5}Q${r} ${-r * 0.2} ${r} ${r * 0.4}A${r} ${r} 0 1 1 ${-r} ${r * 0.4}Q${-r} ${-r * 0.2} 0 ${-r * 1.5}Z" fill="${color}" stroke="#3b82d6" stroke-width="3" stroke-linejoin="round"/><path d="M${-r * 0.4} ${r * 0.3}q0 ${r * 0.5} ${r * 0.4} ${r * 0.6}" fill="none" stroke="#fff" stroke-width="2.500" stroke-linecap="round"/>`);
const heart = (x, y, k, turn = 0) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${k})"><path d="M0 24C-30 4-32-12-24-21C-15-30-3-26 0-14C3-26 15-30 24-21C32-12 30 4 0 24Z" fill="#ff6f91" stroke="#c23860" stroke-width="5" stroke-linejoin="round"/><path d="M-18-10q1-7 8-8" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".85"/></g>`;
const spark = (x, y, r, color = "#ffd34d") => `<path transform="translate(${x} ${y})" d="M0 ${-r}Q${r * 0.18} ${-r * 0.18} ${r} 0Q${r * 0.18} ${r * 0.18} 0 ${r}Q${-r * 0.18} ${r * 0.18} ${-r} 0Q${-r * 0.18} ${-r * 0.18} 0 ${-r}Z" fill="${color}"/>`;
const note = (x, y, k, color, turn = 0) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${k})" stroke-linejoin="round"><path d="M-8 14V-18L16-24V8" fill="none" stroke="#fff" stroke-width="15"/><ellipse cx="-15" cy="15" rx="10" ry="8" fill="${color}" stroke="#fff" stroke-width="9"/><ellipse cx="9" cy="9" rx="10" ry="8" fill="${color}" stroke="#fff" stroke-width="9"/><ellipse cx="-15" cy="15" rx="10" ry="8" fill="${color}"/><ellipse cx="9" cy="9" rx="10" ry="8" fill="${color}"/><path d="M-8 14V-18L16-24V8" fill="none" stroke="${color}" stroke-width="6"/><path d="M-8-14L16-20" stroke="${color}" stroke-width="10"/></g>`;
const puff = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})" fill="#eaf4ff" opacity=".9"><circle r="12"/><circle cx="14" cy="4" r="9"/><circle cx="-13" cy="5" r="8"/></g>`;
const hand = (x, y, r = 14) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const brow = (d) => stroke(d, 6);

/* ---------------- the stickers ---------------- */

const body = ({ tips, lines, parts = [] } = {}) => union([flake(tips), ...parts]) + crystal(lines);
/** Room for the words below: the figure moves up a little. */
const raise = (content) => `<g transform="translate(9 -9) scale(.925)">${content}</g>`;
const g = (cls, content) => `<g class="${cls}">${content}</g>`;

const JUMP = "@keyframes a{0%,100%{transform:none}30%{transform:translateY(-13px) scale(.98,1.03)}60%{transform:scale(1.04,.96)}}";
const SWAY = "@keyframes a{0%,100%{transform:none}25%{transform:rotate(-6deg)}75%{transform:rotate(6deg)}}";
const FEET = "transform-origin:120px 204px";

const STICKERS = {
  haha: {
    content: SHADOW + g("a", body() + face("squeeze", "laugh", { y: 13 }) + g("t", drop(56, 104, 7)) + g("t u", drop(184, 104, 7))) + g("h", word("哈", 180, 52, 40, "#ff9f1c", 14)) + g("h i", word("哈", 20, 62, 30, "#ff9f1c", -14)),
    css: `.a{${FEET};animation:a .45s ease-in-out 8}${JUMP}.h{animation:h .45s ease-in-out 8;transform-origin:195px 40px}.i{animation-delay:.2s;transform-origin:34px 52px}@keyframes h{50%{transform:scale(1.16) rotate(6deg)}}`,
  },
  good: {
    content: SHADOW + body({ tips: [68, 80, 80, 80, 80, 80], lines: [1, 2, 3, 4, 5] }) + face(["open", "happy"], "open", { y: 16 })
      + g("a", union(['<rect x="150" y="142" width="56" height="44" rx="17"/>', limb("M168 146L176 112", 21)]) + '<path d="M190 155h13M192 165h13M190 175h12" stroke="#86b7f0" stroke-width="4.500" stroke-linecap="round"/>')
      + g("s", spark(206, 82, 15) + spark(222, 116, 8) + spark(158, 78, 8)),
    css: ".a{transform-origin:170px 186px;animation:a .9s cubic-bezier(.3,1.6,.5,1) 4}@keyframes a{0%{transform:rotate(24deg) scale(.82)}45%,100%{transform:none}}.s{transform-origin:200px 90px;animation:s .9s ease-out 4}@keyframes s{0%,20%{transform:scale(.3);opacity:0}60%{transform:scale(1.15);opacity:1}}",
  },
  roger: {
    content: raise(SHADOW + body({ tips: [70, 80, 80, 80, 80, 80], lines: [1, 2, 3, 4, 5] }) + at(120, 124, brow("M-36-23L-15-19")) + face("open", "smile") + g("a", union([limb("M188 142L212 104L168 90", 21)]) + '<path d="M206 118l-9-6" stroke="#86b7f0" stroke-width="4" stroke-linecap="round"/>')) + caption("收到"),
    css: ".a{transform-origin:188px 142px;animation:a 1.1s cubic-bezier(.3,1.5,.5,1) 3}@keyframes a{0%,8%{transform:rotate(64deg)}38%,100%{transform:none}}",
  },
  heart: {
    content: SHADOW + body() + face("happy", "smile", { y: 12, blush: 0.95 }) + g("a", heart(120, 180, 1.35) + union([hand(80, 180, 13), hand(160, 180, 13)])) + g("f", heart(52, 62, 0.42, -16)) + g("f n", heart(196, 54, 0.5, 14)) + g("f m", heart(120, 26, 0.34)),
    css: ".a{transform-origin:120px 182px;animation:a .7s ease-in-out 5}@keyframes a{40%{transform:scale(1.13)}}.f{animation:f 1.7s ease-out 2}.n{animation-delay:.3s}.m{animation-delay:.6s}@keyframes f{0%{transform:translateY(44px) scale(.7);opacity:0}40%{opacity:1}}",
  },
  what: {
    content: SHADOW + g("a", body() + at(120, 124, brow("M-37-24Q-26-30-14-24") + brow("M14-31Q26-40 38-32")) + face("open", "o", { y: 17 })) + g("q", word("?", 178, 66, 78, "#ff9f1c", 12)) + g("q r", word("?", 26, 74, 48, "#ff9f1c", -14)),
    css: `.a{${FEET};animation:a 1.6s ease-in-out 2}@keyframes a{0%,100%{transform:none}30%,70%{transform:rotate(-9deg)}}.q{transform-origin:196px 66px;animation:q .8s ease-in-out 4}.r{transform-origin:36px 74px;animation-delay:.25s}@keyframes q{50%{transform:translateY(-9px) rotate(8deg)}}`,
  },
  cry: {
    content: '<path d="M44 212q6-15 76-15t76 15q-20 12-76 12t-76-12Z" fill="#7cc0ff" opacity=".9"/>' + g("a", body() + face("closed", "wail", { y: 22, blush: 0.6 }))
      + `<g fill="none" stroke-linecap="round"><path d="M92 132q-8 34-10 78M148 132q8 34 10 78" stroke="#3b82d6" stroke-width="20"/><path d="M92 132q-8 34-10 78M148 132q8 34 10 78" stroke="#8fcbff" stroke-width="14"/><path class="t" d="M92 132q-8 34-10 78M148 132q8 34 10 78" stroke="#e6f5ff" stroke-width="6" stroke-dasharray="14 20"/></g>`
      + g("d", drop(40, 116, 7)) + g("d e", drop(202, 116, 7)),
    css: `.a{${FEET};animation:a .36s ease-in-out 10}@keyframes a{50%{transform:scale(1.03,.97)}}.t{animation:t .5s linear 7}@keyframes t{to{stroke-dashoffset:-34}}.d{animation:d .72s ease-in 5}.e{animation-delay:.3s}@keyframes d{0%{transform:translate(16px,10px) scale(.5);opacity:0}40%{transform:none;opacity:1}}.e{animation-name:e}@keyframes e{0%{transform:translate(-16px,10px) scale(.5);opacity:0}40%{transform:none;opacity:1}}`,
  },
  angry: {
    content: SHADOW + g("a", body() + `<g fill="url(#r)">${flake()}</g>` + at(120, 124, brow("M-39-26L-14-14") + brow("M39-26L14-14")) + face("open", '<path d="M-15 8Q0-6 15 8" fill="none" stroke="#1c3768" stroke-width="6.500" stroke-linecap="round"/>', { y: 18, blush: 0.9 }))
      + g("v", '<g transform="translate(182 56) rotate(8)" fill="none" stroke-linecap="round"><path id="v" d="M-19-6Q-6-6-6-19M19-6Q6-6 6-19M-19 6Q-6 6-6 19M19 6Q6 6 6 19" stroke="#fff" stroke-width="16"/><path d="M-19-6Q-6-6-6-19M19-6Q6-6 6-19M-19 6Q-6 6-6 19M19 6Q6 6 6 19" stroke="#e8354d" stroke-width="8"/></g>') + g("p", puff(28, 92, 0.8)) + g("p o", puff(214, 104, 0.8)),
    extra: '<linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff4d61" stop-opacity=".62"/><stop offset=".62" stop-color="#ff4d61" stop-opacity="0"/></linearGradient>',
    css: ".a{animation:a .16s linear 22}@keyframes a{25%{transform:translateX(-3px)}75%{transform:translateX(3px)}}.v{transform-origin:182px 56px;animation:v .55s ease-in-out 6}@keyframes v{50%{transform:scale(1.22)}}.p{animation:p .9s ease-out 4}@keyframes p{0%{transform:translate(20px,8px) scale(.4);opacity:0;transform-origin:28px 92px}50%{opacity:1}100%{transform:translate(-8px,-6px)}}.o{animation-name:o}@keyframes o{0%{transform:translate(-20px,8px);opacity:0}50%{opacity:1}100%{transform:translate(8px,-6px)}}",
  },
  shock: {
    content: `<g class="r" stroke="#ffd34d" stroke-width="7" stroke-linecap="round">${Array.from({ length: 12 }, (_, i) => `<path transform="rotate(${i * 30 + 15} 120 122)" d="M120 6v${i % 2 ? 13 : 20}"/>`).join("")}</g>` + g("a", body({ tips: [74, 78, 78, 74, 80, 80] }) + face("wide", "scream", { y: 14, blush: 0 }) + union([hand(66, 158, 15), hand(174, 158, 15)]) + '<path d="M104 72v12M116 68v17M128 68v17M140 72v12" stroke="#7fa9e0" stroke-width="4" stroke-linecap="round"/>'),
    css: ".a{transform-origin:120px 124px;animation:a 1.2s cubic-bezier(.3,1.6,.5,1) 3}@keyframes a{0%{transform:scale(.8)}22%{transform:scale(1.07)}36%{transform:translateX(-3px)}44%{transform:translateX(3px)}52%{transform:translateX(-3px)}60%,100%{transform:none}}.r{transform-origin:120px 122px;animation:r 1.2s ease-out 3}@keyframes r{0%{transform:scale(.6);opacity:0}25%{transform:scale(1.04);opacity:1}}",
  },
  speechless: {
    content: SHADOW + body() + face("flat", "flat", { y: 17 }) + g("d", drop(178, 76, 11)) + `<g fill="#cfe5ff"><circle class="o" cx="98" cy="30" r="7"/><circle class="o n" cx="120" cy="30" r="7"/><circle class="o m" cx="142" cy="30" r="7"/></g>`,
    css: ".d{animation:d 1.8s ease-in 2}@keyframes d{0%{transform:translateY(-14px);opacity:0}25%{opacity:1}100%{transform:translateY(8px)}}.o{animation:o 1.2s ease-in-out 3}.n{animation-delay:.2s}.m{animation-delay:.4s}@keyframes o{0%,60%,100%{opacity:1}30%{opacity:.15}}",
  },
  please: {
    content: raise(SHADOW + body() + face("wet", '<path d="M-9 4q4.500-7 9 0t9 0" fill="none" stroke="#1c3768" stroke-width="5.500" stroke-linecap="round"/>', { y: 14, blush: 0.9 }) + g("a", union([limb("M95 200L116 173", 20), limb("M145 200L124 173", 20)]) + '<path d="M120 168v24" stroke="#86b7f0" stroke-width="4" stroke-linecap="round"/>') + g("s", spark(46, 74, 10, "#bfe3ff") + spark(198, 70, 13, "#bfe3ff"))) + caption("求求了", { size: 52 }),
    css: ".a{transform-origin:120px 190px;animation:a .3s ease-in-out 11}@keyframes a{50%{transform:translateY(-5px)}}.s{animation:s 1.1s ease-in-out 3}@keyframes s{50%{opacity:.15}}",
  },
  thanks: {
    content: raise(SHADOW + g("a", body() + face("happy", "open", { y: 14, blush: 0.9 }) + union([hand(105, 178, 13), hand(135, 178, 13)])) + g("s", spark(38, 66, 13) + spark(204, 58, 16) + spark(214, 98, 8))) + caption("谢谢"),
    css: `.a{${FEET};animation:a 1.3s ease-in-out 3}@keyframes a{0%,75%,100%{transform:none}30%,50%{transform:translateY(8px) scale(1.05,.86)}}.s{animation:s 1.3s ease-in-out 3}@keyframes s{40%{opacity:.1}}`,
  },
  cool: {
    content: raise(SHADOW + body({ tips: [66, 80, 80, 80, 80, 80], lines: [1, 2, 3, 4, 5], parts: [limb("M182 138L200 118", 24)] }) + face("open", "smirk", { y: 22 })
      + g("a", '<g transform="translate(120 119)"><path d="M-50-14H50" stroke="#101c36" stroke-width="7" stroke-linecap="round"/><path d="M-46-13H-5V-2Q-7 15-26 15T-46-2ZM46-13H5V-2Q7 15 26 15T46-2Z" fill="#101c36"/><path d="M-38-6l12 14M-28-7l8 9M12-6l12 14M22-7l8 9" stroke="#6ea6ef" stroke-width="4" stroke-linecap="round"/></g>')
      + g("h", union([hand(206, 96, 17), limb("M200 90L182 70", 14), limb("M212 90L228 72", 13)]) + '<path d="M200 101h13" stroke="#86b7f0" stroke-width="4" stroke-linecap="round"/>')) + caption("666"),
    css: ".a{animation:a 3.4s ease-out 1}@keyframes a{0%{transform:translateY(-90px)}22%{transform:translateY(4px)}28%{transform:none}}.h{transform-origin:200px 120px;animation:h .42s ease-in-out 8}@keyframes h{50%{transform:rotate(16deg)}}",
  },
  game: {
    content: raise(SHADOW + body() + face("star", "open", { y: 19 }) + g("a", '<g transform="translate(120 176) scale(.86)"><path d="M-34-20H34Q52-20 56 4T44 26Q36 28 26 12H-26Q-36 28-44 26T-56 4T-34-20Z" fill="#33477a" stroke="#17264a" stroke-width="6" stroke-linejoin="round"/><path d="M-30-13H30" stroke="#6b84c4" stroke-width="4" stroke-linecap="round"/><path d="M-28-6v16M-36 2h16" stroke="#e6eefc" stroke-width="6" stroke-linecap="round"/><circle class="o" cx="24" cy="-3" r="5" fill="#ff6f7d"/><circle class="o n" cx="36" cy="4" r="5" fill="#ffd34d"/><circle class="o m" cx="24" cy="10" r="5" fill="#66d9a0"/></g>' + union([hand(73, 174, 12), hand(167, 174, 12)]))) + caption("上号"),
    css: ".a{transform-origin:120px 174px;animation:a .5s ease-in-out 7}@keyframes a{25%{transform:rotate(-7deg) translateY(-3px)}75%{transform:rotate(7deg) translateY(-3px)}}.o{animation:o .6s linear 6}.n{animation-delay:.2s}.m{animation-delay:.4s}@keyframes o{50%{opacity:.25}}",
  },
  coming: {
    content: raise('<ellipse cx="128" cy="214" rx="46" ry="6" fill="#081a3a" opacity=".22"/>' + g("l", '<path d="M6 96h34M0 130h30M10 164h26" stroke="#bfe0ff" stroke-width="7" stroke-linecap="round"/>') + g("p", puff(40, 204, 0.75)) + g("a", '<g transform="rotate(12 120 122)">' + union([[limb("M98 176L86 200", 26), "f"], [limb("M142 176L158 198", 26), "f w"], flake([78, 66, 66, 78, 80, 80])]) + crystal([0, 3, 4, 5]) + face("open", "open", { y: 14 }) + "</g>")) + caption("马上来", { size: 52 }),
    css: ".a{animation:a .32s ease-in-out 11}@keyframes a{50%{transform:translateY(-7px)}}.f{transform-origin:98px 172px;animation:f .32s linear 11}.w{transform-origin:142px 172px;animation-name:w}@keyframes f{50%{transform:rotate(-46deg)}}@keyframes w{50%{transform:rotate(46deg)}}.l{animation:l .4s linear 9}@keyframes l{0%{transform:translateX(26px);opacity:0}50%{opacity:1}100%{transform:translateX(-10px);opacity:.2}}.p{animation:p .64s ease-out 5}@keyframes p{0%{transform:translate(30px,4px);opacity:0}40%{opacity:1}100%{transform:translate(-14px,-6px);opacity:0}}",
  },
  mic: {
    content: raise(SHADOW + body({ tips: [70, 80, 80, 80, 80, 80], lines: [1, 2, 3, 4, 5] }) + face("open", "open", { y: 12 }) + union([limb("M186 140L176 178", 22)])
      + '<g transform="translate(146 156) rotate(-46)"><rect x="-8" y="10" width="16" height="50" rx="7" fill="#33477a" stroke="#17264a" stroke-width="5"/><circle r="18" fill="#c9d6ec" stroke="#17264a" stroke-width="5"/><path d="M-12-9L9 12M-4-15L15 4M12-9L-9 12M4-15L-15 4" stroke="#7f93b8" stroke-width="3" stroke-linecap="round"/><path d="M-15 11Q0 19 15 11" fill="none" stroke="#17264a" stroke-width="5"/></g>' + union([hand(177, 183, 14)])
      + `<g fill="none" stroke="#ffd34d" stroke-width="7" stroke-linecap="round"><path class="o" d="M32 72q-14 16-15 34"/><path class="o n" d="M14 56q-19 24-19 50"/><path class="o" d="M208 72q14 16 15 34"/><path class="o n" d="M226 56q19 24 19 50"/></g>`) + caption("开麦"),
    css: ".o{animation:o .8s ease-out 4}.n{animation-delay:.18s}@keyframes o{0%{opacity:0}50%,80%{opacity:1}100%{opacity:.3}}",
  },
  lag: {
    content: raise(SHADOW + g("a", body() + at(120, 124, both(stroke("M-8-8L8 8M8-8L-8 8", 6)) + at(0, 18, stroke("M-13 2l6.500-5l6.500 5l6.500-5l6.500 5", 5.500)) + BLUSH(0.35)) + '<rect x="30" y="38" width="180" height="172" rx="24" fill="#8fd0ff" opacity=".38"/><rect x="30" y="38" width="180" height="172" rx="24" fill="none" stroke="#d9f1ff" stroke-width="6"/><path d="M48 92V62q0-8 8-8h24M188 158v26q0 10-10 10h-12" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round"/><path d="M60 206v14l7-14M96 206v20l8-20M150 206v12l7-12M176 206v18l8-18" fill="#d9f1ff" stroke="#d9f1ff" stroke-width="4" stroke-linejoin="round"/>')
      + `<g class="w" fill="#ffd34d">${Array.from({ length: 8 }, (_, i) => `<circle transform="rotate(${i * 45} 202 44)" cx="202" cy="25" r="5" opacity="${round(1 - i * 0.11)}"/>`).join("")}</g>`) + caption("卡了"),
    css: ".a{animation:a .12s linear 6;animation-delay:.6s}@keyframes a{25%{transform:translateX(-2px)}75%{transform:translateX(2px)}}.w{transform-origin:202px 44px;animation:w 1s steps(8) 4 reverse}@keyframes w{to{transform:rotate(360deg)}}",
  },
  music: {
    content: SHADOW + g("a", body() + face("closed", "smile", { y: 14, blush: 0.9 }) + '<path d="M48 122C44 20 196 20 192 122" fill="none" stroke="#17264a" stroke-width="19" stroke-linecap="round"/><path d="M48 122C44 20 196 20 192 122" fill="none" stroke="#6a7cf0" stroke-width="9" stroke-linecap="round"/><g stroke="#17264a" stroke-width="6"><rect x="30" y="96" width="29" height="54" rx="14" fill="#6a7cf0"/><rect x="181" y="96" width="29" height="54" rx="14" fill="#6a7cf0"/></g><path d="M41 108v18M192 108v18" stroke="#c3cbff" stroke-width="5" stroke-linecap="round"/>') + g("n", note(26, 58, 0.72, "#ff7d9c", -10)) + g("n m", note(212, 46, 0.86, "#4f9bf5", 10)),
    css: `.a{${FEET};animation:a 1.1s ease-in-out 3}${SWAY}.n{animation:n 1.1s ease-in-out 3}.m{animation-delay:.3s}@keyframes n{0%{transform:translateY(18px);opacity:0}35%,80%{opacity:1}100%{transform:translateY(-8px)}}`,
  },
  melon: {
    content: raise(SHADOW + body() + at(120, 124, both('<g class="e"><ellipse rx="9" ry="11.500" fill="#1c3768"/><circle cx="4" cy="-4" r="3.400" fill="#fff"/></g>') + BLUSH(0.8)) + g("a", '<g transform="translate(120 172) rotate(-6)"><path d="M-58-22Q0 62 58-22Z" fill="#2f9e5b" stroke="#17693a" stroke-width="6" stroke-linejoin="round"/><path d="M-49-22Q0 47 49-22Z" fill="#dff5d0"/><path d="M-43-22Q0 37 43-22Z" fill="#ff5d6c"/><path d="M-58-22Q-40-22-33-22Q-28-10-19-22Q-13-10-4-22H58" fill="none" stroke="#17693a" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/><g fill="#3a1a2a"><ellipse cx="-14" cy="-6" rx="3" ry="4.500"/><ellipse cx="4" cy="4" rx="3" ry="4.500"/><ellipse cx="20" cy="-9" rx="3" ry="4.500"/><ellipse cx="2" cy="-12" rx="3" ry="4.500"/></g></g>' + union([hand(64, 164, 13), hand(176, 154, 13)]))) + caption("吃瓜"),
    css: ".a{animation:a .5s ease-in-out 7}@keyframes a{50%{transform:translateY(-9px)}}.e{animation:e 1.75s ease-in-out 2}@keyframes e{0%,40%,100%{transform:none}50%,90%{transform:translateX(-5px)}}",
  },
  fish: {
    content: raise(SHADOW + body() + face("half", "cat", { y: 12 }) + g("a", '<g transform="translate(114 178) rotate(-6)"><g class="k"><path d="M34 0L62-19Q56 0 62 19Z" fill="#ff9f45" stroke="#b4571a" stroke-width="5" stroke-linejoin="round"/></g><path d="M-52 0Q-28-28 8-22T42 0Q30 20 8 22T-52 0Z" fill="#ffb35c" stroke="#b4571a" stroke-width="6" stroke-linejoin="round"/><path d="M-8-21Q4-36 20-20" fill="#ff9f45" stroke="#b4571a" stroke-width="5" stroke-linejoin="round"/><path d="M-20-14Q-11 0-20 13M2-9q7 7 0 15M17-7q6 6 0 12" fill="none" stroke="#b4571a" stroke-width="4" stroke-linecap="round"/><circle cx="-33" cy="-5" r="4.500" fill="#3a1f10"/><circle cx="-34.500" cy="-6.500" r="1.500" fill="#fff"/></g>') + union([[limb("M188 140L143 154", 21), "h"]])) + caption("摸鱼"),
    css: ".h{transform-origin:188px 140px;animation:h .7s ease-in-out 5}@keyframes h{50%{transform:rotate(-7deg) translateX(-12px)}}.k{transform-origin:34px 0;animation:k .28s ease-in-out 12}@keyframes k{50%{transform:scaleX(.55)}}.a{animation:a .7s ease-in-out 5}@keyframes a{50%{transform:translateY(3px)}}",
  },
  fight: {
    content: raise(SHADOW + g("a", body({ tips: [66, 80, 80, 80, 80, 80], lines: [1, 2, 3], parts: [[limb("M182 136L204 92", 27) + hand(206, 82, 19), "h"]] }) + '<g class="z"><path d="M49 88Q30 82 16 92L30 98L18 110Q40 112 52 98Z" fill="#e8354d" stroke="#96182c" stroke-width="5" stroke-linejoin="round"/></g><path d="M51 93Q120 66 189 93" fill="none" stroke="#96182c" stroke-width="26"/><path d="M51 93Q120 66 189 93" fill="none" stroke="#f04a60" stroke-width="16"/><circle cx="120" cy="80" r="11" fill="#fff"/>' + at(120, 124, brow("M-37-18L-16-13") + brow("M37-18L16-13")) + face("open", "open", { y: 17 }))) + caption("加油"),
    css: `.a{${FEET};animation:a .6s ease-in-out 6}@keyframes a{50%{transform:scale(1.02,.97)}}.h{transform-origin:182px 138px;animation:h .6s ease-in-out 6}@keyframes h{50%{transform:rotate(-14deg) translateY(-9px)}}.z{transform-origin:50px 95px;animation:z .3s ease-in-out 12}@keyframes z{50%{transform:rotate(-12deg)}}`,
  },
  yay: {
    content: raise(SHADOW + g("a", body({ tips: [68, 80, 80, 68, 80, 80], lines: [1, 2, 4, 5], parts: [[limb("M184 130L212 84", 26), "h"], [limb("M56 130L28 84", 26), "h j"]] }) + face("happy", "laugh", { y: 11, blush: 0.9 })) + `<g class="c">${[[18, 44, "#ff6f91", 20], [58, 24, "#ffd34d", -30], [104, 36, "#66d9a0", 45], [146, 22, "#4f9bf5", 10], [186, 40, "#ff9f1c", -20], [224, 30, "#b28bff", 40], [8, 132, "#ffd34d", 60], [232, 134, "#ff6f91", 15]].map(([x, y, color, turn], i) => (i % 2 ? `<circle cx="${x}" cy="${y}" r="6" fill="${color}"/>` : `<rect x="${x - 7}" y="${y - 4}" width="14" height="8" rx="2" transform="rotate(${turn} ${x} ${y})" fill="${color}"/>`)).join("")}</g>`) + caption("好耶"),
    css: `.a{${FEET};animation:a .56s ease-in-out 6}${JUMP}.h{transform-origin:184px 130px;animation:h .28s ease-in-out 12}.j{transform-origin:56px 130px;animation-name:j}@keyframes h{50%{transform:rotate(12deg)}}@keyframes j{50%{transform:rotate(-12deg)}}.c{animation:c 1.7s ease-out 2}@keyframes c{0%{transform:translateY(-34px);opacity:0}25%{opacity:1}100%{transform:translateY(10px)}}`,
  },
  crack: {
    content: raise(SHADOW + ["l", "r"].map((side) => g(side, `<g clip-path="url(#${side}c)">${body()}${at(120, 124, both(stroke("M-9-9L9 9M9-9L-9 9", 6.500)) + at(0, 20, stroke("M-15 4q5-8 10 0t10 0t10 0")) + BLUSH(0.5))}</g><path d="${side === "l" ? "M120 34L108 66L126 92L106 122L128 152L110 180L122 212" : "M120 34L108 66L126 92L106 122L128 152L110 180L122 212"}" fill="none" stroke="${LINE}" stroke-width="6" stroke-linejoin="round" clip-path="url(#n)"/>`)).join("")) + caption("裂开"),
    extra: '<clipPath id="lc"><path d="M0 0H120V34L108 66L126 92L106 122L128 152L110 180L122 212V240H0Z"/></clipPath><clipPath id="rc"><path d="M240 0H120V34L108 66L126 92L106 122L128 152L110 180L122 212V240H240Z"/></clipPath><clipPath id="n"><path d="M0 52H240V198H0Z"/></clipPath>',
    css: ".l{animation:l 1.2s cubic-bezier(.3,1.5,.5,1) 3}.r{animation:r 1.2s cubic-bezier(.3,1.5,.5,1) 3}@keyframes l{0%,20%{transform:translateX(9px) rotate(0)}}@keyframes r{0%,20%{transform:translateX(-9px) rotate(0)}}",
    rest: ".l{transform:translate(-9px,1px) rotate(-5deg);transform-origin:110px 212px}.r{transform:translate(9px,1px) rotate(5deg);transform-origin:130px 212px}",
  },
  bye: {
    content: raise(SHADOW + body({ tips: [66, 80, 80, 80, 80, 80], lines: [1, 2, 3, 4, 5], parts: [[limb("M182 136L208 90", 27) + hand(210, 80, 18), "h"]] }) + face("happy", "open", { y: 14 }) + '<g class="o" fill="none" stroke="#ffd34d" stroke-width="6" stroke-linecap="round"><path d="M176 58q6-14 20-18M236 70q4 14-3 28"/></g>') + caption("拜拜"),
    css: ".h{transform-origin:184px 136px;animation:h .5s ease-in-out 7}@keyframes h{0%,100%{transform:rotate(-14deg)}50%{transform:rotate(16deg)}}.o{animation:o .5s linear 7}@keyframes o{50%{opacity:.2}}",
  },
  night: {
    content: raise(SHADOW + g("a", body() + face("closed", "small", { y: 16, blush: 0.9 }) + '<g stroke="#17264a" stroke-width="6" stroke-linejoin="round"><path d="M58 78Q68 26 122 22Q178 20 208 66Q214 84 204 96Q196 70 176 68Q172 60 182 78Q120 56 58 78Z" fill="#5b6ee0"/><path d="M52 82Q120 48 188 82L184 97Q120 65 56 97Z" fill="#eef5ff"/><circle cx="204" cy="100" r="13" fill="#eef5ff"/></g>' + spark(104, 44, 9) + spark(148, 42, 7)) + g("z", word("Z", 196, 58, 34, "#4f9bf5", 8)) + g("z y", word("z", 222, 34, 28, "#4f9bf5", 14))) + caption("晚安"),
    css: `.a{${FEET};animation:a 1.8s ease-in-out 2}@keyframes a{50%{transform:scale(1.03,.965)}}.z{animation:z 1.8s ease-in-out 2}.y{animation-delay:.4s}@keyframes z{0%{transform:translate(-14px,18px);opacity:0}45%,85%{opacity:1}}`,
  },
};

let total = 0;
for (const [name, sticker] of Object.entries(STICKERS)) total += picture(name, sticker);
console.log(`${Object.keys(STICKERS).length} stickers, ${Math.round(total / 1024)} KB`);
