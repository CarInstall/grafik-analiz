const test = require("node:test");
const assert = require("node:assert/strict");
const client = require("../real-trading/binance-client");
const { emergencyClose } = require("../real-trading/executor");

function mockClient(overrides) {
  const originals = {};
  for (const key of Object.keys(overrides)) {
    originals[key] = client[key];
    client[key] = overrides[key];
  }
  return () => {
    for (const [key, value] of Object.entries(originals)) {
      client[key] = value;
    }
  };
}

test("Pozisyon zaten kapalıysa yeni MARKET emri göndermez", async () => {
  let orderCalls = 0;
  const restore = mockClient({
    getPositions: async () => [],
    createOrder: async () => {
      orderCalls++;
      throw new Error("Beklenmeyen emir");
    },
    getOpenAlgoOrders: async () => [],
    cancelAlgoOrder: async () => {
      throw new Error("Beklenmeyen iptal");
    }
  });

  try {
    const result = await emergencyClose("BTCUSDT", "LONG");
    assert.equal(result.flat, true);
    assert.equal(orderCalls, 0);
  } finally {
    restore();
  }
});

test("Algo emir yanıtı dizi değilse güvenli şekilde durur", async () => {
  const restore = mockClient({
    getPositions: async () => [],
    getOpenAlgoOrders: async () => ({ error: "invalid response" })
  });

  try {
    await assert.rejects(
      emergencyClose("BTCUSDT", "LONG")
    );
  } finally {
    restore();
  }
});

test("Pozisyon kapatma doğrulanamazsa başarı dönmez", async () => {
  let positionReads = 0;
  const restore = mockClient({
    getPositions: async () => {
      positionReads++;
      return [{
        symbol: "BTCUSDT",
        positionAmt: "0.01"
      }];
    },
    createOrder: async () => ({
      status: "NEW",
      executedQty: "0"
    }),
    getOpenAlgoOrders: async () => []
  });

  try {
    await assert.rejects(
      emergencyClose("BTCUSDT", "LONG")
    );
  } finally {
    restore();
  }
});

test("FILLED kapatma emri ve sıfır pozisyon doğrulanınca başarılı olur", async () => {
  let orderCalls = 0;
  let positionReads = 0;
  const restore = mockClient({
    getPositions: async () => {
      positionReads++;
      return [{
        symbol: "BTCUSDT",
        positionAmt: positionReads === 1 ? "0.01" : "0"
      }];
    },
    createOrder: async params => {
      orderCalls++;
      assert.equal(params.side, "SELL");
      assert.equal(params.reduceOnly, true);
      assert.ok(params.newClientOrderId);
      return {
        status: "FILLED",
        executedQty: "0.01",
        avgPrice: "90000"
      };
    },
    getOpenAlgoOrders: async () => [],
    cancelAlgoOrder: async () => ({})
  });

  try {
    const result = await emergencyClose("BTCUSDT", "LONG");
    assert.equal(result.flat, true);
    assert.equal(orderCalls, 1);
  } finally {
    restore();
  }
});

test("MARKET yanıtı kaybolursa aynı clientOrderId ile sorgular, ikinci emir göndermez", async () => {
  let orderCalls = 0;
  let lookupCalls = 0;
  let positionReads = 0;
  let submittedClientOrderId;

  const restore = mockClient({
    getPositions: async () => {
      positionReads++;
      return [{
        symbol: "BTCUSDT",
        positionAmt: positionReads === 1 ? "0.01" : "0"
      }];
    },
    createOrder: async params => {
      orderCalls++;
      submittedClientOrderId = params.newClientOrderId;
      throw new Error("NETWORK_TIMEOUT");
    },
    getOrderByClientId: async (symbol, clientOrderId) => {
      lookupCalls++;
      assert.equal(symbol, "BTCUSDT");
      assert.equal(clientOrderId, submittedClientOrderId);
      return {
        status: "FILLED",
        executedQty: "0.01",
        avgPrice: "90000"
      };
    },
    getOpenAlgoOrders: async () => [],
    cancelAlgoOrder: async () => ({})
  });

  try {
    const result = await emergencyClose("BTCUSDT", "LONG");
    assert.equal(result.flat, true);
    assert.equal(orderCalls, 1);
    assert.equal(lookupCalls, 1);
  } finally {
    restore();
  }
});

test("Kısmi dolum acil kapatmayı başarılı saymaz", async () => {
  let orderCalls = 0;
  const restore = mockClient({
    getPositions: async () => [{
      symbol: "BTCUSDT",
      positionAmt: "0.01"
    }],
    createOrder: async () => {
      orderCalls++;
      return {
        status: "PARTIALLY_FILLED",
        executedQty: "0.005",
        avgPrice: "90000"
      };
    }
  });

  try {
    await assert.rejects(
      emergencyClose("BTCUSDT", "LONG"),
      /EMERGENCY_CLOSE_NOT_FILLED/
    );
    assert.equal(orderCalls, 1);
  } finally {
    restore();
  }
});

test("Kapatma emri ve emir sorgusu başarısızsa sonuç belirsiz kalır", async () => {
  let orderCalls = 0;
  let lookupCalls = 0;
  const restore = mockClient({
    getPositions: async () => [{
      symbol: "BTCUSDT",
      positionAmt: "0.01"
    }],
    createOrder: async () => {
      orderCalls++;
      throw new Error("NETWORK_TIMEOUT");
    },
    getOrderByClientId: async () => {
      lookupCalls++;
      throw new Error("LOOKUP_FAILED");
    }
  });

  try {
    await assert.rejects(
      emergencyClose("BTCUSDT", "LONG"),
      /EMERGENCY_CLOSE_RESULT_UNKNOWN/
    );
    assert.equal(orderCalls, 1);
    assert.equal(lookupCalls, 1);
  } finally {
    restore();
  }
});
