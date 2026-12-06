const EMA = (values, period) => {
  if (values.length < period) return null;
  let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
};
const RSI = values => {
  if (values.length < 15) return 50;
  let gains = 0, losses = 0;
  for (let i = values.length - 14; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  return losses ? 100 - 100 / (1 + gains / losses) : 100;
};
async function bybit(path) {
  const response = await fetch("https://api.bybit.com" + path, {
    headers: { "Accept": "application/json" }
  });
  if (!response.ok) throw new Error("Bybit API HTTP " + response.status + " (" + path.split("?")[0] + ")");
  const data = await response.json();
  if (data.retCode !== 0) throw new Error("Bybit API " + data.retCode + ": " + data.retMsg);
  return data.result;
}
async function candles(symbol, interval) {
  const result = await bybit("/v5/market/kline?category=linear&symbol=" +
    encodeURIComponent(symbol) + "&interval=" + interval + "&limit=100");
  const rows = result.list.slice().reverse();
  return {
    rows,
    close: rows.map(row => Number(row[4])),
    volume: rows.map(row => Number(row[5]))
  };
}
async function analyze(symbol, ticker) {
  const [h4, h1, m15] = await Promise.all([
    candles(symbol, "240"), candles(symbol, "60"), candles(symbol, "15")
  ]);
  const close = m15.close, volume = m15.volume;
  const price = Number(ticker.lastPrice);
  const ema20 = EMA(close, 20), ema50 = EMA(close, 50);
  const averageVolume = volume.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volumeRatio = averageVolume ? volume[volume.length - 1] / averageVolume : 0;
  const previous = m15.rows.slice(-21, -1);
  const resistance = Math.max(...previous.map(row => Number(row[2])));
  const support = Math.min(...previous.map(row => Number(row[3])));
  const trend4h = h4.close.at(-1) > EMA(h4.close, 20);
  const trend1h = h1.close.at(-1) > EMA(h1.close, 20);
  const momentum = ema20 > ema50;
  const strength = RSI(close);
  const score = (trend4h ? 25 : -25) + (trend1h ? 20 : -20) +
    (momentum ? 20 : -20) + (price > resistance ? 20 : price < support ? -20 : 0) +
    (volumeRatio > 1.5 ? 10 : 0) + (strength > 72 ? -10 : strength < 28 ? 10 : 0);
  return {
    symbol, direction: score >= 45 ? "LONG" : score <= -45 ? "SHORT" : "TAKİP",
    score, price, change24h: Number(ticker.price24hPcnt) * 100,
    rsi: Number(strength.toFixed(1)), volumeRatio: Number(volumeRatio.toFixed(2)),
    support, resistance, quoteVolume: Number(ticker.turnover24h)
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
    const [instruments, tickers] = await Promise.all([
      bybit("/v5/market/instruments-info?category=linear&limit=1000"),
      bybit("/v5/market/tickers?category=linear")
    ]);
    const perpetuals = new Set(instruments.list
      .filter(item => item.status === "Trading" && item.contractType === "LinearPerpetual" &&
        item.quoteCoin === "USDT" && item.settleCoin === "USDT")
      .map(item => item.symbol));
    const top = tickers.list.filter(item => perpetuals.has(item.symbol))
      .sort((a, b) => Number(b.turnover24h) - Number(a.turnover24h))
      .slice(0, 15);
    const results = [];
    for (let i = 0; i < top.length; i += 5) {
      const batch = await Promise.all(top.slice(i, i + 5).map(async ticker => {
        try { return await analyze(ticker.symbol, ticker); }
        catch (error) { return { symbol: ticker.symbol, error: error.message }; }
      }));
      results.push(...batch);
    }
    const valid = results.filter(item => !item.error)
      .sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    return res.status(200).json({
      ok: valid.length > 0,
      source: "Bybit USDT Perpetual via Vercel",
      exchange: "Bybit",
      results: valid,
      failed: results.length - valid.length,
      updatedAt: new Date().toISOString(),
      error: valid.length ? undefined : "Bybit verisi alınamadı. Vercel sunucusunun Bybit API erişimini kontrol edin."
    });
  } catch (error) {
    return res.status(502).json({
      ok: false, source: "Bybit V5 public market API",
      error: error.message || "Bybit bağlantı hatası"
    });
  }
}