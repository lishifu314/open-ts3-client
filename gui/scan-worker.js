// Looks for a QR code in a picture, away from the page: it takes some milliseconds each time.
importScripts("vendor/jsqr.js");
onmessage = ({ data: { data, width, height, hard } }) => {
  const found = jsQR(new Uint8ClampedArray(data), width, height, { inversionAttempts: hard ? "attemptBoth" : "dontInvert" });
  postMessage(found?.data ?? "");
};
