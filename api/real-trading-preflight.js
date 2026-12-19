const crypto = require("crypto");
const config = require("../real-trading/config");
const client = require("../real-trading/binance-client");
const risk = require("../real-trading/risk");
const { checkPreflight } = require("../real-trading/preflight");

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      ok: false,
      error: "POST_REQUIRED"
    });
  }

  const secret = process.env.REAL_TRADING_API_SECRET;
  const auth = req.headers.authorization || "";
  const supplied = auth.startsWith("Bearer ")
    ? auth.slice(7)
    : "";

  if (!secret || !safeEqual(supplied, secret)) {
    return res.status(401).json({
      ok: false,
      error: "UNAUTHORIZED"
    });
  }

  try {
    const body = req.body || {};
    const symbol = String(body.symbol || "").toUpperCase();
    const direction = String(body.direction || "").toUpperCase();
    const source = String(body.source || "");
    const entry = Number(body.entry);

    if (source !== "Binance") {
      return res.status(400).json({
        ok: false,
        error: "SOURCE_NOT_ALLOWED",
        receivedSource: source || null,
        requiredSource: "Binance"
      });
    }
    const candleTime = Number(body.candleTime);

    if (
      !/^[A-Z0-9]{2,30}USDT$/.test(symbol) ||
      !["LONG", "SHORT"].includes(direction) ||
      !Number.isFinite(entry) ||
      entry <= 0 ||
      body.confirmed !== true ||
      body.timeframe !== "15m" ||
      !Number.isFinite(candleTime) ||
      candleTime <= 0
    ) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_OR_UNCONFIRMED_SIGNAL"
      });
    }

    const [account, exchangeInfo, bracketData] =
      await Promise.all([
        client.getAccount(),
        client.getExchangeInfo(),
        client.getLeverageBrackets(symbol)
      ]);

    const symbolInfo = exchangeInfo.symbols.find(
      item => item.symbol === symbol &&
        item.status === "TRADING" &&
        item.contractType === "PERPETUAL" &&
        item.quoteAsset === "USDT"
    );

    if (!symbolInfo) {
      return res.status(400).json({
        ok: false,
        error: "SYMBOL_NOT_AVAILABLE"
      });
    }

    const levels = risk.calculateLevels(direction, entry);
    const balance = Number(account.availableBalance);
    const currentMargin = Number(account.totalInitialMargin || 0);

    const bracketRow = Array.isArray(bracketData)
      ? bracketData.find(item => item.symbol === symbol)
      : bracketData;

    if (!bracketRow) {
      return res.status(400).json({
        ok: false,
        error: "LEVERAGE_BRACKET_NOT_FOUND"
      });
    }

    const tradePlan = risk.calculateTradePlan({
      entry,
      stop: levels.stop,
      availableBalance: balance,
      symbolInfo,
      brackets: bracketRow.brackets || bracketRow,
      currentTotalMargin: currentMargin
    });

    if (!tradePlan.ok) {
      return res.status(200).json({
        ok: false,
        stage: "RISK_CHECK",
        symbol,
        direction,
        levels,
        tradePlan,
        liveTradingEnabled: config.liveTrading
      });
    }

    const preflight = await checkPreflight({
      symbol,
      direction,
      tradePlan
    });

    return res.status(200).json({
      ok: preflight.ok,
      stage: "PREFLIGHT",
      symbol,
      direction,
      timeframe: "15m",
      candleTime,
      entry,
      levels,
      tradePlan,
      preflight,
      liveTradingEnabled: config.liveTrading,
      orderSent: false
    });
  } catch (error) {
    return res.status(502).json({
      ok: false,
      error: "PREFLIGHT_FAILED",
      message: error.message
    });
  }
};
