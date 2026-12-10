const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

async function binance(path) {
  const response = await fetch("https://fapi.binance.com" + path, { headers: { Accept: "application/json" } });
  const body = await response.text();
  if (!response.ok) throw new Error("Binance HTTP " + response.status + ": " + body.slice(0, 180));
  return JSON.parse(body);
}

function ema(values, period) {
  if (!values || values.length < period) return null;
  let result = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) result = values[i] * k + result * (1 - k);
  return result;
}

function rsi(values, period = 14) {
  if (!values || values.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change; else losses -= change;
  }
  if (losses === 0) return 100;
  if (gains === 0) return 0;
  return 100 - 100 / (1 + gains / losses);
}

async function getKlines(symbol, interval, limit = 100) {
  return binance("/fapi/v1/klines?symbol=" + encodeURIComponent(symbol) + "&interval=" + interval + "&limit=" + limit);
}

async function analyzeSymbol(symbol) {
  const [k4, k1, k15] = await Promise.all([
    getKlines(symbol, "4h", 100), getKlines(symbol, "1h", 100), getKlines(symbol, "15m", 100)
  ]);
  const closes = rows => rows.map(row => Number(row[4]));
  const volumes = rows => rows.map(row => Number(row[5]));
  const c4 = closes(k4), c1 = closes(k1), c15 = closes(k15), v15 = volumes(k15);
  const price = c15[c15.length - 1];
  const e4 = ema(c4, 20), e1 = ema(c1, 20), e20 = ema(c15, 20), e50 = ema(c15, 50);
  const currentRsi = rsi(c15);
  const avgVolume = v15.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volumeRatio = avgVolume > 0 ? v15[v15.length - 1] / avgVolume : 0;
  const previous = k15.slice(-21, -1);
  const resistance = Math.max(...previous.map(row => Number(row[2])));
  const support = Math.min(...previous.map(row => Number(row[3])));
  let score = 0;
  if (e4 !== null) score += c4[c4.length - 1] > e4 ? 25 : -25;
  if (e1 !== null) score += c1[c1.length - 1] > e1 ? 20 : -20;
  if (e20 !== null && e50 !== null) score += e20 > e50 ? 20 : -20;
  if (price > resistance) score += 20;
  else if (price < support) score -= 20;
  if (volumeRatio > 1.5) score += score >= 0 ? 10 : -10;
  if (currentRsi > 72) score -= 10;
  if (currentRsi < 28) score += 10;
  return {
    symbol, price, score,
    direction: score >= 45 ? "LONG" : score <= -45 ? "SHORT" : "TAKİP",
    rsi: Number(currentRsi.toFixed(2)),
    volumeRatio: Number(volumeRatio.toFixed(2)),
    support, resistance,
    ema20_4h: e4, ema20_1h: e1, ema20_15m: e20, ema50_15m: e50
  };
}

async function runScanner(limit = 15) {
  const [info, tickers] = await Promise.all([
    binance("/fapi/v1/exchangeInfo"), binance("/fapi/v1/ticker/24hr")
  ]);
  const allowed = new Set(info.symbols
    .filter(s => s.status === "TRADING" && s.contractType === "PERPETUAL" && s.quoteAsset === "USDT")
    .map(s => s.symbol));
  const top = tickers.filter(t => allowed.has(t.symbol))
    .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume)).slice(0, limit);
  const results = [];
  for (let i = 0; i < top.length; i += 5) {
    const batch = await Promise.all(top.slice(i, i + 5).map(async ticker => {
      try {
        const item = await analyzeSymbol(ticker.symbol);
        item.change24h = Number(ticker.priceChangePercent);
        item.quoteVolume = Number(ticker.quoteVolume);
        return item;
      } catch (error) {
        return { symbol: ticker.symbol, error: error.message };
      }
    }));
    results.push(...batch);
  }
  return results.filter(x => !x.error).sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
}

function extractJson(text) {
  const cleaned = String(text || "").trim().replace(/^\uFEFF/, "").replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Gemini geçerli JSON üretmedi.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

function normalizeAnalysis(a) {
  if (!a || typeof a !== "object") throw new Error("Gemini analiz sonucu boş.");
  const ann = a.chart_annotations && typeof a.chart_annotations === "object" ? a.chart_annotations : {};
  const cleanCoord = value => Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1000 ? Number(value) : null;
  const lines = Array.isArray(ann.lines) ? ann.lines.slice(0, 24).map(line => ({
    x1: cleanCoord(line.x1), y1: cleanCoord(line.y1), x2: cleanCoord(line.x2), y2: cleanCoord(line.y2),
    label: String(line.label || ""), type: String(line.type || "pattern").toLowerCase(), dashed: Boolean(line.dashed), arrow: Boolean(line.arrow)
  })).filter(line => line.x1 !== null && line.y1 !== null && line.x2 !== null && line.y2 !== null) : [];
  const points = Array.isArray(ann.points) ? ann.points.slice(0, 24).map(point => ({
    x: cleanCoord(point.x), y: cleanCoord(point.y), label: String(point.label || "")
  })).filter(point => point.x !== null && point.y !== null) : [];
  const levels = Array.isArray(ann.levels) ? ann.levels.slice(0, 20).map(level => ({
    label: String(level.label || "SEVİYE"), price: level.price == null ? "" : String(level.price),
    y: cleanCoord(level.y), type: String(level.type || "pattern").toLowerCase()
  })) : [];
  a.chart_annotations = {
    timeframe: "15M",
    pattern_name: String(ann.pattern_name || a.patterns || "Belirgin formasyon teyit edilmedi"),
    lines, points, levels,
    note: String(ann.note || "İşaretlemeler yalnızca 15M grafikte görülebilen fiyat ve mum yapısına dayanır.")
  };
  return a;
}

async function analyzeImages(body, env) {
  if (!env.GEMINI_API_KEY) throw new Error("Cloudflare GEMINI_API_KEY secret bulunamadı.");
  const images = body.images || {};
  const inputs = Array.isArray(body.charts) && body.charts.length
    ? body.charts.slice(0, 12).map((chart, index) => ({ label: "Grafik " + (index + 1), data: chart.image }))
    : [{ label: "Grafik 1", data: images.h4 }, { label: "Grafik 2", data: images.h1 }, { label: "Grafik 3", data: images.m15 }].filter(item => item.data);
  if (!inputs.length) throw new Error("En az bir grafik görseli gerekli.");
  const prompt = "Sen deneyimli bir kripto vadeli işlem teknik analiz uzmanısın. Kullanıcı bir veya birden fazla grafik yüklemiş olabilir. HER GÖRSELİ TEK TEK incele ve zaman dilimini grafiğin kendi üst çubuğundaki TradingView ibaresinden kendin tespit et. Kullanıcıdan zaman dilimi seçmesini bekleme; yükleme sırasına göre 4H/1H/15M varsayma. ÖNEMLİ TÜRKÇE ARAYÜZ KURALI: TradingView Türkçe arayüzünde '4s' = 4 saat (4H), '1s' = 1 saat (1H), '15dk' = 15 dakika (15M), '5dk' = 5 dakika (5M), '1g' = 1 gün (1D). Küçük 's' harfini saniye sanma; bu arayüzde saat kısaltmasıdır. Her görsel için tespit ettiğin zaman dilimini timeframe_detections listesine yaz. İbare kırpılmış/okunamıyorsa 'BELİRLENEMEDİ' yaz ve zaman dilimi uydurma. Tek grafik yüklenmişse yalnızca o grafiği analiz et; 4H/1H/15M eksik diye hata verme. Birden fazla grafik varsa tespit edilen zaman dilimlerine göre büyük zaman dilimini yön filtresi, küçük zaman dilimini giriş teyidi olarak değerlendir; çelişki varsa belirt. Borsa: " + (body.exchange || "OKX") + ". Parite: " + (body.pair || "grafikten belirle") + ". Kullanıcının yazdığı fiyat: " + (body.price || "belirtilmedi") + ".

ANALİZ: CHoCH, BOS, destek/direnç, breakout-pullback, failed breakout, Fibonacci, likidite sweep, Order Block, FVG, Breaker, OTE, RSI/momentum ve formasyonları (OBO/TOBO, ikili-üçlü tepe/dip, üçgen, bayrak/flama, fincan-kulp, Wolfe Wave, Adam-Eve, kanal, takoz) incele. Yüklenen zaman dilimleri arasında en yüksek olan ana yönü belirle; daha düşük zaman dilimleri giriş teyidi sağlar. Yalnızca mevcut görsellerde görülen verileri kullan. Net teyit yoksa BEKLE yaz. Görselde okunmayan fiyatı ASLA uydurma.

ÇOK ÖNEMLİ: Yanıtında chart_annotations alanı mutlaka dolu olmalı. Bu alan, yüklenen görseller arasından 15M varsa onun, yoksa ilk görselin üzerine çizim yapmak içindir. Koordinatlar 0-1000 aralığında ve görselin tamamına göre verilir: x=0 sol kenar, x=1000 sağ kenar; y=0 üst kenar, y=1000 alt kenar. Önce grafiğin gerçek mum alanını ve fiyat ölçeğini belirle; çizimleri telefon durum çubuğuna, alt menüye veya reklam kutusuna değil mum grafiği alanına yerleştir. Mum alanının yaklaşık sınırlarını dikkate al. Fiyat seviyesinin grafikteki yatay konumunu görselden ölçerek y koordinatını belirle. Fiyat etiketi okunmuyorsa price="okunmuyor" yaz ve y=null bırak; asla tahmin etme.

chart_annotations.levels içine uygun olduğunda ayrı ayrı şunları koy: DESTEK 1, DESTEK 2, DİRENÇ 1, DİRENÇ 2, GİRİŞ, STOP LOSS, TP1, TP2, TP3. LONG için giriş/destek/stop/kar hedefleri; SHORT için giriş/direnç/stop/kar hedefleri doğru yönde olmalı. Her seviyenin type değeri yalnızca entry, stop, tp, support, resistance olabilir. y null değilse çizilir. Her çizginin fiyatını analiz metnindeki seviye ile aynı tut. Giriş bir bölgeyse iki ayrı giriş çizgisi veya "GİRİŞ BÖLGESİ" çizgisi oluştur.

chart_annotations.lines içinde grafikte gerçekten görülen formasyon kenarlarını, trend çizgisini, boyun çizgisini, kırılım çizgisini ve beklenen senaryo okunu çiz. type yalnızca pattern veya scenario olabilir. Koordinatları gerçek mum tepe/diplerine yerleştir. Formasyon net değilse formasyon çizgisi uydurma; bunun yerine boş dizi kullan ve pattern_name içinde açıkça belirt. points içine gerçek CHoCH, BOS, sweep, retest gibi olayları koy.

Yalnızca JSON döndür, markdown kullanma. Şema:
{
"direction":"LONG / SHORT / BEKLE","confidence":"0-100",
"timeframe_detections":[{"image":"Grafik 1","timeframe":"4H veya 1H veya 15M veya BELİRLENEMEDİ","visible_label":"grafikte okunan özgün ibare","certainty":"YÜKSEK / ORTA / DÜŞÜK"}],
"entry_zone":"...","stop_loss":"...","tp1":"...","tp2":"...","tp3":"...",
"trend_4h":"...","structure_1h":"...","entry_method":"...","risk_reward":"...",
"support_1":"...","support_2":"...","resistance_1":"...","resistance_2":"...",
"breakout":"...","retest":"...","fibonacci":"...","liquidity":"...",
"patterns":"...","price_action":"...","invalid_condition":"...","reason":"...","warnings":[],
"chart_annotations":{
"timeframe":"tespit edilen ana grafik zaman dilimi veya ÇOKLU","pattern_name":"...",
"lines":[{"x1":100,"y1":500,"x2":800,"y2":400,"label":"Yükselen trend çizgisi","type":"pattern","dashed":false,"arrow":false}],
"points":[{"x":650,"y":420,"label":"BOS"}],
"levels":[
{"label":"DESTEK 1","price":"...","y":700,"type":"support"},
{"label":"DESTEK 2","price":"...","y":800,"type":"support"},
{"label":"DİRENÇ 1","price":"...","y":350,"type":"resistance"},
{"label":"DİRENÇ 2","price":"...","y":250,"type":"resistance"},
{"label":"GİRİŞ","price":"...","y":450,"type":"entry"},
{"label":"STOP LOSS","price":"...","y":600,"type":"stop"},
{"label":"TP1","price":"...","y":350,"type":"tp"},
{"label":"TP2","price":"...","y":250,"type":"tp"},
{"label":"TP3","price":"...","y":150,"type":"tp"}
],
"note":"..."
}
}
Örnek koordinatlar sadece şemayı anlatır; gerçek grafiğe göre ölç. Fiyatı veya konumu görselden güvenilir biçimde belirleyemiyorsan y=null bırak. Hiçbir zaman örnek koordinatları kopyalama.`;
  const parts = [{ text: prompt }];
  for (const item of inputs) {
    if (!item.data) throw new Error(item.label + " grafik eksik.");
    const match = item.data.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error(item.label + " grafik formatı geçersiz.");
    parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
  }
  const model = "gemini-3.5-flash-lite";
  const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(env.GEMINI_API_KEY);
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.1, maxOutputTokens: 8192 }
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Gemini API hatası: " + response.status);
  const answer = data.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("");
  if (!answer) throw new Error("Gemini boş yanıt döndürdü. Güvenlik filtresi veya çıktı sınırı olabilir.");
  return normalizeAnalysis(extractJson(answer));
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "/health") {
        return json({ ok: true, service: "chart-pattern-ai-api", status: "healthy", market: "Binance USD-M Futures", chartOverlay: true, model: "gemini-3.5-flash-lite" });
      }
      if (url.pathname === "/binance-test") {
        const candles = await getKlines("BTCUSDT", "15m", 3);
        return json({ ok: true, message: "Binance Futures bağlantısı başarılı.", candles });
      }
      if (url.pathname === "/scanner" && request.method === "GET") {
        const requested = Number(url.searchParams.get("limit") || 15);
        const limit = Math.min(30, Math.max(1, Number.isFinite(requested) ? requested : 15));
        const results = await runScanner(limit);
        return json({ ok: true, count: results.length, results, updatedAt: new Date().toISOString() });
      }
      if (url.pathname === "/klines" && request.method === "GET") {
        const symbol = (url.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
        const interval = url.searchParams.get("interval") || "15m";
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)));
        if (!/^[A-Z0-9]{5,20}$/.test(symbol) || !["15m", "1h", "4h"].includes(interval)) {
          return json({ ok: false, error: "Geçersiz parite veya zaman dilimi." }, 400);
        }
        return json({ ok: true, symbol, interval, data: await getKlines(symbol, interval, limit) });
      }
      if (url.pathname === "/analyze" && request.method === "POST") {
        const body = await request.json();
        return json({ ok: true, analysis: await analyzeImages(body, env) });
      }
      return json({ ok: false, error: "Endpoint bulunamadı." }, 404);
    } catch (error) {
      return json({ ok: false, error: error.message || "Beklenmeyen sunucu hatası." }, 500);
    }
  }
};