import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generateIdentitySync, parseIdentity } from "@honeybbq/teamspeak/client";
import { loadOrCreateIdentity } from "../src/identity.mjs";

test("identity is generated once, persisted, and loaded with the same public key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-ts3-client-test-"));
  try {
    const file = path.join(dir, "nested", "identity.txt");
    const first = loadOrCreateIdentity({
      identityFile: file,
      createIdentity: () => generateIdentitySync(1),
    });
    assert.equal(first.source, "generated");
    assert.equal(first.identityFile, file);
    assert.ok(fs.existsSync(file));

    const second = loadOrCreateIdentity({ identityFile: file });
    assert.equal(second.source, "file");
    assert.equal(second.identity.export(), first.identity.export());
    assert.equal(second.identity.uid("sha1"), first.identity.uid("sha1"));
    assert.equal(second.identity.securityLevel(), first.identity.securityLevel());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TEAMSPEAK_IDENTITY takes precedence and does not create the identity file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-ts3-client-test-"));
  try {
    const envIdentity = generateIdentitySync(1);
    const file = path.join(dir, "unused.txt");
    const loaded = loadOrCreateIdentity({ identity: envIdentity.export(), identityFile: file });
    assert.equal(loaded.source, "environment");
    assert.equal(loaded.identityFile, undefined);
    assert.equal(loaded.identity.export(), envIdentity.export());
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid stored identity raises an error without echoing secret text", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-ts3-client-test-"));
  try {
    const file = path.join(dir, "identity.txt");
    fs.writeFileSync(file, "not-a-real-secret-identity", "utf8");
    assert.throws(() => loadOrCreateIdentity({ identityFile: file }), (error) => {
      assert.match(error.message, /Identity file is invalid/);
      assert.doesNotMatch(error.message, /not-a-real-secret-identity/);
      return true;
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("exported identity parses with the SDK parser", () => {
  const identity = generateIdentitySync(1);
  const parsed = parseIdentity(identity.export());
  assert.equal(parsed.export(), identity.export());
});
