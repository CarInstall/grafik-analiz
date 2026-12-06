const json = (data, status = 200) => ({
  statusCode: status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  },
  body: JSON.stringify(data)
});

const BASE = "https://fapi.binance.com";
const ema = (values, period) => {
  if (values.length < period) return null;
  let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
};
const rsi = values => {
  if (values.length < 15) return 50;
  let gains = 0, losses = 0;
  for (let i = values.length - 14; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  return losses ? 100 - 100 / (1 + gains / losses) : 100;
};
async function binance(path) {
  const response = await fetch(BASE + path, { headers: { "Accept": "application/json" } });
  if (!response.ok) throw new Error("Binance API HTTP " + response.status + " (" + path.split("?")[0] + ")");
  return response.json();
}
async function klines(symbol, interval, limit = 100) {
  const rows = await binance("/fapi/v1/klines?symbol=" + encodeURIComponent(symbol) + "&interval=" + interval + "&limit=" + limit);
  const close = rows.map(row => Number(row[4]));
  const volume = rows.map(row => Number(row[5]));
  return { rows, close, volume };
}
async function analyzeSymbol(symbol) {
  const [fourHour, oneHour, fifteen] = await Promise.all([
    klines(symbol, "4h"), klines(symbol, "1h"), klines(symbol, "15m")
  ]);
  const c = fifteen.close, v = fifteen.volume, last = c[c.length - 1];
  const e20 = ema(c, 20), e50 = ema(c, 50);
  const averageVolume = v.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volumeRatio = averageVolume ? v[v.length - 1] / averageVolume : 0;
  const previous = fifteen.rows.slice(-21, -1);
  const high = Math.max(...previous.map(row => Number(row[2])));
  const low = Math.min(...previous.map(row => Number(row[3])));
  const fourHourTrend = fourHour.close.at(-1) > ema(fourHour.close, 20);
  const oneHourTrend = oneHour.close.at(-1) > ema(oneHour.close, 20);
  const momentum = e20 > e50;
  const strength = rsi(c);
  const score = (fourHourTrend ? 25 : -25) + (oneHourTrend ? 20 : -20) +
    (momentum ? 20 : -20) + (last > high ? 20 : last < low ? -20 : 0) +
    (volumeRatio > 1.5 ? 10 : 0) + (strength > 72 ? -10 : strength < 28 ? 10 : 0);
  return {
    symbol, direction: score >= 45 ? "LONG" : score <= -45 ? "SHORT" : "TAKİP",
    score, price: last, change24h: 0, rsi: Number(strength.toFixed(1)),
    volumeRatio: Number(volumeRatio.toFixed(2)), support: low, resistance: high
  };
}
export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    return res.status(204).end();
  }
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Method not allowed" });
  try {
    const [exchangeInfo, tickers] = await Promise.all([
      binance("/fapi/v1/exchangeInfo"), binance("/fapi/v1/ticker/24hr")
    ]);
    const allowed = new Set(exchangeInfo.symbols
      .filter(item => item.status === "TRADING" && item.contractType === "PERPETUAL" && item.quoteAsset === "USDT")
      .map(item => item.symbol));
    const top = tickers.filter(item => allowed.has(item.symbol))
      .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume)).slice(0, 15);
    const results = [];
    for (let i = 0; i < top.length; i += 5) {
      const batch = await Promise.all(top.slice(i, i + 5).map(async ticker => {
        try {
          const result = await analyzeSymbol(ticker.symbol);
          result.change24h = Number(ticker.priceChangePercent);
          result.quoteVolume = Number(ticker.quoteVolume);
          return result;
        } catch (error) {
          return { symbol: ticker.symbol, error: error.message };
        }
      }));
      results.push(...batch.filter(Boolean));
    }
    const valid = results.filter(item => !item.error)
      .sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    return res.status(200).json({ ok: true, source: "Binance USD-M Futures via Vercel", results: valid, failed: results.length - valid.length, updatedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message || "Binance bağlantı hatası", source: "Vercel serverless proxy" });
  }
}