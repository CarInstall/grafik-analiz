function roundToTick(price, tickSize, upward) {
  price = Number(price);
  tickSize = Number(tickSize);

  if (
    !Number.isFinite(price) || price <= 0 ||
    !Number.isFinite(tickSize) || tickSize <= 0
  ) {
    throw new Error("INVALID_TICK_INPUT");
  }

  const decimals = Math.max(
    0,
    (String(tickSize).split(".")[1] || "").length
  );

  const units = price / tickSize;
  const rounded = upward
    ? Math.ceil(units - 1e-10)
    : Math.floor(units + 1e-10);

  return Number((rounded * tickSize).toFixed(decimals));
}

function roundLevelsToTick(direction, levels, tickSize) {
  if (!["LONG", "SHORT"].includes(direction)) {
    throw new Error("INVALID_DIRECTION");
  }

  const upward = direction === "LONG";
  const result = {};

  for (const key of ["stop", "tp1", "tp2", "tp3"]) {
    result[key] = roundToTick(levels[key], tickSize, upward);
  }

  return result;
}

function validateActualFillRisk({
  direction,
  executedQty,
  averagePrice,
  stopPrice,
  riskBudget
}) {
  if (
    !["LONG", "SHORT"].includes(direction) ||
    !Number.isFinite(Number(executedQty)) || Number(executedQty) <= 0 ||
    !Number.isFinite(Number(averagePrice)) || Number(averagePrice) <= 0 ||
    !Number.isFinite(Number(stopPrice)) || Number(stopPrice) <= 0 ||
    !Number.isFinite(Number(riskBudget)) || Number(riskBudget) <= 0
  ) {
    return { ok: false, reason: "INVALID_ACTUAL_FILL_RISK_INPUT" };
  }

  const qty = Number(executedQty);
  const entry = Number(averagePrice);
  const stop = Number(stopPrice);

  if (
    (direction === "LONG" && stop >= entry) ||
    (direction === "SHORT" && stop <= entry)
  ) {
    return { ok: false, reason: "INVALID_STOP_DIRECTION" };
  }

  const estimatedStopLoss = qty * Math.abs(entry - stop);

  return {
    ok: estimatedStopLoss <= Number(riskBudget) + 1e-10,
    reason: estimatedStopLoss <= Number(riskBudget) + 1e-10
      ? null
      : "ACTUAL_FILL_RISK_LIMIT_EXCEEDED",
    estimatedStopLoss,
    riskBudget: Number(riskBudget)
  };
}

function getEmergencyCloseSide(positionAmt) {
  const amount = Number(positionAmt);

  if (!Number.isFinite(amount) || amount === 0) {
    throw new Error("EMERGENCY_POSITION_AMOUNT_INVALID");
  }

  return amount > 0 ? "SELL" : "BUY";
}

module.exports = {
  roundToTick,
  roundLevelsToTick,
  validateActualFillRisk,
  getEmergencyCloseSide
};
