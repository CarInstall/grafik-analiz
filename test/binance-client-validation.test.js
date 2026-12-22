const test = require("node:test");
const assert = require("node:assert/strict");
const client = require("../real-trading/binance-client");

test("Geçersiz algoType reddedilir", async () => {
  await assert.rejects(
    client.createAlgoOrder({ algoType: "NORMAL" }),
    /Geçersiz koşullu emir/
  );
});

test("Geçersiz sembol reddedilir", async () => {
  await assert.rejects(
    client.createAlgoOrder({
      algoType: "CONDITIONAL",
      symbol: "BTC/USDT",
      side: "SELL",
      type: "STOP_MARKET",
      triggerPrice: 90000,
      closePosition: true
    }),
    /Geçersiz sembol/
  );
});

test("Geçersiz emir yönü reddedilir", async () => {
  await assert.rejects(
    client.createAlgoOrder({
      algoType: "CONDITIONAL",
      symbol: "BTCUSDT",
      side: "LONG",
      type: "STOP_MARKET",
      triggerPrice: 90000,
      closePosition: true
    }),
    /Geçersiz koruyucu emir yönü/
  );
});

test("Sıfır tetikleme fiyatı reddedilir", async () => {
  await assert.rejects(
    client.createAlgoOrder({
      algoType: "CONDITIONAL",
      symbol: "BTCUSDT",
      side: "SELL",
      type: "STOP_MARKET",
      triggerPrice: 0,
      closePosition: true
    }),
    /Geçersiz tetikleme fiyatı/
  );
});

test("Stop Loss quantity ile birlikte reddedilir", async () => {
  await assert.rejects(
    client.createAlgoOrder({
      algoType: "CONDITIONAL",
      symbol: "BTCUSDT",
      side: "SELL",
      type: "STOP_MARKET",
      triggerPrice: 90000,
      closePosition: true,
      quantity: 0.01
    }),
    /quantity/
  );
});

test("Take Profit sıfır miktarla reddedilir", async () => {
  await assert.rejects(
    client.createAlgoOrder({
      algoType: "CONDITIONAL",
      symbol: "BTCUSDT",
      side: "SELL",
      type: "TAKE_PROFIT_MARKET",
      triggerPrice: 95000,
      quantity: 0,
      reduceOnly: true
    }),
    /miktarı geçersiz/
  );
});

test("MARKET emrinde geçersiz sembol reddedilir", async () => {
  await assert.rejects(
    client.createOrder({
      symbol: "BTC/USDT",
      side: "BUY",
      type: "MARKET",
      quantity: 0.01
    }),
    /Geçersiz emir sembolü/
  );
});

test("MARKET emrinde geçersiz yön reddedilir", async () => {
  await assert.rejects(
    client.createOrder({
      symbol: "BTCUSDT",
      side: "LONG",
      type: "MARKET",
      quantity: 0.01
    }),
    /Geçersiz MARKET emir yönü/
  );
});

test("MARKET dışında emir türü reddedilir", async () => {
  await assert.rejects(
    client.createOrder({
      symbol: "BTCUSDT",
      side: "BUY",
      type: "LIMIT",
      quantity: 0.01
    }),
    /Yalnızca MARKET/
  );
});

test("MARKET emrinde sıfır miktar reddedilir", async () => {
  await assert.rejects(
    client.createOrder({
      symbol: "BTCUSDT",
      side: "BUY",
      type: "MARKET",
      quantity: 0
    }),
    /miktarı pozitif/
  );
});

test("MARKET emrinde negatif miktar reddedilir", async () => {
  await assert.rejects(
    client.createOrder({
      symbol: "BTCUSDT",
      side: "BUY",
      type: "MARKET",
      quantity: -0.01
    }),
    /miktarı pozitif/
  );
});

test("MARKET emrinde Hedge Mode parametresi reddedilir", async () => {
  await assert.rejects(
    client.createOrder({
      symbol: "BTCUSDT",
      side: "BUY",
      type: "MARKET",
      quantity: 0.01,
      positionSide: "LONG"
    }),
    /One-way Mode/
  );
});

test("Binance kaldıraç yanıtı doğruysa kabul edilir, yanlışsa reddedilir", async () => {
  const oldFetch = global.fetch;
  const oldEnv = {
    mode: process.env.BINANCE_FUTURES_ENV,
    key: process.env.BINANCE_DEMO_API_KEY,
    secret: process.env.BINANCE_DEMO_API_SECRET
  };

  let payload = { symbol: "BTCUSDT", leverage: 50 };

  try {
    process.env.BINANCE_FUTURES_ENV = "demo";
    process.env.BINANCE_DEMO_API_KEY = "TEST_KEY";
    process.env.BINANCE_DEMO_API_SECRET = "TEST_SECRET";

    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload)
    });

    const valid = await client.setLeverage("BTCUSDT", 50);
    assert.equal(valid.leverage, 50);

    payload = { symbol: "BTCUSDT", leverage: 40 };
    await assert.rejects(
      client.setLeverage("BTCUSDT", 50),
      /LEVERAGE_CONFIRMATION_FAILED/
    );

    payload = { symbol: "ETHUSDT", leverage: 50 };
    await assert.rejects(
      client.setLeverage("BTCUSDT", 50),
      /LEVERAGE_CONFIRMATION_FAILED/
    );
  } finally {
    global.fetch = oldFetch;

    if (oldEnv.mode === undefined) delete process.env.BINANCE_FUTURES_ENV;
    else process.env.BINANCE_FUTURES_ENV = oldEnv.mode;

    if (oldEnv.key === undefined) delete process.env.BINANCE_DEMO_API_KEY;
    else process.env.BINANCE_DEMO_API_KEY = oldEnv.key;

    if (oldEnv.secret === undefined) delete process.env.BINANCE_DEMO_API_SECRET;
    else process.env.BINANCE_DEMO_API_SECRET = oldEnv.secret;
  }
});
