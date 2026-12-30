// Opus sound in an Ogg file (RFC 7845), as far as the sound board needs it:
// every browser and player opens such a file, and it is small.
import { Application, Ctl, OpusDecoder, OpusEncoder, Signal } from "./opus.mjs";

const RATE = 48_000;
const FRAME = 960; // 20 ms
const PRE_SKIP = 312; // what the encoder is late by
const PER_PAGE = 50;

const CRC = new Uint32Array(256).map((_, i) => {
  let r = i << 24;
  for (let bit = 0; bit < 8; bit += 1) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});

function crc(data) {
  let r = 0;
  for (const byte of data) r = ((r << 8) ^ CRC[((r >>> 24) ^ byte) & 255]) >>> 0;
  return r;
}

function page({ type, granule, serial, number, packets }) {
  const lacing = packets.flatMap((p) => [...new Array(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const head = Buffer.alloc(27 + lacing.length);
  head.write("OggS", 0, "latin1");
  head[5] = type;
  head.writeBigInt64LE(BigInt(granule), 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt32LE(number, 18);
  head[26] = lacing.length;
  head.set(lacing, 27);
  const out = Buffer.concat([head, ...packets]);
  out.writeUInt32LE(crc(out), 22);
  return out;
}

/** 16-bit samples at 48 kHz, interleaved when there are two channels, to a file. */
export function encodeOgg(pcm, channels, { bitsPerSecond = channels * 48_000 } = {}) {
  const encoder = new OpusEncoder(channels, Application.AUDIO);
  const packets = [];
  const samples = Math.floor(pcm.length / 2 / channels);
  try {
    encoder.set(Ctl.BITRATE, bitsPerSecond);
    encoder.set(Ctl.SIGNAL, Signal.MUSIC);
    encoder.set(Ctl.COMPLEXITY, 10);
    const size = FRAME * 2 * channels;
    for (let at = 0; at < samples + PRE_SKIP; at += FRAME) {
      const frame = Buffer.alloc(size);
      frame.set(pcm.subarray(at * 2 * channels, (at + FRAME) * 2 * channels));
      packets.push(encoder.encode(frame, 1200));
    }
  } finally { encoder.delete(); }
  const head = Buffer.alloc(19);
  head.write("OpusHead", 0, "latin1");
  head[8] = 1;
  head[9] = channels;
  head.writeUInt16LE(PRE_SKIP, 10);
  head.writeUInt32LE(RATE, 12);
  const vendor = Buffer.from("open-ts3-client");
  const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
  tags.write("OpusTags", 0, "latin1");
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  const serial = 0x4f545333;
  const out = [page({ type: 2, granule: 0, serial, number: 0, packets: [head] }), page({ type: 0, granule: 0, serial, number: 1, packets: [tags] })];
  for (let i = 0; i < packets.length; i += PER_PAGE) {
    const last = i + PER_PAGE >= packets.length;
    out.push(page({ type: last ? 4 : 0, granule: last ? PRE_SKIP + samples : (i + PER_PAGE) * FRAME, serial, number: out.length, packets: packets.slice(i, i + PER_PAGE) }));
  }
  return Buffer.concat(out);
}

/** The packets of the first stream in a file, and where its sound ends. */
function read(data) {
  const packets = [];
  let part = [];
  let end = 0;
  let serial = null;
  for (let at = 0; at + 27 <= data.length;) {
    if (data.toString("latin1", at, at + 4) !== "OggS") throw new Error("不是 Ogg 文件");
    const count = data[at + 26];
    const lacing = data.subarray(at + 27, at + 27 + count);
    let body = at + 27 + count;
    const mine = serial === null || serial === data.readUInt32LE(at + 14);
    serial ??= data.readUInt32LE(at + 14);
    for (const size of lacing) {
      if (mine) part.push(data.subarray(body, body + size));
      body += size;
      if (mine && size < 255) { packets.push(Buffer.concat(part)); part = []; }
    }
    if (body > data.length) throw new Error("文件不完整");
    if (mine) end = Math.max(end, Number(data.readBigInt64LE(at + 6)));
    at = body;
  }
  return { packets, end };
}

/** A file to 16-bit samples at 48 kHz in stereo. Longer than `maxSeconds` is an error. */
export function decodeOgg(data, { maxSeconds = 60 } = {}) {
  const { packets, end } = read(data);
  const head = packets[0];
  if (!head || head.length < 19 || head.toString("latin1", 0, 8) !== "OpusHead") throw new Error("不是 Opus 声音");
  const skip = head.readUInt16LE(10);
  if (end - skip > maxSeconds * RATE) throw new Error("声音太长了");
  const decoder = new OpusDecoder(2);
  const out = [];
  let samples = 0;
  try {
    for (const packet of packets.slice(2)) {
      const pcm = decoder.decode(packet);
      out.push(pcm);
      samples += pcm.length / 4;
      if (samples > (maxSeconds + 1) * RATE) throw new Error("声音太长了");
    }
  } finally { decoder.delete(); }
  const all = Buffer.concat(out);
  return all.subarray(skip * 4, end ? Math.min(all.length, end * 4) : all.length);
}
