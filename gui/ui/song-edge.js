// Phones: the player scrolls away under the head of the page. A snowflake or a
// name that is cut in the middle looks broken, so each part grows faint before
// it gets there, and a page that was moved only a little slides back.
// By hand and not with a mask over all of it: see fade() in song-words.js.
const LITTLE = 96; // px
const REST_MS = 130;
const SOFT = 34; // px over which something low fades, above the edge

/** How much is left of a part that begins `top` px below the edge and is `height` px high. */
export function left(top, height) {
  const x = height > 130 ? 1 + Math.min(0, top) / (height * 0.45) : top / SOFT;
  return Math.max(0, Math.min(1, x));
}

/** `parts()`: what fades. */
export function softEdge(page, parts) {
  let timer = 0;
  let touched = false;
  const fade = () => {
    const edge = page.getBoundingClientRect().top;
    const still = page.scrollTop < 1;
    for (const part of parts()) {
      let value = "";
      if (!still) {
        const r = (part.querySelector(".crystal") ?? part).getBoundingClientRect(); // the snowflake is larger than the cover
        const x = left(r.top - edge, r.height);
        if (x < 1) value = x.toFixed(2);
      }
      if (part.style.opacity !== value) part.style.opacity = value;
      const gone = value === "0.00" ? "hidden" : "";
      if (part.style.visibility !== gone) part.style.visibility = gone;
    }
  };
  const rest = () => {
    clearTimeout(timer);
    if (!touched && page.scrollTop > 0 && page.scrollTop < LITTLE) page.scrollTo({ top: 0, behavior: "smooth" });
  };
  const wait = () => { clearTimeout(timer); timer = setTimeout(rest, REST_MS); };
  page.addEventListener("scroll", () => { fade(); wait(); }, { passive: true });
  for (const [type, on] of [["touchstart", true], ["touchend", false], ["touchcancel", false]]) page.addEventListener(type, (e) => { touched = on || e.touches.length > 0; if (!touched) wait(); }, { passive: true });
  return fade;
}
