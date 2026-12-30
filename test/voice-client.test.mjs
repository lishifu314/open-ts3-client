import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Application, Ctl, OpusEncoder } from "../src/opus/opus.mjs";

import { Codec } from "@honeybbq/teamspeak";
import {
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_SAMPLES,
  MAX_TS3_VOICE_FRAME_BYTES,
  OpusVoiceCodec,
  VoiceSession,
  formatFullVoiceStats,
  startVoiceSession,
} from "../src/index.mjs";
import { createManualClock } from "../src/jitter.mjs";

function sinePcm(samples = AUDIO_FRAME_SAMPLES, amplitude = 8000) {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * amplitude), i * 2);
  }
  return pcm;
}

class FakeClient extends EventEmitter {
  constructor({ status = "connected" } = {}) {
    super();
    this.status = status;
    this.clientID = 1;
    this.session = 7;
    this.voicePackets = [];
    this.commands = [];
  }

  on(event, listener) {
    super.on(event, listener);
    return () => this.off(event, listener);
  }

  send(command) {
    this.commands.push(command);
    return Promise.resolve();
  }

  sendVoice(data, codec) {
    this.voicePackets.push({ data: Buffer.from(data), codec });
    return true;
  }
}

function fakeAudioFactories() {
  const state = { capture: null, playback: null };
  return {
    state,
    createCapture: async (options) => {
      state.capture = {
        description: "fake-mic",
        options,
        started: false,
        stopped: false,
        async start() { this.started = true; },
        async stop() { this.stopped = true; },
        emit(pcm) { options.onFrame(pcm); },
        fail(message) { options.onError(new Error(message)); },
      };
      return state.capture;
    },
    createPlayback: (options) => {
      state.playback = {
        options,
        started: false,
        stopped: false,
        queued: [],
        cleared: 0,
        queuedBytes: 0,
        droppedChunks: 0,
        droppedBytes: 0,
        async start() { this.started = true; },
        async stop() { this.stopped = true; },
        enqueue(pcm) {
          this.queued.push(Buffer.from(pcm));
          this.queuedBytes += pcm.length;
        },
        clear() { this.queued = []; this.queuedBytes = 0; this.cleared += 1; },
      };
      return state.playback;
    },
  };
}

test("OpusVoiceCodec enforces frame size, TS3 packet limit, and supports independent decoders", () => {
  const codec = new OpusVoiceCodec({ bitrateKbps: 32 });
  assert.throws(() => codec.encode(Buffer.alloc(10)), /1920/);
  const packet = codec.encode(sinePcm());
  assert.ok(packet.length > 0 && packet.length <= MAX_TS3_VOICE_FRAME_BYTES);

  const decoder = codec.createDecoder();
  const decoded = decoder.decode(packet);
  assert.equal(decoded.length, AUDIO_FRAME_BYTES);
  decoder.delete();

  const second = codec.createDecoder();
  assert.equal(second.decode(packet).length, AUDIO_FRAME_BYTES);
  second.delete();

  codec.close();
  codec.close();
  assert.throws(() => codec.encode(sinePcm()), /已关闭/);
  assert.throws(() => codec.createDecoder(), /已关闭/);
});

test("full-duplex VoiceSession captures, encodes, VAD-gates, and ends speech", async () => {
  const client = new FakeClient();
  const audio = fakeAudioFactories();
  const errors = [];
  const session = await startVoiceSession(client, {
    vadHangoverMs: 0, // plain gate; hangover has its own test
    createCapture: audio.createCapture,
    createPlayback: audio.createPlayback,
    onError: (error) => errors.push(error),
  });

  assert.equal(session.mode, "full-duplex");
  assert.equal(audio.state.capture.started, true);
  assert.equal(audio.state.playback.started, true);
  assert.equal(audio.state.capture.options.platform, process.platform);
  assert.equal(client.commands.length, 1);
  assert.equal(client.commands[0].command, "clientupdate");

  audio.state.capture.emit(sinePcm());
  audio.state.capture.emit(sinePcm());
  audio.state.capture.emit(Buffer.alloc(AUDIO_FRAME_BYTES));
  audio.state.capture.emit(Buffer.alloc(AUDIO_FRAME_BYTES));

  const stats = session.getStats();
  assert.equal(stats.micFrames, 4);
  assert.equal(stats.txFrames, 2);
  assert.ok(stats.txBytes > 0);
  assert.equal(stats.vadSkipped, 2);
  assert.equal(stats.txEndOfSpeech, 1);
  assert.equal(client.voicePackets.length, 3);
  assert.equal(client.voicePackets[2].data.length, 0);
  assert.equal(client.voicePackets[2].codec, Codec.OpusVoice);
  assert.equal(errors.length, 0);

  await session.stop();
  assert.equal(audio.state.capture.stopped, true);
  assert.equal(audio.state.playback.stopped, true);
  assert.equal(session.getStats().txEndOfSpeech, 1, "stop does not duplicate an existing end marker");
  assert.equal(client.commands.at(-1).command, "clientupdate");
  assert.equal(client.listenerCount("voiceData"), 0);
  assert.equal(client.listenerCount("connected"), 0);
});

test("VoiceSession decodes remote Opus frames, skips self/empty/unsupported, and honors output mute", async () => {
  const client = new FakeClient();
  const audio = fakeAudioFactories();
  const clock = createManualClock();
  const session = await startVoiceSession(client, {
    mic: false,
    playback: true,
    playoutClock: clock,
    jitter: { minTargetFrames: 1 },
    createCapture: audio.createCapture,
    createPlayback: audio.createPlayback,
  });
  assert.equal(session.mode, "playback-only");
  assert.equal(clock.running, true);
  assert.equal(audio.state.capture, null);

  const remoteCodec = new OpusVoiceCodec();
  const remotePacket = remoteCodec.encode(sinePcm());
  // Every sender has its own u16 voice counter.
  const seqs = new Map();
  const remoteVoice = (data = remotePacket, clientID = 2) => ({
    session: 7,
    clientID,
    whisper: false,
    seq: (() => { const n = (seqs.get(clientID) ?? 0) + 1; seqs.set(clientID, n); return n; })(),
    receivedAt: performance.now(),
    codec: Codec.OpusVoice,
    data: new Uint8Array(data),
  });

  client.emit("voiceData", remoteVoice());
  assert.equal(audio.state.playback.queued.length, 0, "frames wait in the jitter buffer until the playout clock ticks");
  clock.tick(1);
  assert.equal(audio.state.playback.queued.length, 1);
  assert.equal(audio.state.playback.queued[0].length, AUDIO_FRAME_BYTES);
  assert.equal(session.getStats().rxDecoded, 1);

  client.emit("voiceData", remoteVoice(Buffer.alloc(0), 1));
  client.emit("voiceData", remoteVoice(Buffer.alloc(0)));
  client.emit("voiceData", { ...remoteVoice(), codec: Codec.SpeexNarrowband });
  clock.tick(3);
  assert.equal(audio.state.playback.queued.length, 1, "end of speech closes the stream without concealment");
  assert.equal(session.getStats().rxSelfSkipped, 1);
  assert.equal(session.getStats().rxSpeechEnds, 1);
  assert.equal(session.getStats().rxUnsupportedCodec, 1);

  await session.setOutputMuted(true);
  audio.state.playback.queued = [];
  client.emit("voiceData", remoteVoice());
  assert.equal(audio.state.playback.queued.length, 0);
  assert.equal(session.getStats().rxNoOutput, 1);
  assert.equal(audio.state.playback.cleared, 1);

  await session.setOutputMuted(false);
  client.emit("voiceData", remoteVoice());
  clock.tick(1);
  assert.equal(audio.state.playback.queued.length, 1);
  assert.equal(session.getStats().rxDecoded, 2);
  assert.equal(session.getStats().decoders, 1);

  const text = formatFullVoiceStats(session.getStats());
  assert.match(text, /语音模式=仅播放/);
  assert.match(text, /解码 2/);

  await session.stop();
  remoteCodec.close();
  assert.equal(clock.running, false, "stop() halts the playout clock");
  assert.equal(session.getStats().decoders, 0);
  assert.equal(client.listenerCount("voiceData"), 0);
});

test("VoiceSession input mute ends speech and suppresses further TX", async () => {
  const client = new FakeClient();
  const audio = fakeAudioFactories();
  const session = new VoiceSession(client, {
    mic: true,
    playback: false,
    createCapture: audio.createCapture,
  });
  await session.start();

  audio.state.capture.emit(sinePcm());
  await session.setInputMuted(true);
  audio.state.capture.emit(sinePcm());
  assert.equal(client.voicePackets.length, 2, "one packet plus one end marker");
  assert.equal(client.voicePackets[1].data.length, 0);
  assert.equal(session.getStats().txFrames, 1);

  await session.setInputMuted(false);
  audio.state.capture.emit(sinePcm());
  assert.equal(session.getStats().txFrames, 2);

  await session.stop();
});

test("VoiceSession rejects invalid construction and cleans up a failed start", async () => {
  assert.throws(() => new VoiceSession(null), /已连接/);
  assert.throws(() => new VoiceSession(new FakeClient(), { mic: false, playback: false }), /至少需要/);

  const client = new FakeClient();
  let stopped = false;
  const session = new VoiceSession(client, {
    mic: true,
    playback: false,
    createCapture: async () => ({
      description: "broken",
      async start() { throw new Error("capture boom"); },
      async stop() { stopped = true; },
    }),
  });
  await assert.rejects(() => session.start(), /capture boom/);
  assert.equal(stopped, true);
  assert.equal(client.listenerCount("voiceData"), 0);
});

test("VoiceSession mixes simultaneous speakers instead of queuing them back to back", async () => {
  const client = new FakeClient();
  const audio = fakeAudioFactories();
  const clock = createManualClock();
  const session = await startVoiceSession(client, {
    mic: false,
    playoutClock: clock,
    jitter: { minTargetFrames: 1 },
    createPlayback: audio.createPlayback,
  });
  const codec = new OpusVoiceCodec();
  const packet = codec.encode(sinePcm());
  const activity = [];
  session.onActivity = (a) => activity.push(a.clientID);
  for (const clientID of [2, 3]) {
    client.emit("voiceData", { session: 7, clientID, whisper: false, seq: 10, receivedAt: performance.now(), codec: Codec.OpusVoice, data: new Uint8Array(packet) });
  }
  clock.tick(1);
  assert.equal(audio.state.playback.queued.length, 1, "two speakers in the same 20 ms slot produce one mixed frame");
  assert.equal(audio.state.playback.queued[0].length, AUDIO_FRAME_BYTES);
  assert.deepEqual(activity.sort(), [2, 3]);
  const stats = session.getStats();
  assert.equal(stats.rxDecoded, 2);
  assert.equal(stats.decoders, 2);
  assert.equal(stats.bitrateKbps, 48);
  assert.match(formatFullVoiceStats(stats), /丢失 0/);
  await session.stop();
  codec.close();
});

test("OpusVoiceCodec sends 48 kbps unless told otherwise", () => {
  const codec = new OpusVoiceCodec();
  assert.equal(codec.bitsPerSecond, 48_000);
  codec.close();
});

test("VAD keeps quiet word endings, bridges short gaps, and sends the onset", async () => {
  const client = new FakeClient();
  const audio = fakeAudioFactories();
  const session = await startVoiceSession(client, {
    playback: false,
    vadHangoverMs: 100, // 5 frames
    createCapture: audio.createCapture,
  });
  const quiet = Buffer.alloc(AUDIO_FRAME_BYTES);
  const emit = (pcm, n) => { for (let i = 0; i < n; i += 1) audio.state.capture.emit(pcm); };
  const voice = () => client.voicePackets.filter((p) => p.data.length > 0).length;
  const ends = () => client.voicePackets.filter((p) => p.data.length === 0).length;

  emit(quiet, 10);
  assert.equal(client.voicePackets.length, 0, "silence is not sent");
  emit(sinePcm(), 1);
  assert.equal(voice(), 3, "two frames from before the onset plus the voiced one");
  emit(quiet, 4);
  emit(sinePcm(), 1);
  assert.equal(voice(), 8, "a short quiet gap is sent, not cut");
  assert.equal(ends(), 0);
  emit(quiet, 5);
  assert.equal(ends(), 0);
  emit(quiet, 10);
  assert.equal(voice(), 13);
  assert.equal(ends(), 1, "one end marker after the hangover");
  await session.setInputMuted(true);
  emit(sinePcm(), 3);
  assert.equal(voice(), 13, "nothing is sent while muted");
  await session.setInputMuted(false);
  emit(sinePcm(), 1);
  assert.equal(voice(), 14, "audio from the muted time is never sent as onset");
  await session.stop();
});

test("playbackChannels: 2 keeps left and right of a stereo Opus Music stream apart", async () => {
  const client = new FakeClient();
  const audio = fakeAudioFactories();
  const clock = createManualClock();
  const session = await startVoiceSession(client, {
    mic: false,
    playbackChannels: 2,
    playoutClock: clock,
    jitter: { minTargetFrames: 1 },
    createPlayback: audio.createPlayback,
  });
  const enc = new OpusEncoder(2, Application.AUDIO);
  enc.set(Ctl.BITRATE, 128000);
  for (let f = 0; f < 10; f += 1) {
    const pcm = Buffer.alloc(AUDIO_FRAME_BYTES * 2);
    // 440 Hz on the left only.
    for (let i = 0; i < 960; i += 1) pcm.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 440 * (f * 960 + i)) / 48000)), i * 4);
    client.emit("voiceData", { session: 1, clientID: 9, whisper: false, seq: f, codec: Codec.OpusMusic, data: enc.encode(pcm), receivedAt: performance.now() });
    clock.tick();
  }
  enc.delete();
  const last = audio.state.playback.queued.at(-1);
  assert.equal(last.length, AUDIO_FRAME_BYTES * 2);
  let l = 0; let r = 0;
  for (let i = 0; i < 960; i += 1) { l += last.readInt16LE(i * 4) ** 2; r += last.readInt16LE(i * 4 + 2) ** 2; }
  assert.ok(l > 100 * r, `left ${l} right ${r}`);
  await session.stop();
});
