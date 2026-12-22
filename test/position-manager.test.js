"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectTrade } = require("../real-trading/position-manager");

const trade = {
  tradeId: "ETHUSDT:test",
  symbol: "ETHUSDT",
  direction: "LONG",
  averagePrice: 3000,
  levels: { stop: 2955, tp1: 3060, tp2: 3075, tp3: 3090 },
  stopAlgoId: 101,
  protectiveOrderIds: [101, 102, 103, 104],
  tpAlgoIds: [102, 103, 104],
  stopStage: 0
};

function mockApi(overrides = {}) {
  return {
    getPositions: async () => [
      { symbol: "ETHUSDT", positionSide: "BOTH", positionAmt: "0.025" }
    ],
    getAlgoOrder: async id => ({
      algoId: id,
      algoStatus: id === 102 ? "TRIGGERED" : "NEW",
      actualOrderId: id === 102 ? "9002" : "",
      triggerPrice: id === 101 ? "3100" : "3000"
    }),
    getOrder: async () => ({
      status: "FILLED",
      executedQty: "0.01"
    }),
    ...overrides
  };
}

test("Gerçek FILLED TP1 dolumunu tespit eder", async () => {
  const result = await inspectTrade(trade, mockApi());
  assert.equal(result.takeProfits[0].filled, true);
  assert.equal(result.positionOpen, true);
});

test("Yalnızca TRIGGERED olması TP dolumu sayılmaz", async () => {
  const api = mockApi({
    getOrder: async () => ({
      status: "PARTIALLY_FILLED",
      executedQty: "0.005"
    })
  });

  const result = await inspectTrade(trade, api);
  assert.equal(result.takeProfits[0].filled, false);
});

test("Pozisyon kapalı olarak raporlanır", async () => {
  const api = mockApi({
    getPositions: async () => [
      { symbol: "ETHUSDT", positionSide: "BOTH", positionAmt: "0" }
    ]
  });

  const result = await inspectTrade(trade, api);
  assert.equal(result.positionOpen, false);
});

test("Eksik emir ID'leri reddedilir", async () => {
  await assert.rejects(
    inspectTrade({ ...trade, protectiveOrderIds: [101, 102] }, mockApi()),
    /INVALID_PROTECTIVE_ORDER_IDS/
  );
});

const { getStopUpdate } = require("../real-trading/position-manager");

test("LONG TP1 sonrası stop girişe taşınır", () => {
  const r = getStopUpdate(
    { direction:"LONG", averagePrice:100, levels:{tp1:102}, stopStage:0 },
    { stop:{triggerPrice:98.5}, takeProfits:[{filled:true},{filled:false}] }
  );
  assert.equal(r.update,true);
  assert.equal(r.targetStop,100);
});

test("SHORT TP1 sonrası stop girişe taşınır", () => {
  const r = getStopUpdate(
    { direction:"SHORT", averagePrice:100, levels:{tp1:98}, stopStage:0 },
    { stop:{triggerPrice:101.5}, takeProfits:[{filled:true},{filled:false}] }
  );
  assert.equal(r.update,true);
  assert.equal(r.targetStop,100);
});

test("LONG TP2 sonrası stop TP1 seviyesine taşınır", () => {
  const r = getStopUpdate(
    { direction:"LONG", averagePrice:100, levels:{tp1:102}, stopStage:1 },
    { stop:{triggerPrice:100}, takeProfits:[{filled:true},{filled:true}] }
  );
  assert.equal(r.update,true);
  assert.equal(r.targetStop,102);
});

test("Daha koruyucu mevcut stop geriye taşınmaz", () => {
  const r = getStopUpdate(
    { direction:"LONG", averagePrice:100, levels:{tp1:102}, stopStage:0 },
    { stop:{triggerPrice:101}, takeProfits:[{filled:true},{filled:false}] }
  );
  assert.equal(r.update,false);
});
