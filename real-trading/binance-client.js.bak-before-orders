require("dotenv").config();

const crypto = require("crypto");
const BASE_URL = "https://fapi.binance.com";

function credentials() {
  const key = process.env.BINANCE_API_KEY;
  const secret = process.env.BINANCE_API_SECRET;

  if (!key || !secret) {
    throw new Error("Binance API bilgileri eksik.");
  }

  return { key, secret };
}async function request(method, path, params = {}, signed = false) {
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
    BASE_URL + path + (suffix ? "?" + suffix : ""),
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

async function getPositionMode() {
  return request("GET", "/fapi/v1/positionSide/dual", {}, true);
}

async function getOpenOrders(symbol) {
  return request("GET", "/fapi/v1/openOrders", symbol ? { symbol } : {}, true);
}

async function getOrder(symbol, orderId) {
  return request("GET", "/fapi/v1/order", { symbol, orderId }, true);
}

async function getOpenAlgoOrders(symbol) {
  return request("GET", "/fapi/v1/openAlgoOrders", symbol ? { symbol } : {}, true);
}

async function getAlgoOrder(symbol, algoId) {
  return request("GET", "/fapi/v1/algoOrder", { symbol, algoId }, true);
}

module.exports = {
  getServerTime,
  getAccount,
  getPositions,
  getExchangeInfo,
  getLeverageBrackets,
  getPositionMode,
  getOpenOrders,
  getOrder,
  getOpenAlgoOrders,
  getAlgoOrder
};
