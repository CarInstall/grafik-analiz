const config = require("./config");

function getFilter(symbolInfo, type) {
  return symbolInfo.filters.find(
    item => item.filterType === type
  );
}

function floorStep(value, step) {
  return Math.floor((value + 1e-12) / step) * step;
}

function ceilStep(value, step) {
  return Math.ceil((value - 1e-12) / step) * step;
}

function formatStep(value, step) {
  const decimals = Math.max(
    0,
    (String(step).split(".")[1] || "").length
  );

  return Number(value.toFixed(decimals));
}function getLeverageBracket(brackets, notional) {
  const rows = brackets.brackets || brackets;

  return rows.find(
    b =>
      notional >= Number(b.notionalFloor) &&
      notional <= Number(b.notionalCap)
  ) || null;
}

function getMaximumLeverage(brackets, notional) {
  const rows = brackets.brackets || brackets;

  const bracket = getLeverageBracket(rows, notional);

  if (!bracket) return null;

  return {
    maxLeverage: Number(bracket.initialLeverage),
    maintenanceMarginRate: Number(bracket.maintMarginRatio),
    notionalCap: Number(bracket.notionalCap),
    notionalFloor: Number(bracket.notionalFloor)
  };
}

function getOrderFilters(symbolInfo) {
  const price = getFilter(symbolInfo, "PRICE_FILTER");
  const lot = getFilter(symbolInfo, "LOT_SIZE");
  const marketLot = getFilter(symbolInfo, "MARKET_LOT_SIZE");
  const minimum = getFilter(symbolInfo, "MIN_NOTIONAL");

  return {
    tickSize: Number(price.tickSize),
    stepSize: Number(marketLot.stepSize || lot.stepSize),
    minQty: Number(marketLot.minQty || lot.minQty),
    minNotional: Number(minimum?.notional || 0)
  };
}function calculateLevels(direction, entry) {
  const long = direction === "LONG";

  if (!["LONG", "SHORT"].includes(direction) || entry <= 0) {
    throw new Error("Geçersiz işlem yönü veya giriş fiyatı.");
  }

  return {
    stop: entry * (long ? 0.985 : 1.015),
    tp1: entry * (long ? 1.02 : 0.98),
    tp2: entry * (long ? 1.025 : 0.975),
    tp3: entry * (long ? 1.03 : 0.97)
  };
}

function calculateQuantity({
  entry,
  availableBalance,
  leverage,
  symbolInfo
}) {
  const filters = getOrderFilters(symbolInfo);

  const marginCap = availableBalance * config.risk.maxMarginPerTradePct;
  const totalMarginCap = availableBalance * config.risk.maxTotalMarginPct;

  const allowedMargin = Math.min(marginCap, totalMarginCap);
  const maxNotional = allowedMargin * leverage;

  const rawQty = maxNotional / entry;
  const qty = floorStep(rawQty, filters.stepSize);
  const formattedQty = formatStep(qty, filters.stepSize);
  const notional = formattedQty * entry;
  const requiredMargin = notional / leverage;

  if (formattedQty < filters.minQty) {
    return { ok: false, reason: "MINIMUM_QUANTITY_NOT_MET" };
  }

  if (notional < filters.minNotional) {
    return { ok: false, reason: "MINIMUM_NOTIONAL_EXCEEDS_RISK_LIMIT" };
  }

  if (requiredMargin > allowedMargin) {
    return { ok: false, reason: "MARGIN_LIMIT_EXCEEDED" };
  }

  return {
    ok: true,
    quantity: formattedQty,
    notional,
    requiredMargin,
    marginCap: allowedMargin,
    leverage
  };
}


function calculateTradePlan({
  entry,
  stop,
  availableBalance,
  symbolInfo,
  brackets,
  currentTotalMargin = 0
}) {
  const balance = Number(availableBalance);
  entry = Number(entry);
  stop = Number(stop);

  if (
    !Number.isFinite(balance) || balance <= 0 ||
    !Number.isFinite(entry) || entry <= 0 ||
    !Number.isFinite(stop) || stop <= 0 ||
    entry === stop
  ) {
    return { ok: false, reason: "INVALID_INPUT" };
  }

  const filters = getOrderFilters(symbolInfo);

  if (
    !filters.stepSize || !filters.minQty ||
    filters.minNotional <= 0
  ) {
    return { ok: false, reason: "INVALID_EXCHANGE_FILTERS" };
  }

  const distance = Math.abs(entry - stop);

  const riskBudget = balance * config.risk.maxLossPct;
  const marginCap = balance * config.risk.maxMarginPerTradePct;
  const totalMarginCap = balance * config.risk.maxTotalMarginPct;

  // Pozisyon miktarını önce maksimum zarar sınırına göre belirle.
  const maxQty = floorStep(riskBudget / distance, filters.stepSize);

  // Binance minimum miktar ve nominal şartları.
  const minQtyByNotional = ceilStep(
    filters.minNotional / entry,
    filters.stepSize
  );

  const minimumQty = Math.max(
    filters.minQty,
    minQtyByNotional
  );

  if (maxQty + 1e-12 < minimumQty) {
    return {
      ok: false,
      reason: "MINIMUM_ORDER_EXCEEDS_MAX_LOSS_BUDGET",
      riskBudget,
      minimumQty,
      maxQty
    };
  }

  const quantity = formatStep(maxQty, filters.stepSize);
  const notional = quantity * entry;
  const estimatedStopLoss = quantity * distance;

  // Gerçek kaldıraç ihtiyacı teminat sınırına göre hesaplanır.
  const requiredLeverage = Math.max(
    config.leverage.minimum,
    Math.ceil(notional / marginCap)
  );

  // Binance'in ilgili nominal tutar için izin verdiği kademe.
  const bracket = getMaximumLeverage(brackets, notional);

  if (!bracket) {
    return { ok: false, reason: "LEVERAGE_BRACKET_NOT_FOUND" };
  }

  if (bracket.maxLeverage < config.leverage.minimum) {
    return {
      ok: false,
      reason: "BINANCE_LEVERAGE_BELOW_MINIMUM",
      exchangeMaximum: bracket.maxLeverage
    };
  }

  if (requiredLeverage > bracket.maxLeverage) {
    return {
      ok: false,
      reason: "REQUIRED_LEVERAGE_EXCEEDS_BINANCE_LIMIT",
      requiredLeverage,
      exchangeMaximum: bracket.maxLeverage
    };
  }

  const requiredMargin = notional / requiredLeverage;
  currentTotalMargin = Number(currentTotalMargin);

  if (requiredMargin > marginCap + 1e-10) {
    return { ok: false, reason: "TRADE_MARGIN_LIMIT_EXCEEDED" };
  }

  if (
    currentTotalMargin + requiredMargin >
    totalMarginCap + 1e-10
  ) {
    return { ok: false, reason: "TOTAL_MARGIN_LIMIT_EXCEEDED" };
  }

  if (estimatedStopLoss > riskBudget + 1e-10) {
    return { ok: false, reason: "MAX_LOSS_LIMIT_EXCEEDED" };
  }

  if (notional < filters.minNotional) {
    return { ok: false, reason: "MINIMUM_NOTIONAL_NOT_MET" };
  }

  return {
    ok: true,
    quantity,
    notional,
    leverage: requiredLeverage,
    exchangeMaximumLeverage: bracket.maxLeverage,
    requiredMargin,
    marginCap,
    riskBudget,
    estimatedStopLoss,
    estimatedLossPct: estimatedStopLoss / balance * 100
  };
}

module.exports = {
  getOrderFilters,
  getMaximumLeverage,
  calculateLevels,
  calculateQuantity,
  calculateTradePlan,
  floorStep,
  ceilStep,
  formatStep
};
