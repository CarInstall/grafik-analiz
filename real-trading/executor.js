const { randomUUID } = require("node:crypto");
const config = require("./config");
const client = require("./binance-client");
const risk = require("./risk");
const { checkPreflight } = require("./preflight");
const safety = require("./execution-safety");
const { verifyProtectiveOrders } = require("./protective-orders");

async function lockRequest(op, extra = {}) {
  const base = process.env.TRADING_LOCK_URL;
  const token = process.env.TRADING_LOCK_TOKEN;

  if (!base || !token) {
    throw new Error("TRADING_LOCK_CONFIGURATION_MISSING");
  }

  const response = await fetch(base, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ op, ...extra }),
    signal: AbortSignal.timeout(10000)
  });

  const data = await response.json();

  if (!response.ok || !data.ok) {
    throw new Error(data.error || "TRADING_LOCK_FAILED");
  }

  return data;
}

async function releaseLock(token) {
  return lockRequest("release", { token });
}

function validateSignal(signal) {
  if (!signal || signal.source !== "Binance") {
    throw new Error("BINANCE_SOURCE_REQUIRED");
  }

  if (!/^[A-Z0-9]{2,30}USDT$/.test(signal.symbol || "")) {
    throw new Error("INVALID_SYMBOL");
  }

  if (!["LONG", "SHORT"].includes(signal.direction)) {
    throw new Error("INVALID_DIRECTION");
  }

  if (
    signal.confirmed !== true ||
    signal.timeframe !== "15m" ||
    !Number.isFinite(Number(signal.candleTime)) ||
    Number(signal.candleTime) <= 0
  ) {
    throw new Error("UNCONFIRMED_SIGNAL");
  }

  if (!Number.isFinite(Number(signal.entry)) || Number(signal.entry) <= 0) {
    throw new Error("INVALID_ENTRY");
  }
}

async function emergencyClose(symbol, direction) {
  const positions = await client.getPositions();

  if (!Array.isArray(positions)) {
    throw new Error("EMERGENCY_POSITIONS_RESPONSE_INVALID");
  }

  const position = positions.find(p => p.symbol === symbol);
  let amount = position ? Number(position.positionAmt) : 0;

  if (!Number.isFinite(amount)) {
    throw new Error("EMERGENCY_POSITION_AMOUNT_INVALID");
  }

  if (amount !== 0) {
    const side = safety.getEmergencyCloseSide(amount);
    const requestedQty = Math.abs(amount);
    const clientOrderId = `ec${randomUUID().replace(/-/g, "")}`;

    let closeOrder;

    try {
      closeOrder = await client.createOrder({
        symbol,
        side,
        type: "MARKET",
        quantity: requestedQty,
        positionSide: "BOTH",
        reduceOnly: true,
        newClientOrderId: clientOrderId
      });
    } catch (entryError) {
      try {
        closeOrder = await client.getOrderByClientId(
          symbol,
          clientOrderId
        );
      } catch {
        throw new Error("EMERGENCY_CLOSE_RESULT_UNKNOWN");
      }
    }

    if (!closeOrder || closeOrder.status !== "FILLED") {
      throw new Error("EMERGENCY_CLOSE_NOT_FILLED");
    }

    const executedQty = Number(closeOrder.executedQty);

    if (
      !Number.isFinite(executedQty) ||
      executedQty <= 0 ||
      executedQty + Math.max(1e-12, requestedQty * 1e-8) < requestedQty
    ) {
      throw new Error("EMERGENCY_CLOSE_FILL_NOT_VERIFIED");
    }
  }

  const after = await client.getPositions();

  if (!Array.isArray(after)) {
    throw new Error("EMERGENCY_POSITIONS_RESPONSE_INVALID");
  }

  const remaining = after.find(p => p.symbol === symbol);
  const remainingAmount = remaining ? Number(remaining.positionAmt) : 0;

  if (!Number.isFinite(remainingAmount) || remainingAmount !== 0) {
    throw new Error("EMERGENCY_CLOSE_NOT_CONFIRMED");
  }

  const openAlgo = await client.getOpenAlgoOrders(symbol);

  if (!Array.isArray(openAlgo)) {
    throw new Error("OPEN_ALGO_ORDERS_RESPONSE_INVALID");
  }

  for (const order of openAlgo) {
    if (!Number.isInteger(Number(order.algoId)) || Number(order.algoId) <= 0) {
      throw new Error("OPEN_ALGO_ORDER_ID_MISSING");
    }
    await client.cancelAlgoOrder(order.algoId);
  }

  const finalAlgo = await client.getOpenAlgoOrders(symbol);

  if (!Array.isArray(finalAlgo) || finalAlgo.length !== 0) {
    throw new Error("PROTECTIVE_ORDER_CLEANUP_NOT_CONFIRMED");
  }

  return { flat: true, protectiveOrdersCancelled: true };
}

async function executeSignal(signal) {
  validateSignal(signal);

  const demoEnabled =
    process.env.BINANCE_FUTURES_ENV === "demo" &&
    process.env.REAL_TRADING_DEMO_EXECUTION_ENABLED === "true";

  const liveEnabled =
    process.env.BINANCE_FUTURES_ENV === "live" &&
    config.liveTrading === true &&
    process.env.REAL_TRADING_EXECUTION_ENABLED === "true";

  if (!demoEnabled && !liveEnabled) {
    throw new Error("LIVE_EXECUTION_DISABLED");
  }

  const lock = await lockRequest("acquire", {
    signalId: `${signal.symbol}:${signal.direction}:${signal.candleTime}`
  });

  let entered = false;
  let completed = false;

  try {
    const [account, exchangeInfo, bracketData] = await Promise.all([
      client.getAccount(),
      client.getExchangeInfo(),
      client.getLeverageBrackets(signal.symbol)
    ]);

    const symbolInfo = exchangeInfo.symbols.find(
      item =>
        item.symbol === signal.symbol &&
        item.status === "TRADING" &&
        item.contractType === "PERPETUAL" &&
        item.quoteAsset === "USDT"
    );

    if (!symbolInfo) throw new Error("SYMBOL_NOT_AVAILABLE");

    const levels = risk.calculateLevels(signal.direction, Number(signal.entry));
    const bracketRow = Array.isArray(bracketData)
      ? bracketData.find(item => item.symbol === signal.symbol)
      : bracketData;

    if (!bracketRow) throw new Error("LEVERAGE_BRACKET_NOT_FOUND");

    const tradePlan = risk.calculateTradePlan({
      entry: Number(signal.entry),
      stop: levels.stop,
      availableBalance: Number(account.availableBalance),
      walletBalance: Number(account.totalWalletBalance),
      symbolInfo,
      brackets: bracketRow.brackets || bracketRow,
      currentTotalMargin: Number(account.totalInitialMargin || 0)
    });

    if (!tradePlan.ok) {
      throw new Error(`RISK_REJECTED:${tradePlan.reason}`);
    }

    const preflight = await checkPreflight({
      symbol: signal.symbol,
      direction: signal.direction,
      tradePlan
    });

    if (!preflight.ok) {
      throw new Error(`PREFLIGHT_REJECTED:${preflight.failures.join(",")}`);
    }

    await client.setLeverage(signal.symbol, tradePlan.leverage);

    const entrySide = signal.direction === "LONG" ? "BUY" : "SELL";
    const exitSide = signal.direction === "LONG" ? "SELL" : "BUY";

    const entryClientOrderId = `ci${Date.now()}`;

    // İstek gönderilmeden önce koruma durumuna geç:
    // ağ hatasında Binance emri kabul etmiş olabilir.
    entered = true;

    let entryOrder;
    try {
      entryOrder = await client.createOrder({
        symbol: signal.symbol,
        side: entrySide,
        type: "MARKET",
        quantity: tradePlan.quantity,
        positionSide: "BOTH",
        newClientOrderId: entryClientOrderId
      });
    } catch (entryError) {
      try {
        entryOrder = await client.getOrderByClientId(
          signal.symbol,
          entryClientOrderId
        );
      } catch (lookupError) {
        const error = new Error("ENTRY_RESULT_UNKNOWN");
        error.code = "ENTRY_RESULT_UNKNOWN";
        error.lockHeld = true;

        try {
          await lockRequest("markUncertain", {
            token: lock.token,
            reason: "ENTRY_RESULT_UNKNOWN"
          });
        } catch {
          // Kilit zaten tutuluyor; işaretleme başarısız olsa da serbest bırakılmaz.
        }

        throw error;
      }
    }

    if (entryOrder.status !== "FILLED") {
      throw new Error(`ENTRY_NOT_FILLED:${entryOrder.status || "UNKNOWN"}`);
    }

    const executedQty = Number(entryOrder.executedQty);
    const averagePrice = Number(entryOrder.avgPrice);

    if (
      !Number.isFinite(executedQty) || executedQty <= 0 ||
      !Number.isFinite(averagePrice) || averagePrice <= 0
    ) {
      throw new Error("ENTRY_FILL_NOT_VERIFIED");
    }

    const rawLevels = risk.calculateLevels(signal.direction, averagePrice);
    const filters = risk.getOrderFilters(symbolInfo);

    const actualLevels = safety.roundLevelsToTick(
      signal.direction,
      rawLevels,
      filters.tickSize
    );

    const fillRisk = safety.validateActualFillRisk({
      direction: signal.direction,
      executedQty,
      averagePrice,
      stopPrice: actualLevels.stop,
      riskBudget: tradePlan.riskBudget
    });

    if (!fillRisk.ok) {
      throw new Error(
        `${fillRisk.reason}:${fillRisk.estimatedStopLoss}:${fillRisk.riskBudget}`
      );
    }

    const tpQuantities = risk.calculateTakeProfitQuantities(
      executedQty,
      symbolInfo
    );

    if (
      !tpQuantities ||
      tpQuantities.ok !== true ||
      ![tpQuantities.tp1, tpQuantities.tp2, tpQuantities.tp3].every(
        value => Number.isFinite(Number(value)) && Number(value) > 0
      ) ||
      Math.abs(Number(tpQuantities.total) - executedQty) > 1e-10
    ) {
      throw new Error("TAKE_PROFIT_QUANTITIES_NOT_VERIFIED");
    }

    const protectiveOrders = [];

    const stop = await client.createAlgoOrder({
      algoType: "CONDITIONAL",
      symbol: signal.symbol,
      side: exitSide,
      type: "STOP_MARKET",
      triggerPrice: String(actualLevels.stop),
      closePosition: "true",
      positionSide: "BOTH",
      workingType: "MARK_PRICE"
    });

    protectiveOrders.push(stop);

    for (const [type, price, quantity] of [
      ["TP1", actualLevels.tp1, tpQuantities.tp1],
      ["TP2", actualLevels.tp2, tpQuantities.tp2],
      ["TP3", actualLevels.tp3, tpQuantities.tp3]
    ]) {
      const order = await client.createAlgoOrder({
        algoType: "CONDITIONAL",
        symbol: signal.symbol,
        side: exitSide,
        type: "TAKE_PROFIT_MARKET",
        triggerPrice: String(price),
        quantity: String(quantity),
        reduceOnly: "true",
        positionSide: "BOTH",
        workingType: "MARK_PRICE",
        clientAlgoId: `${type}_${Date.now()}`
      });

      protectiveOrders.push(order);
    }

    const openAlgoOrders = await client.getOpenAlgoOrders(signal.symbol);

    if (!Array.isArray(openAlgoOrders)) {
      throw new Error("PROTECTIVE_ORDERS_NOT_VERIFIED");
    }

    const verified = verifyProtectiveOrders(openAlgoOrders, {
      symbol: signal.symbol,
      side: exitSide,
      levels: actualLevels,
      quantities: tpQuantities
    });

    if (!verified) {
      throw new Error("PROTECTIVE_ORDERS_NOT_VERIFIED");
    }

    const protectiveOrderIds = protectiveOrders.map(order => Number(order?.algoId));

    if (
      protectiveOrderIds.length !== 4 ||
      protectiveOrderIds.some(id => !Number.isInteger(id) || id <= 0) ||
      new Set(protectiveOrderIds).size !== 4
    ) {
      throw new Error("PROTECTIVE_ORDER_IDS_NOT_VERIFIED");
    }

    await lockRequest("complete", { token: lock.token });
    completed = true;

    return {
      ok: true,
      symbol: signal.symbol,
      direction: signal.direction,
      entryOrder,
      averagePrice,
      executedQty,
      levels: actualLevels,
      tpQuantities,
      leverage: tradePlan.leverage,
      margin: tradePlan.requiredMargin,
      protectiveOrders,
      protectiveOrderIds,
      protectionVerified: true
    };
  } catch (error) {
    if (entered && !completed) {
      if (error.code === "ENTRY_RESULT_UNKNOWN") {
        error.lockHeld = true;
        throw error;
      }

      try {
        await emergencyClose(signal.symbol, signal.direction);
      } catch (closeError) {
        try {
          await lockRequest("markUncertain", {
            token: lock.token,
            reason: "EMERGENCY_CLOSE_FAILED"
          });
        } catch (markError) {
          error.message += `; LOCK_UNCERTAIN_MARK_FAILED:${markError.message}`;
        }

        error.message += `; EMERGENCY_CLOSE_FAILED:${closeError.message}`;
        error.lockHeld = true;
        throw error;
      }

      try {
        await lockRequest("complete", { token: lock.token });
        completed = true;
      } catch (finalizeError) {
        try {
          await lockRequest("markUncertain", {
            token: lock.token,
            reason: "LOCK_FINALIZATION_FAILED"
          });
        } catch (markError) {
          error.message += `; LOCK_UNCERTAIN_MARK_FAILED:${markError.message}`;
        }

        error.message += `; LOCK_FINALIZATION_FAILED:${finalizeError.message}`;
        error.lockHeld = true;
        throw error;
      }
    }

    throw error;
  } finally {
    if (!entered || completed) {
      await releaseLock(lock.token);
    }
  }
}

module.exports = { executeSignal, emergencyClose };
