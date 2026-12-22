"use strict";

const client = require("./binance-client");

async function inspectTrade(trade, api = client) {
  if (!trade || !/^[A-Z0-9]{3,30}$/.test(trade.symbol || "")) {
    throw new Error("INVALID_TRADE");
  }

  if (
    !Array.isArray(trade.protectiveOrderIds) ||
    trade.protectiveOrderIds.length !== 4 ||
    trade.protectiveOrderIds.some(id => !Number.isInteger(Number(id)) || Number(id) <= 0)
  ) {
    throw new Error("INVALID_PROTECTIVE_ORDER_IDS");
  }

  const [positions, algoOrders] = await Promise.all([
    api.getPositions(),
    Promise.all(trade.protectiveOrderIds.map(id => api.getAlgoOrder(id)))
  ]);

  if (!Array.isArray(positions) || !Array.isArray(algoOrders)) {
    throw new Error("BINANCE_RESPONSE_INVALID");
  }

  const position = positions.find(item =>
    item.symbol === trade.symbol &&
    (!item.positionSide || item.positionSide === "BOTH")
  );

  const positionAmt = Number(position?.positionAmt || 0);

  if (!Number.isFinite(positionAmt)) {
    throw new Error("POSITION_AMOUNT_INVALID");
  }

  const tpResults = [];

  for (let i = 1; i <= 3; i++) {
    const algo = algoOrders[i];

    let filled = false;
    let actualOrder = null;

    if (
      ["TRIGGERED", "FINISHED"].includes(algo.algoStatus) &&
      algo.actualOrderId
    ) {
      actualOrder = await api.getOrder(
        trade.symbol,
        Number(algo.actualOrderId)
      );

      filled =
        actualOrder.status === "FILLED" &&
        Number(actualOrder.executedQty) > 0;
    }

    tpResults.push({
      tp: i,
      algoId: Number(algo.algoId),
      algoStatus: algo.algoStatus,
      actualOrderId: algo.actualOrderId || null,
      orderStatus: actualOrder?.status || null,
      executedQty: Number(actualOrder?.executedQty || 0),
      filled
    });
  }

  return {
    ok: true,
    symbol: trade.symbol,
    positionAmt,
    positionOpen: Math.abs(positionAmt) > 0,
    stop: {
      algoId: Number(algoOrders[0].algoId),
      status: algoOrders[0].algoStatus,
      triggerPrice: Number(algoOrders[0].triggerPrice)
    },
    takeProfits: tpResults,
    observedAt: new Date().toISOString()
  };
}


function getStopUpdate(trade, observation) {
  if (!["LONG", "SHORT"].includes(trade.direction)) {
    throw new Error("INVALID_DIRECTION");
  }

  const entry = Number(trade.averagePrice);
  const tp1 = Number(trade.levels?.tp1);
  const currentStop = Number(observation.stop?.triggerPrice);
  const currentStage = Number(trade.stopStage || 0);

  if (![entry, tp1, currentStop].every(v => Number.isFinite(v) && v > 0)) {
    throw new Error("INVALID_STOP_PRICES");
  }

  const filled = observation.takeProfits.map(item => item.filled === true);
  const desiredStage = filled[1] ? 2 : filled[0] ? 1 : 0;

  if (desiredStage <= currentStage) {
    return { update: false, stage: currentStage, reason: "NO_NEW_TP_STAGE" };
  }

  const targetStop = desiredStage === 1 ? entry : tp1;

  const alreadyMoreProtective = trade.direction === "LONG"
    ? currentStop >= targetStop
    : currentStop <= targetStop;

  if (alreadyMoreProtective) {
    return {
      update: false,
      stage: desiredStage,
      targetStop,
      reason: "EXISTING_STOP_ALREADY_MORE_PROTECTIVE"
    };
  }

  return {
    update: true,
    stage: desiredStage,
    oldStop: currentStop,
    targetStop,
    reason: desiredStage === 1 ? "TP1_FILLED" : "TP2_FILLED"
  };
}

module.exports = { inspectTrade, getStopUpdate };
