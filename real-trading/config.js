module.exports = Object.freeze({
  liveTrading: process.env.LIVE_TRADING === "true",

  strategy: {
    timeframe: "15m",
    keyValue: 3,
    atrPeriod: 10,
    confirmedCandlesOnly: true
  },

  risk: {
    stopLossPct: 0.015,
    takeProfitsPct: [0.02, 0.025, 0.03],
    takeProfitFractions: [0.40, 0.30, 0.30],
    maxOpenPositions: 3,
    maxConcurrentPositions: 1,
    maxMarginPerTradePct: 0.05,
    maxTotalMarginPct: 0.20,
    maxLossMarginMultiplier: 2,
    maxLossPct: 0.05
  },

  leverage: {
    minimum: 40,
    maximum: 67,
    marginType: "CROSSED"
  },

  execution: {
    requireExchangeConfirmation: true,
    rejectDuplicateSignals: true,
    requireProtectiveStop: true,
    closeOnlyOrders: true
  }
});
