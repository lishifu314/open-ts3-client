#!/usr/bin/env node
import { loadOrCreateIdentity } from "./identity.mjs";
import { HELP_TEXT, readOptions } from "./options.mjs";
import { listAudioInputs } from "./audio.mjs";
import { formatFullVoiceStats, startVoiceSession } from "./voice-client.mjs";
import {
  attachTextMessageLogger,
  connectTs3Client,
  createTs3Client,
  fetchSnapshot,
  formatChannels,
  formatClients,
  formatVoiceStats,
  runVoiceEcho,
  safeDisplay,
  sendChannelMessage,
  wait,
} from "./ts3-client.mjs";

async function main() {
  let options;
  try {
    options = readOptions(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`参数错误: ${safeDisplay(error?.message ?? error)}`);
    console.error("运行 npm start -- --help 查看用法。");
    return 2;
  }

  if (options.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  if (options.listAudio) {
    try {
      const listed = await listAudioInputs();
      console.log(`平台: ${listed.platform}`);
      if (listed.devices.length > 0) {
        console.log("录音设备（ffmpeg dshow audio）:");
        listed.devices.forEach((device, index) => console.log(`  [${index}] ${safeDisplay(device, 160)}`));
      } else {
        console.log(listed.note);
      }
      return 0;
    } catch (error) {
      console.error(`枚举录音设备失败: ${safeDisplay(error?.message ?? error)}`);
      return 1;
    }
  }

  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let client;
  let unsubscribeMessages = () => {};
  let echoTask;
  let voiceSession;
  let exitCode = 0;

  try {
    let identityInfo;
    try {
      identityInfo = loadOrCreateIdentity({
        identity: options.identity,
        identityFile: options.identityFile,
      });
    } catch (error) {
      throw new Error(`身份加载失败: ${safeDisplay(error?.message ?? error)}`);
    }

    const sourceLabel = {
      environment: "环境变量（不落盘）",
      file: "身份文件",
      generated: "新建身份文件",
    }[identityInfo.source];
    console.log(`身份: ${sourceLabel}${identityInfo.identityFile ? ` — ${safeDisplay(identityInfo.identityFile, 200)}` : ""}`);

    client = createTs3Client(identityInfo.identity, options);
    unsubscribeMessages = attachTextMessageLogger(client);

    console.log(`正在连接 ${safeDisplay(options.addr)}（超时 ${options.connectTimeoutMs} ms）...`);
    await connectTs3Client(client, options);
    console.log(`已连接: nickname=${safeDisplay(options.nickname)} clientID=${client.clientID} session=${client.session}`);

    const snapshot = await fetchSnapshot(client);
    console.log(formatChannels(snapshot.channels, snapshot.clients));
    console.log(formatClients(snapshot.clients));
    if (snapshot.source !== "query") {
      console.log(
        snapshot.source === "view"
          ? "提示: 当前身份缺少完整列表权限，以上来自连接实时视图（仅包含当前可见频道和客户端）。"
          : "提示: 当前身份仅拥有部分列表权限，缺失部分已用连接实时视图补齐。",
      );
    }

    if (options.message !== undefined) {
      await sendChannelMessage(client, options.message);
      console.log(`已发送频道文字消息: ${safeDisplay(options.message, 500)}`);
    }

    if (options.voice) {
      voiceSession = await startVoiceSession(client, {
        mic: options.mic,
        playback: options.playback,
        inputFormat: options.inputFormat,
        inputDevice: options.inputDevice,
        vadThreshold: options.vadThreshold,
        bitrateKbps: options.bitrateKbps,
        processing: options.processing,
        volume: options.volume,
        onLog: (message) => console.log(`[voice] ${safeDisplay(message, 500)}`),
        onError: (error) => console.error(`[voice] ${safeDisplay(error?.message ?? error, 500)}`),
      });
      const modeLabel = voiceSession.mode === "full-duplex"
        ? "全双工"
        : voiceSession.mode === "mic-only" ? "仅麦克风发送" : "仅扬声器播放";
      const inputLabel = voiceSession.capture ? `输入=${safeDisplay(voiceSession.capture.description, 100)}` : "输入=关闭";
      const outputLabel = voiceSession.playback ? `输出=ffplay(音量${voiceSession.volume})` : "输出=关闭";
      console.log(`完整语音已启用（${modeLabel}）: ${inputLabel}；${outputLabel}；VAD=${options.vadThreshold}，Opus=${options.bitrateKbps}kbps（${options.voiceQuality}），滤镜=${[options.processing.highpass && "高通", options.processing.denoise && "降噪", options.processing.agc && "AGC"].filter(Boolean).join("+") || "关"}`);
    }

    if (options.echoVoice) {
      echoTask = runVoiceEcho(client, {
        signal: controller.signal,
        log: (message) => console.log(`[voice] ${message}`),
      }).catch((error) => {
        if (!controller.signal.aborted) {
          exitCode = 1;
          console.error(`语音回显任务失败: ${safeDisplay(error?.message ?? error)}`);
          controller.abort();
        }
        return null;
      });
      console.log("语音回显已启用：只回显非本机、非耳语的非空语音帧。");
    }

    if (!controller.signal.aborted) {
      if (options.listenMs > 0) {
        console.log(`监听 ${options.listenMs} ms；按 Ctrl+C 可提前退出。`);
      } else {
        console.log("已进入监听，按 Ctrl+C 退出。");
      }
      await wait(options.listenMs, controller.signal);
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      exitCode = 1;
      console.error(`客户端运行失败: ${safeDisplay(error?.message ?? error)}`);
    }
  } finally {
    controller.abort();

    if (voiceSession) {
      try {
        await voiceSession.stop();
      } catch (error) {
        if (exitCode === 0) {
          exitCode = 1;
          console.error(`停止语音会话时出错: ${safeDisplay(error?.message ?? error)}`);
        }
      }
      console.log(`语音统计: ${formatFullVoiceStats(voiceSession.getStats())}`);
    }

    if (echoTask) {
      const stats = await echoTask;
      if (stats) console.log(`语音回显统计: ${formatVoiceStats(stats)}`);
    }

    unsubscribeMessages();

    if (client) {
      try {
        await client.disconnect({ reasonMessage: "open-ts3-client shutdown" });
      } catch (error) {
        if (exitCode === 0) {
          exitCode = 1;
          console.error(`断开连接时出错: ${safeDisplay(error?.message ?? error)}`);
        }
      }
    }

    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    console.log("已断开。");
  }

  return exitCode;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`未处理错误: ${safeDisplay(error?.message ?? error)}`);
    process.exitCode = 1;
  });
