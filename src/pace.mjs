// Keeps a client under the server's flood limit.
//
// TeamSpeak counts what every client sends. Past the limit it refuses each
// command with error 524 and does not run it, and refused commands count too.
// The library neither waits nor sends again, so a burst (joining a server, a
// screen share with its many network addresses) lost some of its commands.
// Here every command line takes its turn, and a refused one goes again after
// the wait that the server names. One pacer belongs to one client.
import { setTimeout as sleep } from "node:timers/promises";
import { floodWaitMs } from "@honeybbq/teamspeak";

const BURST = 16; // sent at once before pacing starts
const PER_SECOND = 8;
const MARGIN_MS = 150; // the server's wait is a floor: exactly then is too early

export function createPacer({ burst = BURST, perSecond = PER_SECOND, onFlood = () => {} } = {}) {
  let tokens = burst;
  let last = performance.now();
  let heldUntil = 0;
  let tail = Promise.resolve();

  async function takeTurn(signal) {
    for (;;) {
      signal.throwIfAborted();
      const now = performance.now();
      tokens = Math.min(burst, tokens + ((now - last) / 1000) * perSecond);
      last = now;
      const wait = Math.max(heldUntil - now, tokens < 1 ? ((1 - tokens) / perSecond) * 1000 : 0);
      if (wait <= 0) { tokens -= 1; return; }
      await sleep(Math.ceil(wait), undefined, { signal });
    }
  }

  return (next) => async (line, options) => {
    for (;;) {
      const turn = tail.then(() => takeTurn(options.signal));
      tail = turn.catch(() => {}); // one that gave up lets the next one go
      await turn;
      try {
        return await next(line, options);
      } catch (error) {
        const wait = floodWaitMs(error);
        if (wait === undefined) throw error;
        heldUntil = Math.max(heldUntil, performance.now() + wait + MARGIN_MS);
        tokens = 0;
        onFlood(wait);
      }
    }
  };
}
