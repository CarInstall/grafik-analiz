const EMA = (values, period) => {
  if (values.length < period) return null;
  let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
};

const SMA = (values, period) => values.length < period ? null :
  values.slice(-period).reduce((a, b) => a + b, 0) / period;

const RSI = (values, period = 14) => {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return 100;
  return 100 - 100 / (1 + gains / losses);
};

const ATR = (rows, period = 14) => {
  if (rows.length <= period) return null;
  const tr = [];
  for (let i = 1; i < rows.length; i++) {
    const high = Number(rows[i][2]), low = Number(rows[i][3]);
    const prevClose = Number(rows[i - 1][4]);
    tr.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  return SMA(tr, period);
};

const MACD = values => {
  if (values.length < 35) return null;
  const fast = [], slow = [];
  for (let i = 0; i < values.length; i++) {
    fast.push(EMA(values.slice(0, i + 1), 12));
    slow.push(EMA(values.slice(0, i + 1), 26));
  }
  const line = fast.map((v, i) => v == null || slow[i] == null ? null : v - slow[i]).filter(v => v != null);
  const signal = EMA(line, 9);
  const current = line.at(-1);
  return { line: current, signal, histogram: signal == null ? null : current - signal };
};

const fmt = value => value == null || !Number.isFinite(value) ? null :
  Number(value.toPrecision(8));

async function okx(path) {
  const response = await fetch("https://www.okx.com" + path, {
    headers: { Accept: "application/json", "User-Agent": "GrafikAnalizBot/1.0" }
  });
  const body = await response.text();
  if (!response.ok) throw new Error("OKX API HTTP " + response.status + " (" + path.split("?")[0] + ")");
  let data;
  try { data = JSON.parse(body); }
  catch { throw new Error("OKX geçersiz JSON yanıtı döndürdü."); }
  if (data.code !== "0") throw new Error("OKX API " + data.code + ": " + data.msg);
  return data.data;
}

async function candles(instId, bar) {
  const rows = await okx("/api/v5/market/candles?instId=" +
    encodeURIComponent(instId) + "&bar=" + bar + "&limit=100");
  // OKX newest-first; exclude the still-forming candle (confirm=0).
  const ordered = rows.slice().reverse().filter(row => row[8] === "1");
  if (ordered.length < 55) throw new Error(instId + " " + bar + ": yeterli kapanmış mum yok.");
  return {
    rows: ordered,
    close: ordered.map(row => Number(row[4])),
    volume: ordered.map(row => Number(row[7] || row[6] || row[5]))
  };
}

function utBot(rows, closes, atr) {
  if (atr == null || closes.length < 3) return "VERİ YOK";
  const key = 1;
  const loss = key * atr;
  let stop = closes[0] - loss;
  for (let i = 1; i < closes.length; i++) {
    const prevStop = stop, price = closes[i];
    if (price > prevStop && closes[i - 1] > prevStop) stop = Math.max(prevStop, price - loss);
    else if (price < prevStop && closes[i - 1] < prevStop) stop = Math.min(prevStop, price + loss);
    else stop = price > prevStop ? price - loss : price + loss;
  }
  return closes.at(-1) > stop ? "AL" : "SAT";
}

function qqeSignal(closes) {
  // RSI/EMA momentum confirmation; explicitly reported as a QQE-style proxy.
  if (closes.length < 40) return "VERİ YOK";
  const series = [];
  for (let i = 15; i <= closes.length; i++) {
    const value = RSI(closes.slice(0, i), 14);
    if (value != null) series.push(value);
  }
  const smooth = EMA(series, 5), prior = EMA(series.slice(0, -1), 5);
  if (smooth == null || prior == null) return "VERİ YOK";
  return smooth > prior && smooth > 50 ? "AL" :
    smooth < prior && smooth < 50 ? "SAT" : "NÖTR";
}

function marketStructure(rows) {
  const last = rows.at(-1), prior = rows.slice(-21, -1);
  const priorHigh = Math.max(...prior.map(row => Number(row[2])));
  const priorLow = Math.min(...prior.map(row => Number(row[3])));
  const close = Number(last[4]);
  if (close > priorHigh) return { structure: "YÜKSELEN", marketEvent: "BOS ↑" };
  if (close < priorLow) return { structure: "DÜŞEN", marketEvent: "BOS ↓" };
  const mid = (priorHigh + priorLow) / 2;
  return { structure: close >= mid ? "YATAY / POZİTİF" : "YATAY / NEGATİF", marketEvent: "KIRILIM YOK" };
}

async function analyze(instId, ticker) {
  const [h4, h1, m15] = await Promise.all([
    candles(instId, "4H"), candles(instId, "1H"), candles(instId, "15m")
  ]);
  const close = m15.close, volume = m15.volume;
  const price = Number(ticker.last);
  const ema20 = EMA(close, 20), ema50 = EMA(close, 50);
  const averageVolume = volume.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volumeRatio = averageVolume ? volume.at(-1) / averageVolume : 0;
  const previous = m15.rows.slice(-21, -1);
  const resistance = Math.max(...previous.map(row => Number(row[2])));
  const support = Math.min(...previous.map(row => Number(row[3])));
  const e4 = EMA(h4.close, 20), e1 = EMA(h1.close, 20);
  const trend4h = h4.close.at(-1) > e4 ? "YÜKSELİŞ" : "DÜŞÜŞ";
  const trend1h = h1.close.at(-1) > e1 ? "YÜKSELİŞ" : "DÜŞÜŞ";
  const momentum = ema20 > ema50;
  const strength = RSI(close);
  const atr = ATR(m15.rows, 14);
  const macd = MACD(close);
  const ut = utBot(m15.rows, close, atr);
  const qqe = qqeSignal(close);
  const structure = marketStructure(m15.rows);

  let score = (trend4h === "YÜKSELİŞ" ? 25 : -25) +
    (trend1h === "YÜKSELİŞ" ? 20 : -20) +
    (momentum ? 20 : -20) +
    (price > resistance ? 20 : price < support ? -20 : 0) +
    (volumeRatio > 1.5 ? (momentum ? 10 : -10) : 0) +
    (strength > 72 ? -10 : strength < 28 ? 10 : 0) +
    (macd && macd.histogram > 0 ? 5 : macd && macd.histogram < 0 ? -5 : 0) +
    (ut === "AL" ? 5 : ut === "SAT" ? -5 : 0) +
    (qqe === "AL" ? 5 : qqe === "SAT" ? -5 : 0);

  const direction = score >= 45 ? "LONG" : score <= -45 ? "SHORT" : "TAKİP";
  const risk = atr == null ? null : Math.max(atr * 1.5, price * 0.002);
  const stopLoss = risk == null || direction === "TAKİP" ? null :
    direction === "LONG" ? price - risk : price + risk;
  const tp1 = risk == null || direction === "TAKİP" ? null :
    direction === "LONG" ? price + risk * 1.5 : price - risk * 1.5;
  const tp2 = risk == null || direction === "TAKİP" ? null :
    direction === "LONG" ? price + risk * 2 : price - risk * 2;
  const tp3 = risk == null || direction === "TAKİP" ? null :
    direction === "LONG" ? price + risk * 3 : price - risk * 3;
  const open24h = Number(ticker.open24h);

  return {
    symbol: instId.replace("-USDT-SWAP", "USDT"),
    direction, score, price: fmt(price),
    change24h: open24h ? (price - open24h) / open24h * 100 : 0,
    rsi: Number(strength.toFixed(1)), volumeRatio: Number(volumeRatio.toFixed(2)),
    trend4h, trend1h, macd: macd ? (macd.histogram > 0 ? "POZİTİF" : macd.histogram < 0 ? "NEGATİF" : "NÖTR") : "VERİ YOK",
    macdLine: fmt(macd?.line), macdSignal: fmt(macd?.signal), macdHistogram: fmt(macd?.histogram),
    utBot: ut, qqe, structure: structure.structure, marketEvent: structure.marketEvent,
    support: fmt(support), resistance: fmt(resistance),
    stopLoss: fmt(stopLoss), tp1: fmt(tp1), tp2: fmt(tp2), tp3: fmt(tp3),
    atr: fmt(atr), quoteVolume: Number(ticker.volCcy24h || 0)
  };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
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
      ok: valid.length > 0, source: "OKX USDT Linear Perpetual via Vercel",
      exchange: "OKX", results: valid, failed: results.length - valid.length,
      errors: results.filter(item => item.error).map(item => ({ symbol: item.symbol, error: item.error })),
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
