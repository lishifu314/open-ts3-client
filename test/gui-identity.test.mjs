import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { resolveIdentityFile } from "../src/gui/controller.mjs";

test("GUI identity file uses the default path when the field is blank", () => {
  const home = path.join("C:", "Users", "tester");
  assert.equal(resolveIdentityFile("", home), path.join(home, ".open-ts3-client", "identity.txt"));
  assert.equal(resolveIdentityFile("   ", home), path.join(home, ".open-ts3-client", "identity.txt"));
});

test("GUI identity file expands a tilde path and resolves relative paths", () => {
  const home = path.join("C:", "Users", "tester");
  assert.equal(resolveIdentityFile("~/.open-ts3-client/identity.txt", home), path.join(home, ".open-ts3-client", "identity.txt"));
  assert.equal(resolveIdentityFile("~\\identities\\tree.txt", home), path.join(home, "identities", "tree.txt"));
  assert.equal(resolveIdentityFile("relative-identity.txt", home), path.resolve("relative-identity.txt"));
});
