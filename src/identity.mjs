import fs from "node:fs";
import path from "node:path";
import { generateIdentitySync, parseIdentity } from "@honeybbq/teamspeak/client";

const DEFAULT_SECURITY_LEVEL = 8;

function writePrivateFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tempPath, `${content}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    fs.renameSync(tempPath, filePath);
    // Best effort on platforms where chmod is not meaningful (for example Windows).
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  } finally {
    try { fs.unlinkSync(tempPath); } catch { /* already renamed or never created */ }
  }
}

/**
 * Load an identity from TEAMSPEAK_IDENTITY (in memory), then from the identity
 * file. If neither exists, generate a level-8 identity and write it as a
 * private file. The exported identity is secret and is never returned in logs.
 *
 * @returns {{ identity: import("@honeybbq/teamspeak/client").Identity, source: "environment" | "file" | "generated", identityFile: string | undefined }}
 */
export function loadOrCreateIdentity({
  identity,
  identityFile,
  securityLevel = DEFAULT_SECURITY_LEVEL,
  createIdentity = () => generateIdentitySync(securityLevel),
} = {}) {
  if (typeof identity === "string" && identity.trim() !== "") {
    let parsed;
    try {
      parsed = parseIdentity(identity.trim());
    } catch {
      throw new Error("TEAMSPEAK_IDENTITY is not a valid exported TeamSpeak identity");
    }
    return { identity: parsed, source: "environment", identityFile: undefined };
  }

  if (typeof identityFile !== "string" || identityFile.trim() === "") {
    throw new Error("An identity file path is required when TEAMSPEAK_IDENTITY is unset");
  }

  if (fs.existsSync(identityFile)) {
    let stored;
    try {
      stored = fs.readFileSync(identityFile, "utf8").trim();
    } catch {
      throw new Error(`Cannot read identity file: ${identityFile}`);
    }
    if (stored === "") throw new Error(`Identity file is empty: ${identityFile}`);
    let parsed;
    try {
      parsed = parseIdentity(stored);
    } catch {
      throw new Error(`Identity file is invalid: ${identityFile}`);
    }
    return { identity: parsed, source: "file", identityFile };
  }

  const generated = createIdentity();
  writePrivateFile(identityFile, generated.export());
  return { identity: generated, source: "generated", identityFile };
}
