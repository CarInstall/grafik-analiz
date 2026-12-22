const test = require("node:test");
const assert = require("node:assert/strict");

const client = require("../real-trading/binance-client");
const { checkPreflight } = require("../real-trading/preflight");

const symbol = "BTCUSDT";

const validAccount = {
  totalWalletBalance: "5000",
  availableBalance: "5000",
  totalInitialMargin: "0"
};

const validPositions = [];

const validMode = {
  dualSidePosition: false
};

const validSymbolConfig = [{
  symbol,
  marginType: "CROSSED"
}];

const validExchangeInfo = {
  symbols: [{
    symbol,
    status: "TRADING",
    contractType: "PERPETUAL",
    quoteAsset: "USDT",
    filters: [
      { filterType: "PRICE_FILTER", tickSize: "0.01" },
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
      { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
      { filterType: "MIN_NOTIONAL", notional: "5" }
    ]
  }]
};

const validTradePlan = {
  ok: true,
  leverage: 40,
  exchangeMaximumLeverage: 125,
  quantity: 1,
  estimatedStopLoss: 10,
  riskBudget: 250,
  requiredMargin: 100,
  marginCap: 250
};

async function runPreflight(overrides = {}) {
  const original = {
    getAccount: client.getAccount,
    getPositions: client.getPositions,
    getPositionMode: client.getPositionMode,
    getOpenOrders: client.getOpenOrders,
    getOpenAlgoOrders: client.getOpenAlgoOrders,
    getSymbolConfig: client.getSymbolConfig,
    getExchangeInfo: client.getExchangeInfo
  };

  const data = {
    account: validAccount,
    positions: validPositions,
    mode: validMode,
    orders: [],
    algoOrders: [],
    symbolConfigs: validSymbolConfig,
    exchangeInfo: validExchangeInfo,
    ...overrides
  };

  client.getAccount = async () => data.account;
  client.getPositions = async () => data.positions;
  client.getPositionMode = async () => data.mode;
  client.getOpenOrders = async (...args) => {
    assert.equal(args.length, 0, "Açık emir kontrolü hesap genelinde yapılmalı");
    return data.orders;
  };
  client.getOpenAlgoOrders = async (...args) => {
    assert.equal(args.length, 0, "Algo emir kontrolü hesap genelinde yapılmalı");
    return data.algoOrders;
  };
  client.getSymbolConfig = async () => data.symbolConfigs;
  client.getExchangeInfo = async () => data.exchangeInfo;

  try {
    return await checkPreflight({
      symbol,
      direction: "LONG",
      tradePlan: validTradePlan
    });
  } finally {
    Object.assign(client, original);
  }
}

test("Geçerli Binance koşullarında Preflight başarılı olur", async () => {
  const result = await runPreflight();

  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.equal(result.marginType, "CROSSED");
  assert.equal(result.positionSide, "BOTH");
});

test("Hatalı hesap bakiyesi Preflight kontrolünü durdurur", async () => {
  const result = await runPreflight({
    account: {
      ...validAccount,
      availableBalance: "NaN"
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.failures[0], "BINANCE_READ_CHECK_FAILED");
  assert.equal(result.error, "INVALID_BINANCE_ACCOUNT_BALANCES");
});

test("Hedge Mode açıksa işlem reddedilir", async () => {
  const result = await runPreflight({
    mode: { dualSidePosition: true }
  });

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("ONE_WAY_MODE_REQUIRED"));
});

test("Başka sembolde açık emir varsa işlem reddedilir", async () => {
  const result = await runPreflight({
    orders: [{ symbol: "ETHUSDT", orderId: 123 }]
  });

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("OPEN_ORDERS_EXIST"));
});

test("Açık algoritmik emir varsa işlem reddedilir", async () => {
  const result = await runPreflight({
    algoOrders: [{ symbol: "ETHUSDT", algoId: 456 }]
  });

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("OPEN_ALGO_ORDERS_EXIST"));
});

test("CROSS olmayan sembol teminat ayarında işlem reddedilir", async () => {
  const result = await runPreflight({
    symbolConfigs: [{
      symbol,
      marginType: "ISOLATED"
    }]
  });

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("SYMBOL_NOT_CROSSED"));
});

test("Toplam teminat limiti aşılırsa işlem reddedilir", async () => {
  const result = await runPreflight({
    account: {
      ...validAccount,
      totalInitialMargin: "950"
    }
  });

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("TOTAL_MARGIN_LIMIT_EXCEEDED"));
});

test("Aynı sembolde açık pozisyon varsa işlem reddedilir", async () => {
  const result = await runPreflight({
    positions: [{
      symbol,
      positionAmt: "0.01"
    }]
  });

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("MAX_OPEN_POSITIONS_REACHED"));
  assert.ok(result.failures.includes("SYMBOL_POSITION_ALREADY_OPEN"));
});
