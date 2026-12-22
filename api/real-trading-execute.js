const crypto = require("crypto");
const config = require("../real-trading/config");
const { executeSignal } = require("../real-trading/executor");

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "POST_REQUIRED" });
  }

  const secret = process.env.REAL_TRADING_API_SECRET;
  const auth = req.headers.authorization || "";
  const supplied = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  if (!secret || !safeEqual(supplied, secret)) {
    return res.status(401).json({ ok: false, error: "UNAUTHORIZED" });
  }

  const demoEnabled =
    process.env.BINANCE_FUTURES_ENV === "demo" &&
    process.env.REAL_TRADING_DEMO_EXECUTION_ENABLED === "true";

  const liveEnabled =
    process.env.BINANCE_FUTURES_ENV === "live" &&
    config.liveTrading === true &&
    process.env.REAL_TRADING_EXECUTION_ENABLED === "true";

  if (!demoEnabled && !liveEnabled) {
    return res.status(423).json({
      ok: false,
      error: "LIVE_EXECUTION_DISABLED"
    });
  }

  try {
    const result = await executeSignal(req.body || {});
    return res.status(200).json(result);
  } catch (error) {
    const message = String(error.code || error.message || "EXECUTION_FAILED");
    const lockHeld = error.lockHeld === true;

    const status =
      message === "ENTRY_RESULT_UNKNOWN" ? 503 :
      message.includes("DUPLICATE_SIGNAL") || message.includes("TRADING_LOCKED") ? 409 :
      message.includes("LIVE_EXECUTION_DISABLED") ? 423 :
      lockHeld ? 503 : 400;

    return res.status(status).json({
      ok: false,
      error: lockHeld ? "EXECUTION_REQUIRES_RECONCILIATION" : message,
      lockHeld,
      manualReconciliationRequired: lockHeld
    });
  }
};
