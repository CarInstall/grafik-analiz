const test = require("node:test");
const assert = require("node:assert/strict");

const safety = require("../real-trading/execution-safety");

test("LONG seviyeleri tickSize değerine yuvarlanır", () => {
  const r = safety.roundLevelsToTick(
    "LONG",
    { stop: 98.501, tp1: 102.001, tp2: 102.501, tp3: 103.001 },
    0.01
  );
  assert.deepEqual(r, {
    stop: 98.51, tp1: 102.01, tp2: 102.51, tp3: 103.01
  });
});

test("SHORT seviyeleri tickSize değerine yuvarlanır", () => {
  const r = safety.roundLevelsToTick(
    "SHORT",
    { stop: 101.499, tp1: 97.999, tp2: 97.499, tp3: 96.999 },
    0.01
  );
  assert.deepEqual(r, {
    stop: 101.49, tp1: 97.99, tp2: 97.49, tp3: 96.99
  });
});

test("Geçersiz tickSize reddedilir", () => {
  assert.throws(() => safety.roundToTick(100, 0, true));
});

test("Geçersiz yön reddedilir", () => {
  assert.throws(() => safety.roundLevelsToTick("SIDEWAYS", {}, 0.01));
});

test("Gerçek dolum zararı bütçe içindeyse kabul edilir", () => {
  const r = safety.validateActualFillRisk({
    direction: "LONG",
    executedQty: 1,
    averagePrice: 100,
    stopPrice: 98.5,
    riskBudget: 1.6
  });
  assert.equal(r.ok, true);
  assert.equal(r.estimatedStopLoss, 1.5);
});

test("Gerçek dolum zararı bütçeyi aşarsa reddedilir", () => {
  const r = safety.validateActualFillRisk({
    direction: "LONG",
    executedQty: 1,
    averagePrice: 100,
    stopPrice: 98,
    riskBudget: 1.5
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "ACTUAL_FILL_RISK_LIMIT_EXCEEDED");
});

test("SHORT stop yönü doğrulanır", () => {
  const r = safety.validateActualFillRisk({
    direction: "SHORT",
    executedQty: 2,
    averagePrice: 100,
    stopPrice: 101,
    riskBudget: 2
  });
  assert.equal(r.ok, true);
  assert.equal(r.estimatedStopLoss, 2);
});

test("Acil kapatma yönü gerçek pozisyon işaretinden belirlenir", () => {
  assert.equal(safety.getEmergencyCloseSide(1), "SELL");
  assert.equal(safety.getEmergencyCloseSide(-1), "BUY");
  assert.throws(() => safety.getEmergencyCloseSide(0));
});
