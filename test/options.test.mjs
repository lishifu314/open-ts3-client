import assert from "node:assert/strict";
import test from "node:test";
import { readOptions } from "../src/options.mjs";

test("readOptions merges environment defaults with CLI flags", () => {
  const options = readOptions(
    [
      "--addr", "ts.example.test:9987",
      "--nickname=alice",
      "--message", "hello world",
      "--echo-voice",
      "--listen-ms=2500",
      "--connect-timeout-ms", "9000",
    ],
    { TEAMSPEAK_SERVER_PASSWORD: "env-secret", TEAMSPEAK_IDENTITY_FILE: "relative/identity.txt" },
  );

  assert.equal(options.addr, "ts.example.test:9987");
  assert.equal(options.nickname, "alice");
  assert.equal(options.serverPassword, "env-secret");
  assert.equal(options.message, "hello world");
  assert.equal(options.echoVoice, true);
  assert.equal(options.listenMs, 2500);
  assert.equal(options.connectTimeoutMs, 9000);
  assert.equal(options.verbose, false);
  assert.match(options.identityFile, /relative[\\/]identity\.txt$/);
});

test("readOptions prefers CLI values over the environment", () => {
  const options = readOptions(
    ["--server-password", "cli-secret", "--no-reconnect", "--identity-file", "cli.id"],
    { TEAMSPEAK_SERVER_PASSWORD: "env-secret", TEAMSPEAK_NO_RECONNECT: "0" },
  );
  assert.equal(options.serverPassword, "cli-secret");
  assert.equal(options.noReconnect, true);
});

test("readOptions supports boolean =false and -h", () => {
  const options = readOptions(["--echo-voice=false", "--verbose=true", "-h"], {});
  assert.equal(options.echoVoice, false);
  assert.equal(options.verbose, true);
  assert.equal(options.help, true);
});

test("readOptions rejects bad numbers, bare flags, and unknown options", () => {
  assert.throws(() => readOptions(["--listen-ms", "-1"], {}), /integer/);
  assert.throws(() => readOptions(["--message"], {}), /requires a value/);
  assert.throws(() => readOptions(["--does-not-exist"], {}), /Unknown option/);
  assert.throws(() => readOptions(["--connect-timeout-ms", "50"], {}), /\[100, 600000\]/);
  assert.throws(() => readOptions(["positional"], {}), /Unexpected argument/);
});

test("readOptions maps --quality presets, lets --bitrate override, and toggles capture filters", () => {
  const def = readOptions([], {});
  assert.equal(def.voiceQuality, "standard");
  assert.equal(def.bitrateKbps, 48);
  assert.deepEqual(def.processing, { highpass: true, denoise: true, agc: false });

  assert.equal(readOptions(["--quality", "economy"], {}).bitrateKbps, 24);
  assert.equal(readOptions(["--quality=clear"], {}).bitrateKbps, 64);
  const custom = readOptions(["--quality", "clear", "--bitrate", "40"], {});
  assert.equal(custom.voiceQuality, "custom");
  assert.equal(custom.bitrateKbps, 40);
  assert.throws(() => readOptions(["--quality", "ultra"], {}), /economy, standard, clear/);
  assert.throws(() => readOptions(["--bitrate", "128"], {}), /\[6, 96\]/);

  const filters = readOptions(["--no-highpass", "--no-denoise", "--agc"], {});
  assert.deepEqual(filters.processing, { highpass: false, denoise: false, agc: true });
});
