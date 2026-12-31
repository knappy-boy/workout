const test = require("node:test");
const assert = require("node:assert/strict");
const motion = require("../chart-motion.js");

test("new chart scales preserve strength ranges and the existing breakdown hit area", () => {
  assert.deepEqual(motion.niceRange([990, 990]), {min: 950, max: 1025, step: 25});
  assert.equal(motion.hitTest([{x: 10, y: 20, width: 3, height: 40}], 18, 30), -1);
  assert.equal(motion.hitTest([{x: 10, y: 60, width: 3, height: 0}], 11, 60), -1);
  assert.deepEqual(motion.axisTicks([990, 990]).labels, ["960", "980", "1,000", "1,020"]);
});
