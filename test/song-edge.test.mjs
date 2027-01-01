import test from "node:test";
import assert from "node:assert/strict";

import { left } from "../gui/ui/song-edge.js";

test("a name is gone before it is cut, a snowflake grows faint while it leaves", () => {
  assert.equal(left(200, 50), 1);
  assert.equal(left(0, 50), 0);
  assert.ok(left(17, 50) > 0.4 && left(17, 50) < 0.6);
  assert.equal(left(10, 320), 1);
  assert.equal(left(-144, 320), 0);
  assert.ok(left(-60, 320) > 0.5);
});
