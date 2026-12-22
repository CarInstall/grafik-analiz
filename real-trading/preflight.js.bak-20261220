const config = require("./config");
const client = require("./binance-client");

async function checkPreflight({ symbol, direction, tradePlan }) {
  const failures = [];

  if (!symbol || !/^[A-Z0-9]+$/.test(symbol)) {
    failures.push("INVALID_SYMBOL");
  }

  if (!["LONG", "SHORT"].includes(direction)) {
    failures.push("INVALID_DIRECTION");
  }

  if (config.leverage.marginType !== "CROSSED") {
    failures.push("CROSS_REQUIRED");
  }

  if (!config.execution.requireProtectiveStop) {
    failures.push("PROTECTIVE_STOP_REQUIRED");
  }

  if (!tradePlan || tradePlan.ok !== true) {
    failures.push("RISK_PLAN_NOT_APPROVED");
  } else {
    if (Number(tradePlan.leverage) < config.leverage.minimum) {
      failures.push("LEVERAGE_BELOW_MINIMUM");
    }

    if (
      Number(tradePlan.leverage) >
      Number(tradePlan.exchangeMaximumLeverage)
    ) {
      failures.push("LEVERAGE_ABOVE_EXCHANGE_LIMIT");
    }

    if (
      !Number.isFinite(Number(tradePlan.quantity)) ||
      Number(tradePlan.quantity) <= 0
    ) {
      failures.push("INVALID_QUANTITY");
    }

    if (
      Number(tradePlan.estimatedStopLoss) >
      Number(tradePlan.riskBudget) + 1e-10
    ) {
      failures.push("MAX_LOSS_EXCEEDED");
    }

    if (
      Number(tradePlan.requiredMargin) >
      Number(tradePlan.marginCap) + 1e-10
    ) {
      failures.push("TRADE_MARGIN_LIMIT_EXCEEDED");
    }
  }

  if (failures.length) {
    return { ok: false, failures };
  }

  try {
    const [account, positions, mode, orders, algoOrders] =
      await Promise.all([
        client.getAccount(),
        client.getPositions(),
        client.getPositionMode(),
        client.getOpenOrders(),
        client.getOpenAlgoOrders()
      ]);

    const balance = Number(account.availableBalance);
    const activePositions = positions.filter(
      p => Math.abs(Number(p.positionAmt)) > 0
    );

    const symbolRows = positions.filter(
      p => p.symbol === symbol
    );

    const nonCross = symbolRows.filter(
      p => String(p.marginType).toLowerCase() !== "cross"
    );

    if (symbolRows.length === 0) {
      failures.push("SYMBOL_MARGIN_MODE_UNVERIFIED");
    }

    if (!Number.isFinite(balance) || balance <= 0) {
      failures.push("INVALID_ACCOUNT_BALANCE");
    }

    if (mode.dualSidePosition !== true) {
      failures.push("HEDGE_MODE_REQUIRED");
    }

    if (activePositions.length > 0) {
      failures.push("OPEN_POSITION_EXISTS");
    }

    if (nonCross.length > 0) {
      failures.push("NON_CROSS_POSITION_EXISTS");
    }

    if (orders.length > 0) {
      failures.push("OPEN_ORDERS_EXIST");
    }

    if (algoOrders.length > 0) {
      failures.push("OPEN_ALGO_ORDERS_EXIST");
    }

    const totalMargin = Number(account.totalInitialMargin || 0);
    const nextMargin = Number(tradePlan.requiredMargin);
    const totalCap = balance * config.risk.maxTotalMarginPct;

    if (totalMargin + nextMargin > totalCap + 1e-10) {
      failures.push("TOTAL_MARGIN_LIMIT_EXCEEDED");
    }

    return {
      ok: failures.length === 0,
      symbol,
      direction,
      positionSide: direction,
      marginType: "CROSSED",
      liveTradingEnabled: config.liveTrading,
      activePositions: activePositions.length,
      openOrders: orders.length,
      openAlgoOrders: algoOrders.length,
      availableBalance: balance,
      failures
    };
  } catch (error) {
    return {
      ok: false,
      failures: ["BINANCE_READ_CHECK_FAILED"],
      error: error.message
    };
  }
}

module.exports = { checkPreflight };
