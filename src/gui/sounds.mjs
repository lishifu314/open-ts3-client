// The sound board: short sounds that everybody in the channel hears. Some come
// with the program, some lie on this device, and a collection on the server is
// for everybody, as with the stickers: in the default channel, folder /sounds.
//
// The name of a file says everything a list has to show, so that nothing must
// be loaded for it: sound-<16 hex of the content>-<ms>-<sign>-<name>.opus. The
// sign, an emoji, is written as its code points: not every server keeps emoji
// in file names.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { decodeOgg, encodeOgg } from "../opus/ogg.mjs";
import { isNoFile, listFolder, makeFolder, moveFile, putFile, removeFile, usesS3 } from "./file-store.mjs";
import { homeOf, refused } from "./stickers.mjs";
import { emptyIfNone } from "./ts3-errors.mjs";

export const MAX_SECONDS = 15;
export const MAX_PCM_BYTES = MAX_SECONDS * 48_000 * 4 + 4000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_OWN = 200;
const FOLDER = "/sounds";
const BUILT_IN = new URL("../../gui/sounds/", import.meta.url);
const NAME = /^sound-([0-9a-f]{16})-(\d{2,5})-([0-9a-f_]{0,60})-([^/\\]{1,40})\.opus$/;
const KEPT = 8; // decoded sounds in memory, 2 MB each at most

/* ---------------- names ---------------- */

const cleanName = (name) => String(name ?? "").replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 20).trim() || "没名字";
const hexOf = (sign) => [...String(sign ?? "")].slice(0, 8).map((c) => c.codePointAt(0).toString(16)).join("_");
const signOf = (hex) => (hex ? hex.split("_").map((c) => { const n = Number.parseInt(c, 16); return n > 0x7f && n <= 0x10ffff ? String.fromCodePoint(n) : ""; }).join("") : "");

export const fileName = ({ hash, ms, sign, name }) => `sound-${hash}-${Math.min(99_999, Math.max(10, Math.round(ms)))}-${hexOf(sign)}-${cleanName(name)}.opus`;

/** { file, hash, ms, sign, name }, or null when it is no sound of ours. */
export function describe(file) {
  const m = NAME.exec(file);
  return m && { file, hash: m[1], ms: Number(m[2]), sign: signOf(m[3]), name: m[4] };
}

/* ---------------- loudness ---------------- */

/**
 * Everybody's sounds equally loud: the loudest 0.4 s decide, since a short bang
 * and a long tone seem as loud as their loudest moment. Peaks are rounded off.
 */
export function levelled(pcm, channels, { target = 0.16, ceiling = 0.89 } = {}) {
  const count = pcm.length >> 1;
  const block = Math.min(count, Math.round(48_000 * 0.4) * channels);
  if (!block) return pcm;
  // Deep tones count for less: the ear and small speakers hardly have them.
  const power = new Float64Array(count);
  const before = new Array(channels).fill(0);
  const deep = new Array(channels).fill(0);
  for (let i = 0; i < count; i += 1) {
    const c = i % channels;
    const v = pcm.readInt16LE(i * 2) / 32768;
    deep[c] = 0.984 * (deep[c] + v - before[c]); // from 120 Hz on
    before[c] = v;
    power[i] = deep[c] * deep[c];
  }
  let sum = 0;
  let loudest = 0;
  for (let i = 0; i < count; i += 1) {
    sum += power[i] - (i >= block ? power[i - block] : 0);
    if (i >= block - 1) loudest = Math.max(loudest, sum);
  }
  const level = Math.sqrt(loudest / block);
  if (level < 1e-4) throw new Error("这一段没有声音");
  const gain = Math.min(12, target / level);
  const knee = ceiling * 0.7;
  const out = Buffer.allocUnsafe(count * 2);
  for (let i = 0; i < count; i += 1) {
    let v = (pcm.readInt16LE(i * 2) / 32768) * gain;
    const a = Math.abs(v);
    if (a > knee) v = Math.sign(v) * (knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee)));
    out.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return out;
}

/** What the page cut out of a file, as a sound of ours: { file, data }. */
export function makeSound(pcm, channels, { sign, name }) {
  const samples = Math.floor(pcm.length / 2 / channels);
  if (samples < 48_000 * 0.05) throw new Error("太短了，至少要 0.05 秒");
  if (samples > 48_000 * (MAX_SECONDS + 0.05)) throw new Error(`太长了，最多 ${MAX_SECONDS} 秒`);
  const even = levelled(pcm.subarray(0, samples * 2 * channels), channels);
  // No click where it was cut.
  const fade = Math.min(samples >> 2, 240);
  for (let i = 0; i < fade; i += 1) for (let c = 0; c < channels; c += 1) for (const at of [(i * channels + c) * 2, ((samples - 1 - i) * channels + c) * 2]) even.writeInt16LE(Math.round((even.readInt16LE(at) * i) / fade), at);
  const data = encodeOgg(even, channels, { bitsPerSecond: channels === 2 ? 96_000 : 64_000 });
  const hash = createHash("sha256").update(even).digest("hex").slice(0, 16);
  return { file: fileName({ hash, ms: (samples / 48_000) * 1000, sign, name }), data };
}

/* ---------------- on this device ---------------- */

export class SoundBox {
  constructor(dir) {
    this.dir = dir;
  }

  /** Newest first. */
  list() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.map(describe).filter(Boolean).flatMap((sound) => {
      try { return [{ ...sound, ts: fs.statSync(path.join(this.dir, sound.file)).mtimeMs }]; } catch { return []; }
    }).sort((a, b) => b.ts - a.ts);
  }

  #path(file) {
    if (!describe(file)) throw new Error("没有这个音效");
    return path.join(this.dir, file);
  }

  read(file) {
    try { return fs.readFileSync(this.#path(file)); } catch { throw new Error("这个音效不在了"); }
  }

  add(file, data) {
    const have = this.list();
    const { hash } = describe(file);
    if (have.some((sound) => sound.hash === hash)) return { already: true };
    if (have.length >= MAX_OWN) throw new Error(`最多放 ${MAX_OWN} 个，先删掉几个`);
    fs.mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `${hash}.tmp`);
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, this.#path(file));
    return { already: false };
  }

  rename(file, to) { fs.renameSync(this.#path(file), this.#path(to)); }

  remove(file) { fs.rmSync(this.#path(file), { force: true }); }
}

/* ---------------- on the server ---------------- */

export async function serverSounds(c) {
  const client = c._connected();
  const files = await emptyIfNone(listFolder(client, homeOf(c), FOLDER).catch((error) => {
    if (isNoFile(error)) return []; // the folder comes with the first sound
    throw error;
  }));
  return files.filter((f) => !f.folder && f.size > 0 && f.size <= MAX_FILE_BYTES).map((f) => ({ ...describe(f.name), ts: f.ts ?? 0 })).filter((s) => s.file).sort((a, b) => b.ts - a.ts);
}

export async function shareSound(c, file, data) {
  const client = c._connected();
  const home = homeOf(c);
  const { hash } = describe(file);
  if ((await serverSounds(c).catch(() => [])).some((s) => s.hash === hash)) return { already: true };
  let noFolder = null;
  // Mostly it is there already; only a refusal explains the failure below.
  if (!usesS3(client)) await makeFolder(client, home, FOLDER).catch((error) => { if (refused(error)) noFolder = error; });
  try {
    await putFile(client, home, `${FOLDER}/${file}`, data, { size: data.length, overwrite: true });
  } catch (error) {
    throw noFolder ?? error;
  }
  return { already: false };
}

const known = (file) => { if (!describe(file)) throw new Error("没有这个音效"); return `${FOLDER}/${file}`; };
export const renameServerSound = (c, file, to) => moveFile(c._connected(), homeOf(c), known(file), known(to));
export const removeServerSound = (c, file) => removeFile(c._connected(), homeOf(c), known(file));

/* ---------------- reading and playing ---------------- */

/** The bytes of a sound. `from`: "built-in" | "mine" | "server". */
export async function readSound(c, from, file) {
  if (from === "built-in") {
    if (!/^[a-z]{2,20}$/.test(file)) throw new Error("没有这个音效");
    return fs.readFileSync(new URL(`${file}.opus`, BUILT_IN));
  }
  if (from === "mine") return c.sounds.read(file);
  if (from !== "server") throw new Error("没有这个音效");
  const { hash } = describe(file) ?? {};
  // Its name says what is in it, so it is fetched once and never again.
  return c.pictures.get(c._connected(), { channelID: Number(homeOf(c)), file: known(file), version: hash });
}

export class Player {
  #decoded = new Map();

  /** Plays it to the channel that we are in. */
  async play(c, from, file, gain) {
    if (!c.voice) throw new Error("先打开语音，才能放给大家听");
    const key = `${from}/${file}`;
    let pcm = this.#decoded.get(key);
    if (!pcm) {
      pcm = decodeOgg(await readSound(c, from, file), { maxSeconds: MAX_SECONDS + 1 });
      this.#decoded.set(key, pcm);
      if (this.#decoded.size > KEPT) this.#decoded.delete(this.#decoded.keys().next().value);
    }
    if (!c.voice) throw new Error("语音关掉了");
    await c.voice.playClip(gain === 1 ? pcm : quieter(pcm, gain), { onEnd: () => { if (c.sounding?.key === key) { c.sounding = null; c._scheduleBroadcast(0); } } });
    c.sounding = { key, ms: Math.round(pcm.length / 192), at: Date.now() };
    c._scheduleBroadcast(0);
  }
}

function quieter(pcm, gain) {
  const out = Buffer.allocUnsafe(pcm.length);
  for (let i = 0; i < pcm.length; i += 2) out.writeInt16LE(Math.round(pcm.readInt16LE(i) * gain), i);
  return out;
}
