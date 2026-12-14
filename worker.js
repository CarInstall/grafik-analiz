const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

async function bybitFallback(path) {
  const url = new URL("https://api.bybit.com");
  if (path.startsWith("/fapi/v1/klines")) {
    const p = new URLSearchParams(path.split("?")[1] || "");
    const intervalMap = { "1m":"1", "3m":"3", "5m":"5", "15m":"15", "30m":"30", "1h":"60", "2h":"120", "4h":"240", "6h":"360", "8h":"480", "12h":"720", "1d":"D", "1w":"W", "1M":"M" };
    const interval = intervalMap.get ? intervalMap.get(p.get("interval")) : intervalMap[p.get("interval")];
    if (!interval) throw new Error("Bybit yedek veri: desteklenmeyen zaman dilimi.");
    url.pathname = "/v5/market/kline";
    url.search = new URLSearchParams({ category:"linear", symbol:p.get("symbol"), interval, limit:p.get("limit") || "100" }).toString().toString();
    const response = await fetch(url.toString(), { headers:{ "Accept":"application/json" }, signal:AbortSignal.timeout(12000) });
    const data = await response.json();
    if (!response.ok || data.retCode !== 0) throw new Error("Bybit kline HTTP " + response.status + ": " + (data.retMsg || "API hatası"));
    const duration = ({ "1":"60000","3":"180000","5":"300000","15":"900000","30":"1800000","60":"3600000","120":"7200000","240":"14400000","360":"21600000","480":"28800000","720":"43200000","D":"86400000","W":"604800000","M":"2592000000" })[interval];
    return (data.result.list || []).slice().reverse().map(row => {
      const openTime = Number(row[0]);
      return [openTime,row[1],row[2],row[3],row[4],row[5],openTime+Number(duration)-1,row[6] || "0","0","0","0","0"];
    });
  }
  if (path === "/fapi/v1/exchangeInfo") {
    url.pathname = "/v5/market/instruments-info";
    url.search = new URLSearchParams({ category:"linear", limit:"1000" }).toString().toString();
    const response = await fetch(url.toString(), { headers:{ "Accept":"application/json" }, signal:AbortSignal.timeout(12000) });
    const data = await response.json();
    if (!response.ok || data.retCode !== 0) throw new Error("Bybit enstrüman HTTP " + response.status + ": " + (data.retMsg || "API hatası"));
    return { symbols:(data.result.list || []).filter(x => x.quoteCoin === "USDT" && x.contractType === "LinearPerpetual").map(x => ({ symbol:x.symbol, status:x.status === "Trading" ? "TRADING" : x.status, contractType:"PERPETUAL", quoteAsset:x.quoteCoin })) };
  }
  if (path === "/fapi/v1/ticker/24hr") {
    url.pathname = "/v5/market/tickers";
    url.search = new URLSearchParams({ category:"linear" }).toString().toString();
    const response = await fetch(url.toString(), { headers:{ "Accept":"application/json" }, signal:AbortSignal.timeout(12000) });
    const data = await response.json();
    if (!response.ok || data.retCode !== 0) throw new Error("Bybit ticker HTTP " + response.status + ": " + (data.retMsg || "API hatası"));
    return (data.result.list || []).map(x => ({ symbol:x.symbol, quoteVolume:x.turnover24h || "0", priceChangePercent:(Number(x.price24hPcnt || 0)*100).toString() }));
  }
  throw new Error("Bu Binance isteği için Bybit yedek dönüşümü tanımlı değil: " + path);
}

async function binance(path) {
  // Cloudflare Worker'ın subrequest sınırını aşmamak için Binance hostlarını
  // tek tek denemek yerine doğrudan Bybit USDT perpetual piyasa verisini kullan.
  return bybitFallback(path);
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


function calcEma(a,n){let o=Array(a.length).fill(null);if(a.length<n)return o;let v=a.slice(0,n).reduce((x,y)=>x+y,0)/n,k=2/(n+1);o[n-1]=v;for(let i=n;i<a.length;i++){v=a[i]*k+v*(1-k);o[i]=v}return o}
function calcRma(a,n){let o=Array(a.length).fill(null);if(a.length<n)return o;let v=a.slice(0,n).reduce((x,y)=>x+y,0)/n;o[n-1]=v;for(let i=n;i<a.length;i++){v=(v*(n-1)+a[i])/n;o[i]=v}return o}
function calcUt(bars){const c=bars.map(x=>x.close),tr=bars.map((x,i)=>i?Math.max(x.high-x.low,Math.abs(x.high-bars[i-1].close),Math.abs(x.low-bars[i-1].close)):x.high-x.low),atr=calcRma(tr,10),out=[],marks=[];let prev=0,pos=0;for(let i=0;i<bars.length;i++){const loss=3*(atr[i]||0),src=c[i],prior=i?c[i-1]:src;let stop;if(i&&src>prev&&prior>prev)stop=Math.max(prev,src-loss);else if(i&&src<prev&&prior<prev)stop=Math.min(prev,src+loss);else stop=src>prev?src-loss:src+loss;if(i&&prior<prev&&src>prev)pos=1;else if(i&&prior>prev&&src<prev)pos=-1;out.push({time:bars[i].time,value:stop});if(i&&prior<=prev&&src>stop)marks.push({time:bars[i].time,position:"belowBar",color:"#27cf91",shape:"arrowUp",text:"UT AL"});if(i&&prior>=prev&&src<stop)marks.push({time:bars[i].time,position:"aboveBar",color:"#ff647c",shape:"arrowDown",text:"UT SAT"});prev=stop}return {line:out,marks,pos}}
function calcGodmode(bars){const src=bars.map(x=>(x.high+x.low+x.close)/3),n=src.length,L0=9,L1=26,L2=13,chg=src.map((v,i)=>i?v-src[i-1]:0),den=src.map((v,i)=>i?(v+src[i-1])/2:v),pc=chg.map((v,i)=>den[i]?v/den[i]:0),ma0=calcEma(pc,L0),ma1=calcEma(ma0.map(v=>v??0),L1),abs=src.map((v,i)=>i?Math.abs(v-src[i-1]):0),ma2=calcEma(abs,L0),ma3=calcEma(ma2.map(v=>v??0),L1),ttsi=ma1.map((v,i)=>ma3[i]&&v!==null?100*v/ma3[i]:null),e=calcEma(src,L0),dev=src.map((v,i)=>Math.abs(v-(e[i]??v))),de=calcEma(dev,L0),tciE=calcEma(src.map((v,i)=>e[i]!==null&&de[i]?((v-e[i])/(.025*de[i])):0),L1),tci=tciE.map(v=>v===null?null:v+50);
const sum=(arr,p)=>arr.map((_,i)=>i+1<p?null:arr.slice(i-p+1,i+1).reduce((x,y)=>x+y,0)),up=src.map((v,i)=>i&&chg[i]>0?bars[i].volume*v:0),dn=src.map((v,i)=>i&&chg[i]<0?bars[i].volume*v:0),su=sum(up,L2),sd=sum(dn,L2),mf=su.map((v,i)=>v===null||sd[i]===null?null:sd[i]===0?100:100-100/(1+v/sd[i])),w=src.map((v,i)=>{if(i<L1-1)return null;const h=Math.max(...src.slice(i-L1+1,i+1)),l=Math.min(...src.slice(i-L1+1,i+1));return h===l?50:60*(v-h)/(h-l)+80}),r=src.map((v,i)=>{if(i<L2)return null;let g=0,l=0;for(let j=i-L2+1;j<=i;j++){const d=src[j]-src[j-1];if(d>0)g+=d;else l-=d}return l===0?100:100-100/(1+g/l)}),csi=r.map((v,i)=>v===null||ttsi[i]===null?null:(v+ttsi[i]*50+50)/2);
return src.map((_,i)=>{const vals=[tci[i],csi[i],mf[i],w[i]];return vals.some(x=>x===null||!Number.isFinite(x))?null:vals.reduce((x,y)=>x+y,0)/4})}
function calcGodmodeLevels(bars,gm){let hi=0,lo=0,lastRes=null,lastSup=null,priorRes=null,priorSup=null;for(let i=0;i<gm.length;i++){const v=gm[i];hi=v!==null&&v>70?hi+1:0;lo=v!==null&&v<30?lo+1:0;if(hi===5){priorRes=lastRes;const zone=bars.slice(i-4,i);lastRes={high:Math.max(...zone.map(x=>x.high)),low:Math.min(...zone.map(x=>x.low))}}if(lo===5){priorSup=lastSup;const zone=bars.slice(i-4,i);lastSup={high:Math.max(...zone.map(x=>x.high)),low:Math.min(...zone.map(x=>x.low))}}}return {resistanceHigh:lastRes?.high??null,resistanceLow:lastRes?.low??null,supportHigh:lastSup?.high??null,supportLow:lastSup?.low??null,nextSupply:priorRes?.low??null,nextDemand:priorSup?.high??null}}

async function analyzeSignalSymbol(symbol, ticker) {
  const raw = await getKlines(symbol, "15m", 120);
  const now = Date.now();
  const closedRows = raw.filter(row => Number(row[6]) <= now);
  if (closedRows.length < 60) return { symbol, direction:"TAKİP", entry:null, stop:null, tp1:null, tp2:null, candleTime:null, price:null, utSignal:"—", godmode:null, volumeRatio:0, support:null, resistance:null, confirmed:false, reason:"Yeterli kapanmış mum verisi yok." };
  const bars = closedRows.map(k => ({
    time: Math.floor(Number(k[0]) / 1000),
    open: Number(k[1]), high: Number(k[2]), low: Number(k[3]),
    close: Number(k[4]), volume: Number(k[5])
  }));
  const ut = calcUt(bars);
  const god = calcGodmode(bars);
  // Kırılım mumunu kendi direnç/destek bölgesinin hesabına katma (look-ahead önleme).
  const levels = calcGodmodeLevels(bars.slice(0, -1), god.slice(0, -1));
  const i = bars.length - 1, prev = i - 1;
  if (prev < 1) return null;
  const candle = bars[i], prior = bars[prev];
  const recent = new Set(bars.slice(Math.max(0, i - 4), i + 1).map(x => x.time));
  const utBuy = ut.marks.some(m => m.text === "UT AL" && recent.has(m.time));
  const utSell = ut.marks.some(m => m.text === "UT SAT" && recent.has(m.time));
  const longBreak = levels.resistanceHigh !== null && prior.close <= levels.resistanceHigh && candle.close > levels.resistanceHigh;
  const shortBreak = levels.supportLow !== null && prior.close >= levels.supportLow && candle.close < levels.supportLow;
  const direction = utBuy && longBreak ? "LONG" : utSell && shortBreak ? "SHORT" : "TAKİP";
  const entry = direction === "TAKİP" ? null : candle.close;
  const stop = direction === "LONG"
    ? Math.min(prior.low, levels.resistanceLow ?? prior.low)
    : direction === "SHORT"
      ? Math.max(prior.high, levels.supportHigh ?? prior.high)
      : null;
  const risk = entry !== null && stop !== null ? Math.abs(entry - stop) : null;
  const validRisk = Number.isFinite(risk) && risk > 0 && (direction === "LONG" ? stop < entry : direction === "SHORT" ? stop > entry : false);
  const tp1 = validRisk ? (direction === "LONG" ? entry + risk * 1.5 : entry - risk * 1.5) : null;
  const tp2 = validRisk ? (direction === "LONG" ? entry + risk * 2 : entry - risk * 2) : null;
  const avgVol = bars.slice(-21, -1).reduce((s,b)=>s+b.volume,0) / 20;
  const volumeRatio = avgVol > 0 ? candle.volume / avgVol : 0;
  return {
    symbol, direction, entry: validRisk ? entry : null, stop: validRisk ? stop : null, tp1, tp2,
    riskReward: validRisk ? "1:1.5 / 1:2" : null,
    candleTime: candle.time, price: candle.close,
    utSignal: utBuy ? "AL" : utSell ? "SAT" : "—",
    godmode: god[i] === null ? null : Number(god[i].toFixed(2)),
    volumeRatio: Number(volumeRatio.toFixed(2)),
    support: levels.supportLow, resistance: levels.resistanceHigh,
    confirmed: direction !== "TAKİP",
    strategy: "UT Bot + Godmode bölge kırılımı"
  };
}

async function sendTelegram(env, message) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error("TELEGRAM_BOT_TOKEN veya TELEGRAM_CHAT_ID Secret eksik.");
  const endpoint = "https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: message, disable_web_page_preview: true })
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram gönderim hatası: " + (result.description || response.status));
  return result;
}

async function scheduledScan(env) {
  if (!env.SIGNAL_DEDUPE) throw new Error("SIGNAL_DEDUPE KV binding eksik; tekrar eden Telegram sinyallerini önlemek için gerekli.");
  const [info, tickers] = await Promise.all([
    binance("/fapi/v1/exchangeInfo"), binance("/fapi/v1/ticker/24hr")
  ]);
  const allowed = new Set(info.symbols.filter(s => s.status === "TRADING" && s.contractType === "PERPETUAL" && s.quoteAsset === "USDT").map(s => s.symbol));
  const top = tickers.filter(t => allowed.has(t.symbol)).sort((a,b)=>Number(b.quoteVolume)-Number(a.quoteVolume)).slice(0,15);
  let sent = 0, errors = [];
  for (let offset=0; offset<top.length; offset+=5) {
    const batch = await Promise.all(top.slice(offset,offset+5).map(async ticker => {
      try { return await analyzeSignalSymbol(ticker.symbol, ticker); }
      catch (e) { errors.push(ticker.symbol + ": " + e.message); return null; }
    }));
    for (const signal of batch.filter(Boolean)) {
      // Telegram'a yalnızca tam doğrulanmış ve fiyat seviyeleri geçerli sinyaller gider.
      // TAKİP kayıtları veya eksik seviyeler hiçbir zaman bildirim oluşturmaz.
      if (!signal.confirmed || !["LONG", "SHORT"].includes(signal.direction) ||
          ![signal.entry, signal.stop, signal.tp1, signal.tp2].every(v => Number.isFinite(Number(v))) ||
          !signal.candleTime) continue;
      const key = "signal:" + signal.symbol + ":" + signal.candleTime;
      if (await env.SIGNAL_DEDUPE.get(key)) continue;
      const fmt = n => Number(n).toLocaleString("en-US", { maximumFractionDigits: 8 });
      const msg = (signal.direction === "LONG" ? "🟢 " : "🔴 ") + signal.symbol + " · " + signal.direction +
        "\n📍 Giriş: " + fmt(signal.entry) +
        "\n🛑 Stop: " + fmt(signal.stop) +
        "\n🎯 TP1: " + fmt(signal.tp1) + " · TP2: " + fmt(signal.tp2) +
        "\n📊 Hacim oranı: " + signal.volumeRatio +
        "\n⏱ 15M kapanış: " + new Date(signal.candleTime * 1000).toISOString() +
        "\nUT Bot + Godmode bölge kırılımı teyidi. Otomatik emir gönderilmez.";
      try {
        await sendTelegram(env, msg);
        await env.SIGNAL_DEDUPE.put(key, "sent", { expirationTtl: 1209600 });
        sent++;
      } catch (error) {
        errors.push(signal.symbol + " Telegram: " + error.message);
      }
    }
  }
  return { scanned: top.length, sent, errors: errors.slice(0,10) };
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
        const item = await analyzeSignalSymbol(ticker.symbol, ticker);
        if (!item) return { symbol:ticker.symbol, direction:"TAKİP", confirmed:false, entry:null, stop:null, tp1:null, tp2:null, reason:"Sinyal verisi yetersiz." };
        item.change24h = Number(ticker.priceChangePercent || 0);
        item.quoteVolume = Number(ticker.quoteVolume || 0);
        return item;
      } catch (error) {
        return { symbol: ticker.symbol, error: error.message };
      }
    }));
    results.push(...batch);
  }
  return results.sort((a, b) => {
    if (a.error) return 1;
    if (b.error) return -1;
    return Number(b.confirmed) - Number(a.confirmed) ||
      Math.abs(Number(b.volumeRatio || 0)) - Math.abs(Number(a.volumeRatio || 0));
  });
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
  const prompt = `Sen deneyimli bir kripto vadeli işlem teknik analiz uzmanısın. Kullanıcı bir veya birden fazla grafik yüklemiş olabilir. HER GÖRSELİ TEK TEK incele ve zaman dilimini grafiğin kendi üst çubuğundaki TradingView ibaresinden kendin tespit et. Kullanıcıdan zaman dilimi seçmesini bekleme; yükleme sırasına göre 4H/1H/15M varsayma. ÖNEMLİ TÜRKÇE ARAYÜZ KURALI: TradingView Türkçe arayüzünde '4s' = 4 saat (4H), '1s' = 1 saat (1H), '15dk' = 15 dakika (15M), '5dk' = 5 dakika (5M), '1g' = 1 gün (1D). Küçük 's' harfini saniye sanma; bu arayüzde saat kısaltmasıdır. Her görsel için tespit ettiğin zaman dilimini timeframe_detections listesine yaz. İbare kırpılmış/okunamıyorsa 'BELİRLENEMEDİ' yaz ve zaman dilimi uydurma. Tek grafik yüklenmişse yalnızca o grafiği analiz et; 4H/1H/15M eksik diye hata verme. Birden fazla grafik varsa tespit edilen zaman dilimlerine göre büyük zaman dilimini yön filtresi, küçük zaman dilimini giriş teyidi olarak değerlendir; çelişki varsa belirt. Borsa: " + (body.exchange || "OKX") + ". Parite: " + (body.pair || "grafikten belirle") + ". Kullanıcının yazdığı fiyat: " + (body.price || "belirtilmedi") + ".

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
Örnek koordinatlar sadece şemayı anlatır; gerçek grafiğe göre ölç. Fiyatı veya konumu görselden güvenilir biçimde belirleyemiyorsan y=null bırak. Hiçbir zaman örnek koordinatları kopyalama.\`;
`;
  const parts = [{ text: prompt }];
  for (const item of inputs) {
    if (!item.data) throw new Error(item.label + " grafik eksik.");
    const match = item.data.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error(item.label + " grafik formatı geçersiz.");
    // @ts-ignore - Gemini REST API accepts inlineData parts; editor typings are narrower.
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
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(scheduledScan(env).catch(error => console.error("Scheduled scan failed:", error)));
  },
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "/health") {
        return json({ ok: true, service: "chart-pattern-ai-api", status: "healthy", market: "USDT perpetual piyasa verisi (Bybit API yedeği)", chartOverlay: true, telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), scheduledScanner: Boolean(env.SIGNAL_DEDUPE), strategy: "UT Bot + Godmode zone breakout (chart logic port)" , model: "gemini-3.5-flash-lite" });
      }
      if (url.pathname === "/scanner" && request.method === "GET") {
        const requested = Number(url.searchParams.get("limit") || 15);
        const limit = Math.min(30, Math.max(1, Number.isFinite(requested) ? requested : 15));
        const results = await runScanner(limit);
        return json({ ok: true, count: results.filter(x => !x.error).length, scanned: results.length, failed: results.filter(x => x.error).length, results, updatedAt: new Date().toISOString() });
      }
      if (url.pathname === "/binance-test") {
        const candles = await getKlines("BTCUSDT", "15m", 3);
        return json({ ok: true, message: "Piyasa verisi bağlantısı başarılı (Binance veya Bybit yedek kaynak).", candles });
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