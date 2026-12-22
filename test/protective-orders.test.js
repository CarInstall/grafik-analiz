"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { verifyProtectiveOrders } = require("../real-trading/protective-orders");

const context = {
  symbol: "ETHUSDT",
  side: "SELL",
  levels: { stop: 3100, tp1: 3000, tp2: 2950, tp3: 2900 },
  quantities: { tp1: 0.01, tp2: 0.007, tp3: 0.008 }
};

function makeOrders() {
  return [
    {
      algoType: "CONDITIONAL", symbol: "ETHUSDT", side: "SELL",
      positionSide: "BOTH", workingType: "MARK_PRICE",
      orderType: "STOP_MARKET", triggerPrice: "3100",
      algoStatus: "NEW", closePosition: true
    },
    ...[
      ["3000", "0.01"],
      ["2950", "0.007"],
      ["2900", "0.008"]
    ].map(([price, quantity]) => ({
      algoType: "CONDITIONAL", symbol: "ETHUSDT", side: "SELL",
      positionSide: "BOTH", workingType: "MARK_PRICE",
      orderType: "TAKE_PROFIT_MARKET", triggerPrice: price,
      quantity, reduceOnly: true, algoStatus: "NEW"
    }))
  ];
}

test("Dört doğru koruyucu emir kabul edilir", () => {
  assert.equal(verifyProtectiveOrders(makeOrders(), context), true);
});

test("Eksik koruyucu emir reddedilir", () => {
  assert.equal(verifyProtectiveOrders(makeOrders().slice(0, 3), context), false);
});

test("Fazladan emir reddedilir", () => {
  assert.equal(verifyProtectiveOrders([...makeOrders(), makeOrders()[0]], context), false);
});

test("Yanlış stop fiyatı reddedilir", () => {
  const orders = makeOrders();
  orders[0].triggerPrice = "3099";
  assert.equal(verifyProtectiveOrders(orders, context), false);
});

test("Yanlış TP miktarı reddedilir", () => {
  const orders = makeOrders();
  orders[1].quantity = "0.02";
  assert.equal(verifyProtectiveOrders(orders, context), false);
});

test("reduceOnly olmayan TP reddedilir", () => {
  const orders = makeOrders();
  orders[1].reduceOnly = false;
  assert.equal(verifyProtectiveOrders(orders, context), false);
});

test("Yeni olmayan emir reddedilir", () => {
  const orders = makeOrders();
  orders[0].algoStatus = "CANCELED";
  assert.equal(verifyProtectiveOrders(orders, context), false);
});

test("Yanlış sembol ve yön reddedilir", () => {
  const orders = makeOrders();
  orders[0].symbol = "BTCUSDT";
  assert.equal(verifyProtectiveOrders(orders, context), false);
});

test("STOP ve TAKE_PROFIT kısa tür adları kabul edilir", () => {
  const orders = makeOrders();
  orders[0].orderType = "STOP";
  orders[1].orderType = "TAKE_PROFIT";
  assert.equal(verifyProtectiveOrders(orders, context), true);
});
