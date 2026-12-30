// Stickers: our own pictures on this device, and the ones that everybody on a
// server shares.
//
// A sticker in a message is a link to a channel file, so that the official
// clients can open it too. The files lie in the default channel: it is always
// there and never has a password. `/stickers` is the shared collection,
// `/stickers/sent` holds what people sent from their own. A file is named after
// its content, so each is uploaded once and never means anything else.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import { findFile, imageType, isNoFile, listFolder, makeFolder, pictureType, putFile, removeFile, usesS3 } from "./file-store.mjs";
import { emptyIfNone } from "./ts3-errors.mjs";

export const MAX_STICKER_BYTES = 2 * 1024 * 1024;
const MAX_STICKERS = 400;
export const SHARED = "/stickers";
export const SENT = "/stickers/sent";

const ENDINGS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const OWN_FILE = /^([0-9a-f]{32})\.(png|jpg|gif|webp)$/;

/** The stickers on this device: one file each, the folder is the list. */
export class StickerBox {
  constructor(dir) {
    this.dir = dir;
  }

  /** Newest first: { id, name, size, ts }. */
  list() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.flatMap((name) => {
      const id = OWN_FILE.exec(name)?.[1];
      if (!id) return [];
      try {
        const stat = fs.statSync(path.join(this.dir, name));
        return [{ id, name, size: stat.size, ts: stat.mtimeMs }];
      } catch { return []; }
    }).sort((a, b) => b.ts - a.ts);
  }

  find(id) {
    const entry = this.list().find((item) => item.id === id);
    if (!entry) throw new Error("这个表情不在了");
    return entry;
  }

  read(id) {
    const { name } = this.find(id);
    return { name, data: fs.readFileSync(path.join(this.dir, name)), type: pictureType(name) };
  }

  /** The same picture again only moves to the front. */
  add(data) {
    const { id, name } = nameOf(data);
    const have = this.list();
    if (have.some((item) => item.id === id)) {
      this.toFront(id);
      return { id, already: true };
    }
    if (have.length >= MAX_STICKERS) throw new Error(`最多放 ${MAX_STICKERS} 个，先删掉几个`);
    fs.mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `${name}.tmp`);
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, path.join(this.dir, name));
    return { id, already: false };
  }

  toFront(id) {
    const list = this.list();
    const at = new Date(Math.max(Date.now(), Math.ceil(list[0]?.ts ?? 0) + 1));
    fs.utimesSync(path.join(this.dir, this.find(id).name), at, at);
  }

  remove(id) {
    fs.rmSync(path.join(this.dir, this.find(id).name), { force: true });
  }
}

function nameOf(data) {
  const ending = ENDINGS[imageType(data)];
  if (!ending) throw new Error("表情要用 PNG、JPG、GIF 或 WebP 图片");
  if (data.length > MAX_STICKER_BYTES) throw new Error("图片太大了，表情要小于 2 MB");
  const id = createHash("sha256").update(data).digest("hex").slice(0, 32);
  return { id, name: `${id}.${ending}` };
}

/** Where the stickers and the sounds of this server are. */
export const homeOf = (c) => BigInt(c.snapshot.channels.find((channel) => channel.isDefault)?.id ?? c.client.channelID);

export const refused = (error) => error instanceof ServerError && [ErrorCode.PermissionsClientInsufficient, ErrorCode.FileInvalidPermissions].includes(error.code);

async function upload(client, channelID, folder, name, data) {
  let noFolder = null;
  if (!usesS3(client)) {
    for (const part of [SHARED, SENT]) {
      if (!folder.startsWith(part)) continue;
      // Mostly it is there already; only a refusal explains the failure below.
      await makeFolder(client, channelID, part).catch((error) => { if (refused(error)) noFolder = error; });
    }
  }
  try {
    await putFile(client, channelID, `${folder}/${name}`, data, { size: data.length, overwrite: true });
  } catch (error) {
    throw noFolder ?? error;
  }
}

/**
 * Make sure that a sticker of ours is on the server, and say where. It is
 * looked for once per connection: `c.placed` remembers.
 */
export async function placeSticker(c, id) {
  const client = c._connected();
  const { name, data } = c.stickers.read(id);
  const file = `sticker-${name}`;
  const home = homeOf(c);
  const known = c.placed.get(file);
  if (known) return known;
  // Who may not look may still be allowed to upload.
  const there = await findFile(client, home, [`${SHARED}/${file}`, `${SENT}/${file}`]).catch(() => null);
  let at = there && { channelID: Number(home), folder: path.posix.dirname(there) };
  if (!at) {
    try {
      await upload(client, home, SENT, file, data);
      at = { channelID: Number(home), folder: SENT };
    } catch (error) {
      if (!refused(error) || home === client.channelID) throw error;
      // Not allowed there: then where our other pictures go, the files of this channel.
      const { channelID } = client;
      await putFile(client, channelID, `/${file}`, data, { size: data.length, overwrite: true, password: c.channelPasswords.get(Number(channelID)) || undefined });
      at = { channelID: Number(channelID), folder: "/" };
    }
  }
  const place = { ...at, name: file, size: data.length };
  c.placed.set(file, place);
  return place;
}

/** The shared collection, newest first. */
export async function sharedStickers(c) {
  const client = c._connected();
  const home = homeOf(c);
  const files = await emptyIfNone(listFolder(client, home, SHARED).catch((error) => {
    if (isNoFile(error)) return []; // the folder comes with the first sticker
    throw error;
  }));
  return {
    channelID: Number(home),
    folder: SHARED,
    files: files.filter((f) => !f.folder && pictureType(f.name) && f.size > 0 && f.size <= MAX_STICKER_BYTES).map(({ name, size, ts }) => ({ name, size, ts })).sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)),
  };
}

export async function shareSticker(c, data) {
  const client = c._connected();
  const file = `sticker-${nameOf(data).name}`;
  const home = homeOf(c);
  if (await findFile(client, home, [`${SHARED}/${file}`]).catch(() => null)) return { name: file, already: true };
  await upload(client, home, SHARED, file, data);
  c.placed.set(file, { channelID: Number(home), folder: SHARED, name: file, size: data.length });
  return { name: file, already: false };
}

export async function unshareSticker(c, name) {
  await removeFile(c._connected(), homeOf(c), `${SHARED}/${name}`);
  c.placed.delete(name);
}
