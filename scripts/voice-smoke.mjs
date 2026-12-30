#!/usr/bin/env node
/**
 * End-to-end full-voice smoke over a real TeamSpeak 3 server.
 *
 * Each client runs the production VoiceSession (real Opus codec, VAD and TS3
 * voice transport), while microphone and speaker backends are replaced with
 * deterministic in-memory audio devices. This preserves the complete network
 * and codec path without recording from, or making noise on, real hardware.
 */
import { generateIdentitySync } from "@honeybbq/teamspeak/client";
import {
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_SAMPLES,
  connectTs3Client,
  createTs3Client,
  pcmRms,
  startVoiceSession,
  wait,
} from "../src/index.mjs";

const addr = process.env.TEAMSPEAK_ADDR || "127.0.0.1:9987";
const SEND_FRAMES = 8;
const TIMEOUT_MS = 15_000;

function options(nickname) {
  return {
    addr,
    nickname,
    serverPassword: undefined,
    defaultChannel: undefined,
    channelPassword: undefined,
    noReconnect: true,
    verbose: false,
    connectTimeoutMs: 20_000,
  };
}

function sinePcm(samples = AUDIO_FRAME_SAMPLES, amplitude = 9000, frequency = 440) {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / 48_000) * amplitude), i * 2);
  }
  return pcm;
}

function fakeAudio(label, logs) {
  const state = { capture: null, playback: null };
  return {
    state,
    createCapture: async (captureOptions) => {
      state.capture = {
        description: `${label}-fake-mic`,
        options: captureOptions,
        started: false,
        stopped: false,
        async start() { this.started = true; },
        async stop() { this.stopped = true; },
        emit(pcm) { captureOptions.onFrame(pcm); },
      };
      return state.capture;
    },
    createPlayback: (playbackOptions) => {
      state.playback = {
        options: playbackOptions,
        started: false,
        stopped: false,
        queued: [],
        queuedBytes: 0,
        droppedChunks: 0,
        droppedBytes: 0,
        async start() { this.started = true; },
        async stop() { this.stopped = true; },
        enqueue(pcm) {
          this.queued.push(Buffer.from(pcm));
          this.queuedBytes += pcm.length;
          if (this.queued.length === 1) logs.push(`${label} first PCM frame queued (${pcm.length} bytes)`);
        },
        clear() { this.queued = []; this.queuedBytes = 0; },
      };
      return state.playback;
    },
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms} ms）`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitFor(predicate, ms, label) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(20);
  }
  throw new Error(`${label} 超时（${ms} ms）`);
}

async function sendWave(capture, frameCount) {
  const tone = sinePcm();
  for (let i = 0; i < frameCount; i += 1) {
    capture.emit(tone);
    await wait(25);
  }
  capture.emit(Buffer.alloc(AUDIO_FRAME_BYTES));
  await wait(25);
}

async function main() {
  const alice = createTs3Client(generateIdentitySync(8), options("open-ts3-voice-alice"));
  const bob = createTs3Client(generateIdentitySync(8), options("open-ts3-voice-bob"));
  const logs = [];
  const errors = [];
  const aliceAudio = fakeAudio("alice", logs);
  const bobAudio = fakeAudio("bob", logs);
  let aliceSession;
  let bobSession;
  let exitCode = 0;

  try {
    console.log(`[voice-smoke] 目标服务器: ${addr}`);
    await Promise.all([
      connectTs3Client(alice, { connectTimeoutMs: 20_000 }),
      connectTs3Client(bob, { connectTimeoutMs: 20_000 }),
    ]);
    if (alice.channelID !== bob.channelID) throw new Error("两个客户端不在同一频道");
    console.log(`[voice-smoke] PASS connect alice=${alice.clientID} bob=${bob.clientID} cid=${alice.channelID}`);

    const common = {
      onError: (error) => errors.push(error),
      onLog: (message) => logs.push(message),
    };
    aliceSession = await startVoiceSession(alice, {
      ...common,
      createCapture: aliceAudio.createCapture,
      createPlayback: aliceAudio.createPlayback,
    });
    bobSession = await startVoiceSession(bob, {
      ...common,
      createCapture: bobAudio.createCapture,
      createPlayback: bobAudio.createPlayback,
    });
    console.log(`[voice-smoke] PASS sessions started: alice=${aliceSession.mode}, bob=${bobSession.mode}`);

    // Direction 1: alice microphone -> Opus -> TS3 -> bob decoder -> bob playback.
    await sendWave(aliceAudio.state.capture, SEND_FRAMES);
    await withTimeout(
      waitFor(() => bobAudio.state.playback.queued.length >= 5, TIMEOUT_MS, "alice -> bob 播放队列"),
      TIMEOUT_MS,
      "alice -> bob 完整语音",
    );
    const bobPcm = Buffer.concat(bobAudio.state.playback.queued);
    const bobRms = pcmRms(bobPcm);
    if (bobPcm.length < AUDIO_FRAME_BYTES || bobRms < 1000) {
      throw new Error(`alice -> bob 解码音频无效: bytes=${bobPcm.length}, rms=${bobRms.toFixed(1)}`);
    }
    console.log(
      `[voice-smoke] PASS alice -> bob: rx=${bobSession.getStats().rxDecoded} frames, PCM=${bobPcm.length} bytes, rms=${bobRms.toFixed(1)}`,
    );

    // Direction 2: bob microphone -> Opus -> TS3 -> alice decoder -> alice playback.
    bobAudio.state.playback.queued = [];
    await sendWave(bobAudio.state.capture, SEND_FRAMES);
    await withTimeout(
      waitFor(() => aliceAudio.state.playback.queued.length >= 5, TIMEOUT_MS, "bob -> alice 播放队列"),
      TIMEOUT_MS,
      "bob -> alice 完整语音",
    );
    const alicePcm = Buffer.concat(aliceAudio.state.playback.queued);
    const aliceRms = pcmRms(alicePcm);
    if (alicePcm.length < AUDIO_FRAME_BYTES || aliceRms < 1000) {
      throw new Error(`bob -> alice 解码音频无效: bytes=${alicePcm.length}, rms=${aliceRms.toFixed(1)}`);
    }
    console.log(
      `[voice-smoke] PASS bob -> alice: rx=${aliceSession.getStats().rxDecoded} frames, PCM=${alicePcm.length} bytes, rms=${aliceRms.toFixed(1)}`,
    );

    if (errors.length > 0) throw new Error(`音频会话报告错误: ${errors[0]?.message ?? errors[0]}`);
    const aStats = aliceSession.getStats();
    const bStats = bobSession.getStats();
    for (const [name, stats] of [["alice", aStats], ["bob", bStats]]) {
      if (stats.txFrames < 5 || stats.txEndOfSpeech < 1 || stats.rxDecoded < 5) {
        throw new Error(`${name} 语音统计不完整: ${JSON.stringify(stats)}`);
      }
      if (stats.txErrors > 0 || stats.rxErrors > 0 || stats.backendErrors > 0) {
        throw new Error(`${name} 语音统计含错误: ${JSON.stringify(stats)}`);
      }
      console.log(
        `[voice-smoke] PASS ${name} stats: tx=${stats.txFrames} eos=${stats.txEndOfSpeech} rx=${stats.rxDecoded} decoders=${stats.decoders}`,
      );
    }
    console.log("[voice-smoke] RESULT: PASS (双向 Opus 编解码 + VAD + 真实 TS3 服务器中继 + 播放队列)");
  } catch (error) {
    exitCode = 1;
    console.error(`[voice-smoke] RESULT: FAIL — ${error?.message ?? error}`);
    if (logs.length) console.error(`[voice-smoke] audio log tail: ${logs.slice(-5).join(" | ")}`);
    if (errors.length) console.error(`[voice-smoke] audio errors: ${errors.map((e) => e?.message ?? e).join(" | ")}`);
  } finally {
    await Promise.allSettled([aliceSession?.stop(), bobSession?.stop()]);
    const settled = await Promise.allSettled([
      alice.disconnect({ reasonMessage: "voice smoke shutdown" }),
      bob.disconnect({ reasonMessage: "voice smoke shutdown" }),
    ]);
    if (settled.some((result) => result.status === "rejected")) {
      console.error("[voice-smoke] disconnect warning");
    } else {
      console.log("[voice-smoke] PASS cleanup: both clients disconnected");
    }
  }

  return exitCode;
}

main().then((code) => {
  process.exitCode = code;
});
