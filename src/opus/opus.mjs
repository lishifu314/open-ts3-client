// libopus 1.6.1 as WebAssembly, with what other builds for JavaScript leave
// out: decoding a lost frame from the packet after it (in-band FEC), and the
// speech model that fills gaps ("deep PLC"). opus.wasm comes from build.sh.
import fs from "node:fs";

export const Application = Object.freeze({ VOIP: 2048, AUDIO: 2049 });
export const Signal = Object.freeze({ AUTO: -1000, VOICE: 3001, MUSIC: 3002 });
export const Ctl = Object.freeze({ BITRATE: 4002, COMPLEXITY: 4010, INBAND_FEC: 4012, PACKET_LOSS: 4014, VBR_CONSTRAINT: 4020, SIGNAL: 4024 });

const RATE = 48_000;
const MAX_FRAME = 5760; // 120 ms
export const MAX_PACKET_BYTES = 3828;
const ERRORS = { "-1": "参数不对", "-2": "缓冲太小", "-3": "内部错误", "-4": "不是 Opus 数据", "-5": "不支持", "-6": "状态不对", "-7": "内存不足" };

let lib = null;

function load() {
  if (lib) return lib;
  const module = new WebAssembly.Module(fs.readFileSync(new URL("./opus.wasm", import.meta.url)));
  lib = new WebAssembly.Instance(module, {}).exports;
  lib._initialize();
  return lib;
}

/** The library's memory; its buffer is another one after it has grown. */
const bytes = (at, length) => new Uint8Array(lib.memory.buffer, at, length);

function check(result, what) {
  if (result < 0) throw new Error(`${what}：${ERRORS[result] ?? result}`);
  return result;
}

export class OpusEncoder {
  constructor(channels, application) {
    load();
    this.channels = channels;
    this.handle = lib.ots3_encoder(RATE, channels, application);
    if (!this.handle) throw new Error("Opus 编码器创建失败");
  }

  set(ctl, value) { check(lib.ots3_encoder_ctl(this.handle, ctl, value), "Opus 编码设置"); }

  /** One frame of 16-bit samples as bytes; the packet has `max` bytes at most. */
  encode(pcm, max = MAX_PACKET_BYTES) {
    bytes(lib.ots3_pcm(), pcm.length).set(pcm);
    const length = check(lib.ots3_encode(this.handle, pcm.length / 2 / this.channels, max), "Opus 编码");
    return Buffer.from(bytes(lib.ots3_packet(), length));
  }

  delete() {
    if (this.handle) lib.ots3_encoder_free(this.handle);
    this.handle = 0;
  }
}

export class OpusDecoder {
  constructor(channels, { complexity = 0 } = {}) {
    load();
    this.channels = channels;
    this.handle = lib.ots3_decoder(RATE, channels);
    if (!this.handle) throw new Error("Opus 解码器创建失败");
    // From 5 on, gaps are filled by the speech model.
    if (complexity) check(lib.ots3_decoder_ctl(this.handle, Ctl.COMPLEXITY, complexity), "Opus 解码设置");
  }

  #run(packet, frame, fec) {
    if (packet) bytes(lib.ots3_packet(), packet.length).set(packet);
    const length = check(lib.ots3_decode(this.handle, packet?.length ?? 0, frame, fec), "Opus 解码");
    return Buffer.from(bytes(lib.ots3_pcm(), length * this.channels * 2));
  }

  decode(packet) { return this.#run(packet, MAX_FRAME, 0); }

  /** `frame` samples in place of a packet that got lost. */
  conceal(frame) { return this.#run(null, frame, 0); }

  /** The same, from the copy that the packet after it carries; conceals if that has none. */
  recover(following, frame) { return this.#run(following, frame, 1); }

  delete() {
    if (this.handle) lib.ots3_decoder_free(this.handle);
    this.handle = 0;
  }
}

/** Whether a packet carries a copy of the frame before it. */
export function hasFec(packet) {
  if (!packet?.length || packet.length > MAX_PACKET_BYTES) return false;
  load();
  bytes(lib.ots3_packet(), packet.length).set(packet);
  return lib.ots3_has_fec(packet.length) > 0;
}
