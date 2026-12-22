const config = require("./config");
const client = require("./binance-client");
const risk = require("./risk");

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
    const requiredNumbers = [
      tradePlan.leverage,
      tradePlan.exchangeMaximumLeverage,
      tradePlan.quantity,
      tradePlan.estimatedStopLoss,
      tradePlan.riskBudget,
      tradePlan.requiredMargin,
      tradePlan.marginCap
    ];

    if (!requiredNumbers.every(value =>
      value !== null &&
      value !== undefined &&
      Number.isFinite(Number(value))
    )) {
      failures.push("RISK_PLAN_NUMERIC_FIELDS_INVALID");
    }

    if (Number(tradePlan.leverage) < config.leverage.minimum) {
      failures.push("LEVERAGE_BELOW_MINIMUM");
    }

    if (Number(tradePlan.leverage) > config.leverage.maximum) {
      failures.push("LEVERAGE_ABOVE_CONFIGURED_MAXIMUM");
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
    const [account, positions, mode, orders, algoOrders, symbolConfigs, exchangeInfo] =
      await Promise.all([
        client.getAccount(),
        client.getPositions(),
        client.getPositionMode(),
        client.getOpenOrders(),
        client.getOpenAlgoOrders(),
        client.getSymbolConfig(symbol),
        client.getExchangeInfo()
      ]);

    if (
      !account || typeof account !== "object" ||
      !Array.isArray(positions) ||
      !mode || typeof mode.dualSidePosition !== "boolean" ||
      !Array.isArray(orders) ||
      !Array.isArray(algoOrders) ||
      !exchangeInfo || !Array.isArray(exchangeInfo.symbols)
    ) {
      throw new Error("INVALID_BINANCE_RESPONSE_SHAPE");
    }

    const accountNumbers = [
      account.totalWalletBalance,
      account.availableBalance,
      account.totalInitialMargin
    ].map(Number);

    if (
      !accountNumbers.every(Number.isFinite) ||
      accountNumbers[0] <= 0 ||
      accountNumbers[1] < 0 ||
      accountNumbers[2] < 0
    ) {
      throw new Error("INVALID_BINANCE_ACCOUNT_BALANCES");
    }

    const symbolInfo = exchangeInfo.symbols.find(
      item => item.symbol === symbol &&
        item.status === "TRADING" &&
        item.contractType === "PERPETUAL" &&
        item.quoteAsset === "USDT"
    );

    if (!symbolInfo) {
      failures.push("SYMBOL_NOT_AVAILABLE");
    } else {
      const tpCheck = risk.calculateTakeProfitQuantities(
        tradePlan.quantity,
        symbolInfo
      );
      if (!tpCheck.ok) {
        failures.push(`TAKE_PROFIT_SPLIT_INVALID:${tpCheck.reason}`);
      }
    }

    const balance = Number(account.availableBalance);
    const walletBalance = Number(account.totalWalletBalance);
    const activePositions = positions.filter(
      p => Math.abs(Number(p.positionAmt)) > 0
    );
    const activeSymbols = new Set(activePositions.map(p => p.symbol));
    const activePositionCount = activeSymbols.size;

    const symbolConfigRows = Array.isArray(symbolConfigs)
      ? symbolConfigs
      : [symbolConfigs];

    const symbolConfig = symbolConfigRows.find(
      item => item && item.symbol === symbol
    );

    if (!symbolConfig) {
      failures.push("SYMBOL_CONFIG_UNVERIFIED");
    } else if (
      !["cross", "crossed"].includes(String(symbolConfig.marginType || "").toLowerCase())
    ) {
      failures.push("SYMBOL_NOT_CROSSED");
    }

    if (!Number.isFinite(balance) || balance <= 0) {
      failures.push("INVALID_ACCOUNT_BALANCE");
    }

    if (mode.dualSidePosition !== false) {
      failures.push("ONE_WAY_MODE_REQUIRED");
    }

    if (activePositionCount >= config.risk.maxConcurrentPositions) {
      failures.push("MAX_OPEN_POSITIONS_REACHED");
    }

    if (positions.some(
      p => p.symbol === symbol && Math.abs(Number(p.positionAmt)) > 0
    )) {
      failures.push("SYMBOL_POSITION_ALREADY_OPEN");
    }

    if (orders.length > 0) {
      failures.push("OPEN_ORDERS_EXIST");
    }

    if (algoOrders.length > 0) {
      failures.push("OPEN_ALGO_ORDERS_EXIST");
    }

    const totalMargin = Number(account.totalInitialMargin);
    const nextMargin = Number(tradePlan.requiredMargin);
    const totalCap = walletBalance * config.risk.maxTotalMarginPct;

    if (nextMargin > balance + 1e-10) {
      failures.push("INSUFFICIENT_AVAILABLE_BALANCE");
    }

    if (totalMargin + nextMargin > totalCap + 1e-10) {
      failures.push("TOTAL_MARGIN_LIMIT_EXCEEDED");
    }

    return {
      ok: failures.length === 0,
      symbol,
      direction,
      positionSide: "BOTH",
      marginType: "CROSSED",
      liveTradingEnabled: config.liveTrading,
      activePositions: activePositionCount,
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
