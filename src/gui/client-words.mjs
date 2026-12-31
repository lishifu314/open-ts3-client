// Which client someone uses, in words. TeamSpeak's own say "3.6.2 [Build: …]"
// and a system. Clients that are built on the open protocol, like ours, have no
// key to sign a real version and have to say "3.?.?" on Windows.

/** What our app writes into client_meta_data, with its version behind it. */
export const OUR_MARK = "open-ts3-client";

export function clientWords({ version = "", platform = "", metaData = "" }) {
  const ours = new RegExp(`^${OUR_MARK}/([\\w.-]{1,20})$`).exec(metaData);
  if (ours) return `TS3 语音 ${ours[1]}`;
  const plain = String(version).replace(/\s*\[.*$/, "");
  if (plain.includes("?")) return "第三方客户端";
  return [plain, platform].filter(Boolean).join("，");
}
