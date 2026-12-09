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
async function okx(path) {
  const response = await fetch("https://www.okx.com" + path, {
    headers: { "Accept": "application/json", "User-Agent": "GrafikAnalizBot/1.0" }
  });
  if (!response.ok) throw new Error("OKX API HTTP " + response.status + " (" + path.split("?")[0] + ")");
  const data = await response.json();
  if (data.code !== "0") throw new Error("OKX API " + data.code + ": " + data.msg);
  return data.data;
}
async function candles(instId, bar) {
  const rows = await okx("/api/v5/market/candles?instId=" +
    encodeURIComponent(instId) + "&bar=" + bar + "&limit=100");
  const ordered = rows.slice().reverse();
  return {
    rows: ordered,
    close: ordered.map(row => Number(row[4])),
    volume: ordered.map(row => Number(row[7] || row[6] || row[5]))
  };
}
async function analyze(instId, ticker) {
  const [h4, h1, m15] = await Promise.all([
    candles(instId, "4H"), candles(instId, "1H"), candles(instId, "15m")
  ]);
  const close = m15.close, volume = m15.volume, price = Number(ticker.last);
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
  const open24h = Number(ticker.open24h);
  return {
    symbol: instId.replace("-USDT-SWAP", "USDT"),
    direction: score >= 45 ? "LONG" : score <= -45 ? "SHORT" : "TAKİP",
    score, price, change24h: open24h ? (price - open24h) / open24h * 100 : 0,
    rsi: Number(strength.toFixed(1)), volumeRatio: Number(volumeRatio.toFixed(2)),
    support, resistance, quoteVolume: Number(ticker.volCcy24h || 0)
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
      okx("/api/v5/public/instruments?instType=SWAP"),
      okx("/api/v5/market/tickers?instType=SWAP")
    ]);
    const live = new Set(instruments
      .filter(item => item.state === "live" && item.ctType === "linear" &&
        item.settleCcy === "USDT" && item.instId.endsWith("-USDT-SWAP"))
      .map(item => item.instId));
    const top = tickers.filter(item => live.has(item.instId))
      .sort((a, b) => Number(b.volCcy24h) - Number(a.volCcy24h))
      .slice(0, 15);
    const results = [];
    for (let i = 0; i < top.length; i += 5) {
      const batch = await Promise.all(top.slice(i, i + 5).map(async ticker => {
        try { return await analyze(ticker.instId, ticker); }
        catch (error) { return { symbol: ticker.instId, error: error.message }; }
      }));
      results.push(...batch);
    }
    const valid = results.filter(item => !item.error)
      .sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    return res.status(200).json({
      ok: valid.length > 0,
      source: "OKX USDT Linear Perpetual via Vercel",
      exchange: "OKX",
      results: valid,
      failed: results.length - valid.length,
      updatedAt: new Date().toISOString(),
      error: valid.length ? undefined : "OKX piyasa verisi alınamadı."
    });
  } catch (error) {
    return res.status(502).json({
      ok: false, source: "OKX V5 public market API",
      error: error.message || "OKX bağlantı hatası"
    });
  }
}