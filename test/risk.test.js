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

const { calculateTakeProfitQuantities } = require("../real-trading/risk.js");

const testSymbolInfo = {
  filters: [
    { filterType: "PRICE_FILTER", tickSize: "0.01" },
    { filterType: "LOT_SIZE", stepSize: "0.01", minQty: "0.01" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.01", minQty: "0.01" },
    { filterType: "MIN_NOTIONAL", notional: "5" }
  ]
};

test("TP miktarları pozisyonu yüzde 40/30/30 dağıtır", () => {
  const r = calculateTakeProfitQuantities(1, testSymbolInfo);
  assert.equal(r.ok, true);
  assert.equal(r.tp1, 0.4);
  assert.equal(r.tp2, 0.3);
  assert.equal(r.tp3, 0.3);
  assert.equal(r.total, 1);
});

test("Minimum altındaki TP miktarları reddedilir", () => {
  const r = calculateTakeProfitQuantities(0.02, testSymbolInfo);
  assert.equal(r.ok, false);
});

const { calculateTradePlan } = require("../real-trading/risk.js");

const riskPlanSymbol = {
  symbol: "BTCUSDT",
  filters: [
    { filterType: "PRICE_FILTER", tickSize: "0.01" },
    { filterType: "LOT_SIZE", stepSize: "0.0001", minQty: "0.0001" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.0001", minQty: "0.0001" },
    { filterType: "MIN_NOTIONAL", notional: "5" }
  ]
};

const riskPlanBrackets = [{
  bracket: 1,
  initialLeverage: 125,
  notionalFloor: 0,
  notionalCap: 50000,
  maintMarginRatio: 0.004
}];

test("İşlem teminatı ve tahmini zarar bakiyenin yüzde 5'ini aşmaz", () => {
  const balance = 5000;
  const entry = 44631;

  const r = calculateTradePlan({
    entry,
    stop: entry * 0.985,
    availableBalance: balance,
    symbolInfo: riskPlanSymbol,
    brackets: riskPlanBrackets
  });

  assert.equal(r.ok, true);
  assert.ok(r.requiredMargin <= 250);
  assert.ok(r.estimatedStopLoss <= 250);
  assert.ok(r.estimatedLossPct <= 5);
  assert.equal(r.leverage, 67);
});

test("Toplam teminat limiti aşılırsa işlem reddedilir", () => {
  const entry = 44631;

  const r = calculateTradePlan({
    entry,
    stop: entry * 0.985,
    availableBalance: 5000,
    symbolInfo: riskPlanSymbol,
    brackets: riskPlanBrackets,
    currentTotalMargin: 800
  });

  assert.equal(r.ok, false);
  assert.equal(r.reason, "TOTAL_MARGIN_LIMIT_EXCEEDED");
});

test("En düşük yeterli kaldıraç seçilir", () => {
  const entry = 44631;

  const r = calculateTradePlan({
    entry,
    stop: entry * 0.98,
    availableBalance: 5000,
    symbolInfo: riskPlanSymbol,
    brackets: riskPlanBrackets
  });

  assert.equal(r.ok, true);
  assert.equal(r.leverage, 50);
  assert.ok(r.requiredMargin <= 250);
  assert.ok(r.estimatedStopLoss <= 250);
});

test("Kullanılabilir bakiye gereken teminatı karşılamazsa işlem reddedilir", () => {
  const entry = 44631;

  const r = calculateTradePlan({
    entry,
    stop: entry * 0.98,
    availableBalance: 100,
    walletBalance: 5000,
    symbolInfo: riskPlanSymbol,
    brackets: riskPlanBrackets
  });

  assert.equal(r.ok, false);
  assert.equal(r.reason, "INSUFFICIENT_AVAILABLE_BALANCE");
});

test("Teminat tavanı kullanılabilir değil toplam cüzdan bakiyesine göre hesaplanır", () => {
  const entry = 44631;

  const r = calculateTradePlan({
    entry,
    stop: entry * 0.98,
    availableBalance: 1000,
    walletBalance: 1000,
    symbolInfo: riskPlanSymbol,
    brackets: riskPlanBrackets
  });

  assert.equal(r.ok, true);
  assert.ok(r.marginCap <= 50);
  assert.ok(r.requiredMargin <= 50);
});
