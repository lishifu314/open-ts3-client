// Choose, crop and upload an avatar.
import { S, act, byTouch, clientById, h, ic, selfId } from "./core.js";
import { ask, attempt, openDialog, slider, toast } from "./overlay.js";

const VIEW = 320; // size of the crop square on screen, CSS px
const OUT = 300; // TeamSpeak shows avatars at up to 300 px

const megabyte = 1024 * 1024;
/** What the server accepts: -1 is no limit, 0 or unknown means its usual 200 000 bytes. */
function sizeLimit() {
  const own = S.state.permissions?.i_client_max_avatar_filesize;
  if (own === -1) return megabyte;
  return own > 0 ? Math.min(own, megabyte) : 200_000;
}

function pick(capture) {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept: "image/*", hidden: true, ...(capture ? { capture: "user" } : {}) });
    input.addEventListener("change", () => { input.remove(); resolve(input.files[0] ?? null); });
    input.addEventListener("cancel", () => { input.remove(); resolve(null); });
    (document.querySelector("dialog[open]") ?? document.body).append(input);
    input.click();
  });
}

const toBlob = (canvas, type, quality) => new Promise((resolve) => { canvas.toBlob(resolve, type, quality); });

export async function openAvatar() {
  const me = clientById(selfId());
  let image = null; // ImageBitmap
  let scale = 1; // over the size that just covers the square
  let turn = 0;
  let x = 0; // centre offset in view px
  let y = 0;
  let result = null;
  let serial = 0;

  const canvas = h("canvas", { width: VIEW * 2, height: VIEW * 2, class: "crop-canvas", tabindex: "0", "aria-label": "拖动图片调整位置，方向键也可以" });
  const empty = h("button", { class: "crop-empty", onclick: () => choose() }, ic("image", 40), "选一张图片");
  const stage = h("div", { class: "crop" }, canvas, h("span", { class: "crop-ring" }), empty);
  const zoom = slider({ min: 100, max: 400, value: 100, label: "缩放", oninput: (v) => { scale = v / 100; update(); } });
  const previews = [56, 40, 28].map((s) => h("canvas", { width: s * 2, height: s * 2, style: `width:${s}px;height:${s}px` }));
  const note = h("p", { class: "hint center" }, byTouch() ? "" : "也可以把图片拖进来");
  const controls = h("div", { class: "crop-controls glass" }, ic("image", 18), zoom, ic("image", 26), h("button", { class: "round flat", "aria-label": "旋转", title: "旋转", onclick: () => { turn = (turn + 1) % 4; update(); } }, ic("arrow-clockwise", 22)));

  function draw(target, size) {
    const g = target.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.clearRect(0, 0, size, size);
    const [w, hgt] = turn % 2 ? [image.height, image.width] : [image.width, image.height];
    const k = (size / Math.min(w, hgt)) * scale;
    // Never show an edge: the picture always covers the square.
    const roomX = (w * k - size) / 2;
    const roomY = (hgt * k - size) / 2;
    x = Math.max(-1, Math.min(1, x));
    y = Math.max(-1, Math.min(1, y));
    g.save();
    g.translate(size / 2 + x * roomX, size / 2 + y * roomY);
    g.rotate((turn * Math.PI) / 2);
    g.scale(k, k);
    g.drawImage(image, -image.width / 2, -image.height / 2);
    g.restore();
    return { roomX, roomY };
  }

  let room = { roomX: 0, roomY: 0 };
  function update() {
    if (!image) return;
    const { roomX, roomY } = draw(canvas, VIEW * 2);
    room = { roomX: roomX / 2, roomY: roomY / 2 };
    for (const p of previews) draw(p, p.width);
    encode();
  }

  /** Smaller and smaller until the server takes it. */
  let encodeTimer = null;
  function encode() {
    clearTimeout(encodeTimer);
    result = null;
    dialog.refreshOk();
    const mine = ++serial;
    encodeTimer = setTimeout(async () => {
      const limit = sizeLimit();
      const out = h("canvas", { width: OUT, height: OUT });
      const g = out.getContext("2d");
      g.fillStyle = "#101a2a"; // JPEG has no transparency
      g.fillRect(0, 0, OUT, OUT);
      const layer = h("canvas", { width: OUT, height: OUT });
      draw(layer, OUT);
      g.drawImage(layer, 0, 0);
      let blob = null;
      for (const quality of [0.92, 0.85, 0.75, 0.6, 0.45, 0.3]) {
        blob = await toBlob(out, "image/jpeg", quality);
        if (!blob || blob.size <= limit) break;
      }
      if (mine !== serial) return;
      result = blob && blob.size <= limit ? blob : null;
      const kb = (n) => `${Math.max(1, Math.round(n / 1000))} KB`;
      note.textContent = result ? `已压到 ${kb(result.size)}，服务器最多收 ${kb(limit)}` : "这张图压不到服务器要求的大小，换一张";
      dialog.refreshOk();
    }, 160);
  }

  async function load(file) {
    if (!file) return;
    try {
      image = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      dialog.setError("这个文件不是能打开的图片");
      return;
    }
    dialog.setError("");
    scale = 1; turn = 0; x = 0; y = 0;
    zoom.set(100);
    zoom.input.value = 100;
    stage.classList.add("ready");
    dialog.node.classList.add("has-image");
    update();
  }
  const choose = async (capture = false) => load(await pick(capture));

  stage.addEventListener("pointerdown", (e) => {
    if (!image) return;
    let last = [e.clientX, e.clientY];
    canvas.setPointerCapture(e.pointerId);
    const move = (m) => {
      if (room.roomX > 0) x += (m.clientX - last[0]) / room.roomX;
      if (room.roomY > 0) y += (m.clientY - last[1]) / room.roomY;
      last = [m.clientX, m.clientY];
      update();
    };
    const up = () => { canvas.removeEventListener("pointermove", move); canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointercancel", up); };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
  });
  canvas.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[e.key];
    if (!step) return;
    e.preventDefault();
    x += step[0];
    y += step[1];
    update();
  });
  stage.addEventListener("wheel", (e) => {
    if (!image) return;
    e.preventDefault();
    scale = Math.max(1, Math.min(4, scale * (e.deltaY < 0 ? 1.08 : 1 / 1.08)));
    zoom.input.value = scale * 100;
    zoom.input.dispatchEvent(new Event("input"));
  }, { passive: false });
  stage.addEventListener("dragover", (e) => e.preventDefault());
  stage.addEventListener("drop", (e) => { e.preventDefault(); load(e.dataTransfer.files[0]); });

  const source = (icon, text, run, tone = "") => h("button", { class: `big-action glass ${tone}`, onclick: run }, ic(icon, 24), text);
  const dialog = openDialog({
    title: "换头像", width: 420, cls: "avatar-dialog",
    body: [stage, controls,
      h("div", { class: "card preview-row" }, h("span", {}, "别人看到的样子"), previews),
      h("div", { class: "big-actions" }, source("images", "选图片", () => choose()),
        document.body.dataset.platform === "android" ? source("camera", "拍照", () => choose(true)) : null,
        me?.avatar ? source("trash", "移除", async () => {
          if (!await ask({ title: "移除头像？", text: "别人会看到你名字的第一个字。", ok: "移除", danger: true })) return;
          if (await attempt(() => act("avatar-remove"), "头像移除了")()) dialog.close();
        }, "bad") : null),
      note],
    ok: {
      text: "使用",
      disabled: () => !result,
      run: async () => {
        const res = await fetch("/api/avatar", { method: "POST", headers: { "Content-Type": result.type }, body: result });
        const data = await res.json().catch(() => ({}));
        if (!data.ok) throw new Error(data.error || "上传失败");
        toast("头像换好了", { icon: "check:bold" });
      },
    },
  });
}
