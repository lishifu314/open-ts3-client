// Channel files and avatars, wherever the server keeps them.
//
// TeamSpeak 3, and most TeamSpeak 6 servers, move files over their own TCP port
// ("classic"). A TeamSpeak 6 server may name the extension "s3" instead: then
// the files are in a storage bucket, reached with HTTPS addresses that the
// server signs. The two stores do not see each other.
import path from "node:path";
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import * as classic from "@honeybbq/teamspeak/file/classic";
import * as s3 from "@honeybbq/teamspeak/file/s3";

export const usesS3 = (client) => Boolean(client?.serverCapabilities?.extensions?.includes("s3"));

const inFolder = (folder) => (folder === "/" ? "/" : `${folder}/`);
const byName = (a, b) => b.folder - a.folder || a.name.localeCompare(b.name);
const time = (date) => (date instanceof Date ? date.getTime() : null);
const isMissing = (error) => error instanceof s3.S3TransferError && error.status === 404;
/** Neither the file nor its folder: servers answer differently. */
export const isNoFile = (error) => error instanceof ServerError && [ErrorCode.FileNotFound, ErrorCode.FileInvalidPath, ErrorCode.FileInvalidName, ErrorCode.FileIOError].includes(error.code);

/** S3 has no folders, only paths: show one level of them as folders. */
export function folderView(entries, folder) {
  const prefix = inFolder(folder);
  const files = [];
  const folders = new Map();
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const rest = entry.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const name = rest.slice(0, slash);
      folders.set(name, Math.max(folders.get(name) ?? 0, time(entry.modifiedAt) ?? 0));
    } else if (rest) files.push({ name: rest, size: Number(entry.size), ts: time(entry.modifiedAt), folder: false });
  }
  return [...[...folders].map(([name, ts]) => ({ name, size: 0, ts: ts || null, folder: true })), ...files].sort(byName);
}

export async function listFolder(client, channelID, folder, options = {}) {
  if (usesS3(client)) return folderView(await s3.listS3Files(client, channelID, options), folder);
  const rows = await classic.listFiles(client, channelID, folder, options);
  return rows.map((f) => ({ name: f.name, size: Number(f.size), ts: time(f.modifiedAt), folder: f.isDirectory })).sort(byName);
}

/** The paths of a file, or of everything in a folder. */
async function s3Paths(client, channelID, file, options) {
  const entries = await s3.listS3Files(client, channelID, options);
  const inside = entries.map((entry) => entry.path).filter((name) => name.startsWith(inFolder(file)));
  return inside.length ? inside : [file];
}

export async function removeFile(client, channelID, file, options = {}) {
  if (!usesS3(client)) return classic.deleteFile(client, channelID, file, options);
  return s3.deleteS3File(client, channelID, await s3Paths(client, channelID, file, options), options);
}

export async function moveFile(client, channelID, from, to, options = {}) {
  if (!usesS3(client)) return classic.renameFile(client, channelID, from, to, options);
  const entries = await s3.listS3Files(client, channelID, options);
  if (entries.some((entry) => entry.path === to || entry.path.startsWith(inFolder(to)))) throw new Error("已经有同名文件");
  const paths = entries.map((entry) => entry.path).filter((name) => name.startsWith(inFolder(from)));
  if (!paths.length) return s3.renameS3File(client, channelID, from, to, options);
  return s3.renameS3Files(client, channelID, paths.map((oldPath) => ({ oldPath, newPath: `${to}${oldPath.slice(from.length)}` })), options);
}

/** Nothing to send for S3: a folder is there once a file is in it. */
export async function makeFolder(client, channelID, folder, options = {}) {
  if (usesS3(client)) return { later: true };
  await classic.createDirectory(client, channelID, folder, options);
  return {};
}

/** `source` gives exactly `size` bytes. Refuses to replace a file unless `overwrite`. */
export async function putFile(client, channelID, file, source, { size, overwrite = false, signal, ...options }) {
  if (!usesS3(client)) return classic.uploadFile(client, channelID, file, source, { ...options, size, overwrite, signal });
  if (!overwrite) {
    // The storage replaces without asking, so look first. Who may not list may still upload.
    const entries = await s3.listS3Files(client, channelID, options).catch(() => []);
    if (entries.some((entry) => entry.path === file)) throw new Error("已经有同名文件");
  }
  return s3.uploadS3File(client, channelID, file, source, { ...options, size, signal });
}

/**
 * Send a file into `dest`. `onInfo({ size })` comes before the first byte; the
 * size is null when the server does not say.
 */
export async function getFile(client, channelID, file, { dest, onInfo, signal, ...options }) {
  if (usesS3(client)) {
    const entries = await s3.listS3Files(client, channelID, options).catch(() => null);
    const entry = entries?.find((item) => item.path === file);
    if (entry || !entries) {
      try {
        const info = await s3.initS3FileDownload(client, channelID, file, options);
        onInfo?.({ size: entry ? Number(entry.size) : null });
        return await s3.downloadS3FileData(info, dest, { signal });
      } catch (error) {
        if (entry || !isMissing(error)) throw error;
      }
    }
    // Older clients still upload the classic way on such a server.
  }
  const info = await classic.getFileInfo(client, channelID, file, options);
  onInfo?.({ size: Number(info.size) });
  return classic.downloadFile(client, channelID, file, { ...options, signal, dest });
}

/** The first of these files that is there, or null. */
export async function findFile(client, channelID, files, options = {}) {
  if (usesS3(client)) {
    const there = new Set((await s3.listS3Files(client, channelID, options)).map((entry) => entry.path));
    return files.find((file) => there.has(file)) ?? null;
  }
  for (const file of files) {
    try {
      await classic.getFileInfo(client, channelID, file, options);
      return file;
    } catch (error) {
      if (!isNoFile(error)) throw error;
    }
  }
  return null;
}

/**
 * A small file as a Buffer. Who has a link knows the file is there, so it is
 * asked for right away: one command. `maxSize` holds whatever the server says.
 */
export async function takeFile(client, channelID, file, { signal, maxSize, ...options }) {
  const parts = [];
  let size = 0;
  const dest = new WritableStream({
    write(part) {
      size += part.length;
      if (size > maxSize) throw new Error("文件太大了");
      parts.push(Buffer.from(part));
    },
  });
  if (usesS3(client)) {
    try {
      await s3.downloadS3FileData(await s3.initS3FileDownload(client, channelID, file, options), dest, { signal });
      return Buffer.concat(parts);
    } catch (error) {
      if (!isMissing(error)) throw error; // else: older clients upload the classic way on such a server
    }
  }
  await classic.downloadFile(client, channelID, file, { ...options, signal, dest });
  return Buffer.concat(parts);
}

/* ---------------- avatars ---------------- */

export async function putAvatar(client, data) {
  if (!usesS3(client)) return classic.uploadAvatar(client, data);
  const hash = await s3.uploadS3Avatar(client, data);
  // TeamSpeak 3 clients look for it in the other store.
  await classic.uploadAvatar(client, data).catch(() => {});
  return hash;
}

export async function takeAvatar(client, uid, { maxSize }) {
  if (usesS3(client)) {
    const data = await s3.downloadS3Avatar(client, uid, { maxSize }).catch(() => undefined);
    if (data) return data;
  }
  return classic.downloadAvatar(client, uid, { maxSize });
}

export async function dropAvatar(client) {
  if (usesS3(client)) await s3.removeS3Avatar(client);
  try {
    await classic.removeAvatar(client);
  } catch (error) {
    if (!usesS3(client)) throw error;
  }
}

/* ---------------- pictures ---------------- */

const PICTURES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

/** What the bytes are, for the few picture formats that are shown. */
export function imageType(data) {
  if (!data || data.length < 12) return null;
  const head = Buffer.from(data.buffer, data.byteOffset, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** The type to show a picture as, or null. Never SVG: it can hold scripts. */
export const pictureType = (file) => PICTURES[path.posix.extname(file).toLowerCase()] ?? null;
