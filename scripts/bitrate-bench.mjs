// Offline Opus bitrate comparison for TeamSpeak voice.
//
//   node scripts/bitrate-bench.mjs <input-audio> [--rates 32,48,64] [--out <dir>]
//
// The input is converted by ffmpeg to 48 kHz mono s16le, cut into 20 ms frames,
// encoded with the same OpusVoiceCodec the client uses, decoded again and
// measured: bytes per frame, the largest frame (TeamSpeak drops frames over
// 484 bytes), effective bitrate and encode/decode time per frame. With --out,
// the decoded audio of every rate is written as WAV for listening tests.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AUDIO_FRAME_BYTES, AUDIO_SAMPLE_RATE, ffmpegPath } from "../src/audio.mjs";
import { MAX_TS3_VOICE_FRAME_BYTES, OpusVoiceCodec } from "../src/voice-client.mjs";

function parseArgs(argv) {
  const args = { input: null, rates: [32, 48, 64], out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--rates") args.rates = String(argv[++i]).split(",").map(Number).filter((n) => n > 0);
    else if (a === "--out") args.out = argv[++i];
    else if (!args.input) args.input = a;
  }
  return args;
}

function loadPcm(input) {
  const result = spawnSync(ffmpegPath(), [
    "-hide_banner", "-loglevel", "error", "-i", input,
    "-ac", "1", "-ar", String(AUDIO_SAMPLE_RATE), "-f", "s16le", "pipe:1",
  ], { maxBuffer: 1 << 30 });
  if (result.error) throw new Error(`无法运行 ffmpeg: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffmpeg 转码失败: ${result.stderr.toString("utf8").trim()}`);
  return result.stdout;
}

function wavHeader(dataBytes) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + dataBytes, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(AUDIO_SAMPLE_RATE, 24); h.writeUInt32LE(AUDIO_SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(dataBytes, 40);
  return h;
}

export function benchRate(pcm, bitrateKbps) {
  const codec = new OpusVoiceCodec({ bitrateKbps });
  const decoder = codec.createDecoder();
  const frames = Math.floor(pcm.length / AUDIO_FRAME_BYTES);
  const decoded = Buffer.alloc(frames * AUDIO_FRAME_BYTES);
  let bytes = 0;
  let maxBytes = 0;
  let oversize = 0;
  let encodeNs = 0n;
  let decodeNs = 0n;
  for (let i = 0; i < frames; i += 1) {
    const frame = pcm.subarray(i * AUDIO_FRAME_BYTES, (i + 1) * AUDIO_FRAME_BYTES);
    const t0 = process.hrtime.bigint();
    let packet;
    try {
      packet = codec.encode(frame);
    } catch {
      oversize += 1;
      continue;
    }
    const t1 = process.hrtime.bigint();
    const out = decoder.decode(packet);
    const t2 = process.hrtime.bigint();
    encodeNs += t1 - t0;
    decodeNs += t2 - t1;
    bytes += packet.length;
    maxBytes = Math.max(maxBytes, packet.length);
    out.copy(decoded, i * AUDIO_FRAME_BYTES);
  }
  decoder.delete();
  codec.close();
  const seconds = frames * 0.02;
  return {
    bitrateKbps,
    frames,
    avgBytes: bytes / Math.max(1, frames - oversize),
    maxBytes,
    oversize,
    effectiveKbps: (bytes * 8) / 1000 / seconds,
    encodeUsPerFrame: Number(encodeNs / 1000n) / Math.max(1, frames),
    decodeUsPerFrame: Number(decodeNs / 1000n) / Math.max(1, frames),
    decoded,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input) {
    console.error("用法: node scripts/bitrate-bench.mjs <音频文件> [--rates 32,48,64] [--out 目录]");
    process.exit(2);
  }
  const pcm = loadPcm(args.input);
  console.log(`输入: ${path.basename(args.input)}，${(pcm.length / 2 / AUDIO_SAMPLE_RATE).toFixed(2)} 秒，48 kHz 单声道`);
  console.log(`TeamSpeak 单帧上限 ${MAX_TS3_VOICE_FRAME_BYTES} 字节`);
  console.log("码率 | 平均字节/帧 | 最大字节/帧 | 超限帧 | 实际 kbps | 编码 µs/帧 | 解码 µs/帧");
  for (const rate of args.rates) {
    const r = benchRate(pcm, rate);
    console.log(`${String(rate).padStart(3)} kbps | ${r.avgBytes.toFixed(1).padStart(11)} | ${String(r.maxBytes).padStart(11)} | ${String(r.oversize).padStart(6)} | ${r.effectiveKbps.toFixed(1).padStart(9)} | ${r.encodeUsPerFrame.toFixed(0).padStart(10)} | ${r.decodeUsPerFrame.toFixed(0).padStart(10)}`);
    if (args.out) {
      fs.mkdirSync(args.out, { recursive: true });
      const file = path.join(args.out, `decoded-${rate}kbps.wav`);
      fs.writeFileSync(file, Buffer.concat([wavHeader(r.decoded.length), r.decoded]));
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
