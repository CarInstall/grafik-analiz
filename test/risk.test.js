const { test } = require("node:test");
const assert = require("node:assert/strict");
const { calculateLevels } = require("../real-trading/risk.js");

test("LONG seviyeleri doğru hesaplanır", () => {
  const r = calculateLevels("LONG", 100);
  assert.equal(r.stop, 98.5);
  assert.equal(r.tp1, 102);
  assert.ok(Math.abs(r.tp2 - 102.5) < 1e-10);
  assert.equal(r.tp3, 103);
});

test("SHORT seviyeleri doğru hesaplanır", () => {
  const r = calculateLevels("SHORT", 100);
  assert.ok(Math.abs(r.stop - 101.5) < 1e-10);
  assert.equal(r.tp1, 98);
  assert.equal(r.tp2, 97.5);
  assert.equal(r.tp3, 97);
});

test("Geçersiz yön reddedilir", () => {
  assert.throws(() => calculateLevels("SIDEWAYS", 100));
});

test("Sıfır giriş fiyatı reddedilir", () => {
  assert.throws(() => calculateLevels("LONG", 0));
});
