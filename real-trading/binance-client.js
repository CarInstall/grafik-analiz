require("dotenv").config();

const crypto = require("crypto");

function getBaseUrl() {
  const env = process.env.BINANCE_FUTURES_ENV;
  if (env === "demo") return "https://demo-fapi.binance.com";
  if (env === "live") return "https://fapi.binance.com";
  throw new Error("BINANCE_FUTURES_ENV demo veya live olarak ayarlanmalı.");
}

function credentials() {
  const demo = process.env.BINANCE_FUTURES_ENV === "demo";
  getBaseUrl();
  const key = process.env[demo ? "BINANCE_DEMO_API_KEY" : "BINANCE_API_KEY"];
  const secret = process.env[demo ? "BINANCE_DEMO_API_SECRET" : "BINANCE_API_SECRET"];

  if (!key || !secret) {
    throw new Error("Binance API bilgileri eksik.");
  }

  return { key, secret };
}

async function request(method, path, params = {}, signed = false) {
  const headers = { Accept: "application/json" };
  const query = new URLSearchParams();

  if (signed) {
    const { key, secret } = credentials();

    query.set("recvWindow", "5000");
    query.set("timestamp", String(Date.now()));

    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        query.set(name, String(value));
      }
    }

    const signature = crypto
      .createHmac("sha256", secret)
      .update(query.toString())
      .digest("hex");

    query.set("signature", signature);
    headers["X-MBX-APIKEY"] = key;
  } else {
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        query.set(name, String(value));
      }
    }
  }

  const suffix = query.toString();

  const response = await fetch(
    getBaseUrl() + path + (suffix ? "?" + suffix : ""),
    {
      method,
      headers,
      signal: AbortSignal.timeout(12000)
    }
  );

  const raw = await response.text();
  let data;

  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Binance geçersiz JSON yanıtı: HTTP " + response.status);
  }

  if (!response.ok || (data && Number(data.code) < 0)) {
    throw new Error(
      "Binance API " + response.status + ": " +
      (data.msg || "İstek başarısız")
    );
  }

  return data;
}
async function getServerTime() {
  return request("GET", "/fapi/v1/time");
}

async function getMarkPrice(symbol) {
  if (!/^[A-Z0-9]{3,30}$/.test(symbol || "")) throw new Error("Geçersiz sembol.");
  return request("GET", "/fapi/v1/premiumIndex", { symbol });
}

async function getMarkPrice(symbol) {
  if (!/^[A-Z0-9]{3,30}$/.test(symbol || "")) throw new Error("Geçersiz sembol.");
  return request("GET", "/fapi/v1/premiumIndex", { symbol });
}

async function getAccount() {
  return request("GET", "/fapi/v2/account", {}, true);
}

async function getPositions() {
  return request("GET", "/fapi/v2/positionRisk", {}, true);
}

async function getExchangeInfo() {
  return request("GET", "/fapi/v1/exchangeInfo");
}

async function getLeverageBrackets(symbol) {
  return request(
    "GET",
    "/fapi/v1/leverageBracket",
    symbol ? { symbol } : {},
    true
  );
}

async function getSymbolConfig(symbol) {
  if (!/^[A-Z0-9]{3,30}$/.test(symbol || "")) {
    throw new Error("Geçersiz sembol.");
  }
  return request("GET", "/fapi/v1/symbolConfig", { symbol }, true);
}

async function getPositionMode() {
  return request("GET", "/fapi/v1/positionSide/dual", {}, true);
}

async function getOpenOrders(symbol) {
  return request("GET", "/fapi/v1/openOrders", symbol ? { symbol } : {}, true);
}

async function getOrder(symbol, orderId) {
  return request("GET", "/fapi/v1/order", { symbol, orderId }, true);
}

async function getOrderByClientId(symbol, origClientOrderId) {
  if (!/^[A-Z0-9]{3,30}$/.test(symbol || "")) throw new Error("Geçersiz sembol.");
  if (typeof origClientOrderId !== "string" || !origClientOrderId) throw new Error("Geçersiz client order ID.");
  return request("GET", "/fapi/v1/order", { symbol, origClientOrderId }, true);
}

async function getOpenAlgoOrders(symbol) {
  return request("GET", "/fapi/v1/openAlgoOrders", symbol ? { symbol } : {}, true);
}

async function getAlgoOrder(algoId) {
  if (!Number.isInteger(Number(algoId)) || Number(algoId) <= 0) throw new Error("Geçersiz algoId.");
  return request("GET", "/fapi/v1/algoOrder", { algoId: Number(algoId) }, true);
}

async function getAlgoOrderByClientId(clientAlgoId) {
  if (
    typeof clientAlgoId !== "string" ||
    !/^[.A-Z:/a-z0-9_-]{1,36}$/.test(clientAlgoId)
  ) {
    throw new Error("Geçersiz clientAlgoId.");
  }
  return request("GET", "/fapi/v1/algoOrder", { clientAlgoId }, true);
}

async function cancelOrder(symbol, orderId) {
  if (!/^[A-Z0-9]{3,30}$/.test(symbol || "")) {
    throw new Error("Geçersiz iptal sembolü.");
  }
  if (!Number.isInteger(Number(orderId)) || Number(orderId) <= 0) {
    throw new Error("Geçersiz orderId.");
  }
  return request("DELETE", "/fapi/v1/order", {
    symbol,
    orderId
  }, true);
}

async function cancelAlgoOrder(algoId) {
  if (!Number.isInteger(Number(algoId)) || Number(algoId) <= 0) {
    throw new Error("Geçersiz algoId.");
  }
  return request("DELETE", "/fapi/v1/algoOrder", {
    algoId: Number(algoId)
  }, true);
}

async function cancelAlgoOrderByClientId(clientAlgoId) {
  if (
    typeof clientAlgoId !== "string" ||
    !/^[.A-Z:/a-z0-9_-]{1,36}$/.test(clientAlgoId)
  ) {
    throw new Error("Geçersiz clientAlgoId.");
  }
  return request("DELETE", "/fapi/v1/algoOrder", { clientAlgoId }, true);
}

async function setMarginType(symbol, marginType = "CROSSED") {
  if (marginType !== "CROSSED") throw new Error("Yalnızca CROSS teminat desteklenir.");
  return request("POST", "/fapi/v1/marginType", { symbol, marginType }, true);
}

async function setLeverage(symbol, leverage) {
  if (!Number.isInteger(leverage) || leverage < 40) {
    throw new Error("Kaldıraç en az 40 ve tam sayı olmalıdır.");
  }

  const result = await request(
    "POST",
    "/fapi/v1/leverage",
    { symbol, leverage },
    true
  );

  if (
    !result ||
    result.symbol !== symbol ||
    Number(result.leverage) !== leverage
  ) {
    throw new Error("LEVERAGE_CONFIRMATION_FAILED");
  }

  return result;
}

async function createOrder(params) {
  if (!params || typeof params !== "object") {
    throw new Error("Geçersiz emir parametreleri.");
  }

  if (!/^[A-Z0-9]{3,30}$/.test(params.symbol || "")) {
    throw new Error("Geçersiz emir sembolü.");
  }

  if (!["BUY", "SELL"].includes(params.side)) {
    throw new Error("Geçersiz MARKET emir yönü.");
  }

  if (params.type !== "MARKET") {
    throw new Error("Yalnızca MARKET emirlerine izin verilir.");
  }

  const quantity = Number(params.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error("MARKET emir miktarı pozitif olmalıdır.");
  }

  if (params.positionSide && params.positionSide !== "BOTH") {
    throw new Error("Yalnızca One-way Mode desteklenir.");
  }

  if (params.closePosition !== undefined || params.price !== undefined ||
      params.stopPrice !== undefined || params.timeInForce !== undefined) {
    throw new Error("MARKET emrinde desteklenmeyen parametre.");
  }

  return request("POST", "/fapi/v1/order", {
    symbol: params.symbol,
    side: params.side,
    type: "MARKET",
    quantity: String(quantity),
    positionSide: "BOTH",
    ...(params.reduceOnly === true ? { reduceOnly: "true" } : {}),
    ...(params.newClientOrderId ? { newClientOrderId: params.newClientOrderId } : {}),
    newOrderRespType: "RESULT"
  }, true);
}

async function createAlgoOrder(params) {
  if (!params || params.algoType !== "CONDITIONAL") {
    throw new Error("Geçersiz koşullu emir türü.");
  }

  if (!/^[A-Z0-9]{3,30}$/.test(params.symbol || "")) {
    throw new Error("Geçersiz sembol.");
  }

  if (!["BUY", "SELL"].includes(params.side)) {
    throw new Error("Geçersiz koruyucu emir yönü.");
  }

  if (!["STOP_MARKET", "TAKE_PROFIT_MARKET"].includes(params.type)) {
    throw new Error("Desteklenmeyen koruyucu emir türü.");
  }

  const triggerPrice = Number(params.triggerPrice);
  if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) {
    throw new Error("Geçersiz tetikleme fiyatı.");
  }

  if (
    params.clientAlgoId !== undefined &&
    (typeof params.clientAlgoId !== "string" ||
     !/^[.A-Z:/a-z0-9_-]{1,36}$/.test(params.clientAlgoId))
  ) {
    throw new Error("Geçersiz clientAlgoId.");
  }

  if (params.type === "STOP_MARKET") {
    if (params.closePosition !== "true" && params.closePosition !== true) {
      throw new Error("Stop Loss tüm pozisyonu kapatmalıdır.");
    }
    if (params.quantity !== undefined || params.reduceOnly !== undefined) {
      throw new Error("closePosition Stop Loss ile quantity/reduceOnly kullanılamaz.");
    }
  }

  if (params.type === "TAKE_PROFIT_MARKET") {
    const quantity = Number(params.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Take Profit miktarı geçersiz.");
    }
    if (params.reduceOnly !== "true" && params.reduceOnly !== true) {
      throw new Error("Take Profit yalnızca reduceOnly olmalıdır.");
    }
    if (params.closePosition === true || params.closePosition === "true") {
      throw new Error("Kısmi Take Profit closePosition kullanamaz.");
    }
  }

  if (params.positionSide && params.positionSide !== "BOTH") {
    throw new Error("Yalnızca One-way Mode desteklenir.");
  }

  return request("POST", "/fapi/v1/algoOrder", {
    ...params,
    positionSide: "BOTH",
    workingType: params.workingType || "MARK_PRICE"
  }, true);
}

module.exports = {
  getServerTime,
  getMarkPrice,
  getMarkPrice,
  getAccount,
  getPositions,
  getExchangeInfo,
  getLeverageBrackets,
  getSymbolConfig,
  getPositionMode,
  getOpenOrders,
  getOrder,
  getOrderByClientId,
  getOpenAlgoOrders,
  getAlgoOrder,
  getAlgoOrderByClientId,
  cancelOrder,
  cancelAlgoOrder,
  cancelAlgoOrderByClientId,
  setMarginType,
  setLeverage,
  createOrder,
  createAlgoOrder
};
