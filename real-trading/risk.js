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


function calculateTakeProfitQuantities(quantity, symbolInfo) {
  quantity = Number(quantity);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, reason: "INVALID_POSITION_QUANTITY" };
  }

  const filters = getOrderFilters(symbolInfo);
  const step = filters.stepSize;
  const minimum = filters.minQty;

  if (!Number.isFinite(step) || step <= 0 || !minimum) {
    return { ok: false, reason: "INVALID_EXCHANGE_FILTERS" };
  }

  const tp1 = formatStep(floorStep(quantity * 0.40, step), step);
  const tp2 = formatStep(floorStep(quantity * 0.30, step), step);
  const tp3 = formatStep(quantity - tp1 - tp2, step);

  if ([tp1, tp2, tp3].some(q => q + 1e-12 < minimum)) {
    return { ok: false, reason: "TAKE_PROFIT_QUANTITY_BELOW_MINIMUM" };
  }

  const total = formatStep(tp1 + tp2 + tp3, step);

  if (Math.abs(total - quantity) > step * 1e-8) {
    return { ok: false, reason: "TAKE_PROFIT_QUANTITY_MISMATCH" };
  }

  return {
    ok: true,
    tp1,
    tp2,
    tp3,
    total
  };
}

function calculateTradePlan({
  entry,
  stop,
  availableBalance,
  walletBalance = availableBalance,
  symbolInfo,
  brackets,
  currentTotalMargin = 0
}) {
  const available = Number(availableBalance);
  const balance = Number(walletBalance);
  entry = Number(entry);
  stop = Number(stop);

  if (
    !Number.isFinite(balance) || balance <= 0 ||
    !Number.isFinite(available) || available <= 0 ||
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

  // Teminat ve maksimum zarar ayrı ayrı sınırlandırılır.
  const marginCap = balance * config.risk.maxMarginPerTradePct;
  const riskBudget = Math.min(
    marginCap * config.risk.maxLossMarginMultiplier,
    balance * config.risk.maxLossPct
  );
  const totalMarginCap = balance * config.risk.maxTotalMarginPct;

  const minQtyByNotional = ceilStep(
    filters.minNotional / entry,
    filters.stepSize
  );
  const minimumQty = Math.max(filters.minQty, minQtyByNotional);

  const minLeverage = Number(config.leverage.minimum);
  const maxLeverage = Number(config.leverage.maximum);

  if (
    !Number.isInteger(minLeverage) ||
    !Number.isInteger(maxLeverage) ||
    minLeverage <= 0 ||
    maxLeverage < minLeverage
  ) {
    return { ok: false, reason: "INVALID_LEVERAGE_RANGE" };
  }

  let quantity = 0;
  let notional = 0;
  let estimatedStopLoss = 0;
  let selectedLeverage = 0;
  let bracket = null;
  let totalMarginRejected = false;

  // Binance API yanıtındaki ilgili sembolün kaldıraç kademelerini seç.
  const symbolBrackets = Array.isArray(brackets)
    ? (
        brackets.some(row => row && row.symbol === symbolInfo.symbol)
          ? (brackets.find(row => row && row.symbol === symbolInfo.symbol)?.brackets || [])
          : brackets
      )
    : (brackets?.brackets || brackets);

  // Zarar bütçesine göre pozisyon büyüklüğünü belirle.
  // En düşük yeterli kaldıraçtan başlayarak ilerle.
  currentTotalMargin = Number(currentTotalMargin);

  if (!Number.isFinite(currentTotalMargin) || currentTotalMargin < 0) {
    return { ok: false, reason: "INVALID_CURRENT_TOTAL_MARGIN" };
  }

  const maxQtyByLoss = riskBudget / distance;

  for (let candidate = minLeverage; candidate <= maxLeverage; candidate++) {
    const candidateQty = formatStep(
      floorStep(maxQtyByLoss, filters.stepSize),
      filters.stepSize
    );

    if (candidateQty < minimumQty) continue;

    const candidateNotional = candidateQty * entry;
    const candidateRequiredMargin = candidateNotional / candidate;

    if (candidateRequiredMargin > marginCap + 1e-10) continue;

    if (
      currentTotalMargin + candidateRequiredMargin >
      totalMarginCap + 1e-10
    ) {
      totalMarginRejected = true;
      continue;
    }

    const candidateBracket = getMaximumLeverage(
      symbolBrackets,
      candidateNotional
    );

    if (!candidateBracket || candidateBracket.maxLeverage < candidate) {
      continue;
    }

    quantity = candidateQty;
    notional = candidateNotional;
    estimatedStopLoss = quantity * distance;
    selectedLeverage = candidate;
    bracket = candidateBracket;
    break;
  }

  if (!selectedLeverage && totalMarginRejected) {
    return {
      ok: false,
      reason: "TOTAL_MARGIN_LIMIT_EXCEEDED"
    };
  }

  if (!selectedLeverage) {
    return {
      ok: false,
      reason: "NO_VALID_LEVERAGE_OR_MINIMUM_ORDER",
      minimumQty,
      minimumLeverage: minLeverage,
      maximumLeverage: maxLeverage
    };
  }

  if (estimatedStopLoss > riskBudget + 1e-10) {
    return {
      ok: false,
      reason: "MAX_LOSS_LIMIT_EXCEEDED",
      estimatedStopLoss,
      riskBudget,
      marginCap
    };
  }

  if (notional < filters.minNotional) {
    return { ok: false, reason: "MINIMUM_NOTIONAL_NOT_MET" };
  }

  const requiredLeverage = selectedLeverage;
  const requiredMargin = notional / requiredLeverage;
  currentTotalMargin = Number(currentTotalMargin);

  if (requiredMargin > marginCap + 1e-10) {
    return { ok: false, reason: "TRADE_MARGIN_LIMIT_EXCEEDED" };
  }

  if (requiredMargin > available + 1e-10) {
    return { ok: false, reason: "INSUFFICIENT_AVAILABLE_BALANCE" };
  }

  if (
    currentTotalMargin + requiredMargin >
    totalMarginCap + 1e-10
  ) {
    return { ok: false, reason: "TOTAL_MARGIN_LIMIT_EXCEEDED" };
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
  calculateTakeProfitQuantities,
  calculateTradePlan,
  floorStep,
  ceilStep,
  formatStep
};
