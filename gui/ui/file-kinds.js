// What can be done with a file, by its name, and the words in it.
const WORDS = /\.(txt|md|log|nfo|csv|tsv|json|xml|ya?ml|ini|conf|cfg|toml|properties|srt|lrc|ass|vtt|js|mjs|ts|py|java|kt|c|cc|cpp|h|hpp|cs|go|rs|rb|php|lua|sh|bat|cmd|ps1|sql|html?|css|gradle)$/i;
const CODE = /\.(log|nfo|csv|tsv|json|xml|ya?ml|ini|conf|cfg|toml|properties|js|mjs|ts|py|java|kt|c|cc|cpp|h|hpp|cs|go|rs|rb|php|lua|sh|bat|cmd|ps1|sql|html?|css|gradle)$/i;
const INSTALLER = /\.(apk|apks|xapk|apkm|exe|msi)$/i;

/** "words", "installer" or "other". */
export const kindOf = (name) => (WORDS.test(name) ? "words" : INSTALLER.test(name) ? "installer" : "other");

/** The text in these bytes, or null when they are no text. Files from Windows are often GBK. */
export function readWords(data) {
  const [a, b, c] = data;
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(data);
  if (data.subarray(0, 4096).includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(a === 0xef && b === 0xbb && c === 0xbf ? data.subarray(3) : data); } catch { /* an older encoding */ }
  try { return new TextDecoder("gb18030").decode(data); } catch { return new TextDecoder("utf-8").decode(data); }
}

/** Shown with letters of one width. */
export const isCode = (name) => CODE.test(name);
