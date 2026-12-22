import { TradingLock } from "./trading-lock.mjs";
export { TradingLock };
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

async function readApiJson(response, label) {
  const raw = await response.text();
  try {
    return JSON.parse(raw);
  } catch (error) {
    const sample = raw.slice(0, 240).replace(/\\s+/g, " ");
    throw new Error(label + " geçersiz JSON (HTTP " + response.status + "): " + error.message + " | Yanıt: " + sample);
  }
}

async function runVercelPreflight(env, signal) {
  if (!env.REAL_TRADING_API_SECRET) {
    return { ok:false, error:"PREFLIGHT_SECRET_MISSING" };
  }
  if (!signal || signal.source !== "Binance" ||
      signal.confirmed !== true ||
      !["LONG","SHORT"].includes(signal.direction) ||
      !Number.isFinite(Number(signal.entry)) ||
      !Number.isFinite(Number(signal.candleTime))) {
    return { ok:false, error:"SIGNAL_NOT_ELIGIBLE" };
  }

  const response = await fetch(
    "https://grafik-analiz.vercel.app/api/real-trading-preflight",
    {
      method:"POST",
      headers:{
        "Content-Type":"application/json",
        "Authorization":"Bearer " + env.REAL_TRADING_API_SECRET
      },
      body:JSON.stringify({
        symbol:signal.symbol,
        direction:signal.direction,
        source:signal.source,
        entry:Number(signal.entry),
        confirmed:true,
        timeframe:"15m",
        candleTime:Number(signal.candleTime)
      }),
      signal:AbortSignal.timeout(15000)
    }
  );

  const result = await readApiJson(response,"Vercel preflight");
  if (!response.ok || result.ok !== true || result.orderSent !== false) {
    return {
      ok:false,
      error:result.error || result.preflight?.error || "PREFLIGHT_REJECTED",
      status:response.status
    };
  }
  return result;
}


async function runVercelExecution(env, signal, manualDemo = false) {
  const demoEnabled =
    env.BINANCE_FUTURES_ENV === "demo" &&
    (env.REAL_TRADING_DEMO_EXECUTION_ENABLED === "true" || manualDemo === true);
  const liveEnabled =
    env.BINANCE_FUTURES_ENV === "live" &&
    env.LIVE_TRADING === "true" &&
    env.REAL_TRADING_EXECUTION_ENABLED === "true";

  if (!demoEnabled && !liveEnabled) {
    return { ok:false, error:"EXECUTION_DISABLED_OR_MODE_MISMATCH" };
  }

  if (!env.REAL_TRADING_API_SECRET) {
    return { ok:false, error:"EXECUTION_SECRET_MISSING" };
  }

  if (
    !signal ||
    signal.source !== "Binance" ||
    signal.confirmed !== true ||
    !["LONG", "SHORT"].includes(signal.direction) ||
    !Number.isFinite(Number(signal.entry)) ||
    !Number.isFinite(Number(signal.candleTime))
  ) {
    return { ok:false, error:"SIGNAL_NOT_ELIGIBLE" };
  }

  const response = await fetch(
    "https://grafik-analiz.vercel.app/api/real-trading-execute",
    {
      method:"POST",
      headers:{
        "Content-Type":"application/json",
        "Authorization":"Bearer " + env.REAL_TRADING_API_SECRET
      },
      body:JSON.stringify({
        ...signal,
        timeframe:"15m",
        confirmed:true
      }),
      signal:AbortSignal.timeout(60000)
    }
  );

  const result = await readApiJson(response, "Vercel execution");

  if (!response.ok || result.ok !== true || result.protectionVerified !== true) {
    return {
      ok:false,
      error:result.error || "EXECUTION_NOT_CONFIRMED",
      status:response.status
    };
  }

  return result;
}

async function runVercelPositionManager(env) {
  if (!env.SIGNAL_DEDUPE) throw new Error("SIGNAL_DEDUPE_KV_MISSING");
  const key = "live:trade:active";
  const raw = await env.SIGNAL_DEDUPE.get(key);
  if (!raw) return { managed: false, reason: "NO_ACTIVE_TRADE" };

  let trade;
  try { trade = JSON.parse(raw); }
  catch { throw new Error("ACTIVE_TRADE_STATE_INVALID"); }

  if (!env.REAL_TRADING_API_SECRET) throw new Error("POSITION_MANAGER_SECRET_MISSING");
  const response = await fetch("https://grafik-analiz.vercel.app/api/real-trading-manage", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + env.REAL_TRADING_API_SECRET
    },
    body: JSON.stringify({ trade }),
    signal: AbortSignal.timeout(25000)
  });
  const result = await readApiJson(response, "Vercel position manager");

  if (!response.ok || result.ok !== true) {
    const reason = String(result.error || "POSITION_MANAGEMENT_FAILED");
    const alertKey = "live:manager-error:" + String(trade.tradeId || trade.symbol) + ":" + reason;
    if (!(await env.SIGNAL_DEDUPE.get(alertKey))) {
      await sendTelegram(env, "🚨 POZİSYON YÖNETİCİSİ UYARISI\n" +
        trade.symbol + " " + trade.direction + "\n" + reason +
        "\nMevcut koruma emirleri korunmuştur; hesap ve emirler kontrol edilmeli.");
      await env.SIGNAL_DEDUPE.put(alertKey, "sent", { expirationTtl: 3600 });
    }
    return { managed: false, error: reason };
  }

  if (result.closed === true) {
    await env.SIGNAL_DEDUPE.delete(key);
    await sendTelegram(env, "✅ POZİSYON KAPANDI\n" + trade.symbol +
      "\nPozisyon sıfırlandı ve bu işleme ait koruma emirleri temizlendi.");
    return { managed: true, closed: true };
  }

  if (!result.trade || result.trade.symbol !== trade.symbol) {
    throw new Error("POSITION_MANAGER_STATE_INVALID");
  }
  await env.SIGNAL_DEDUPE.put(key, JSON.stringify(result.trade));

  for (const warning of (Array.isArray(result.warnings) ? result.warnings : [])) {
    const alertKey = "live:manager-warning:" + String(trade.tradeId || trade.symbol) + ":" + warning;
    if (!(await env.SIGNAL_DEDUPE.get(alertKey))) {
      await sendTelegram(env, "⚠️ POZİSYON YÖNETİCİSİ\n" + trade.symbol +
        "\n" + warning + "\nEski koruma emri doğrulanmadan iptal edilmez.");
      await env.SIGNAL_DEDUPE.put(alertKey, "sent", { expirationTtl: 3600 });
    }
  }
  return { managed: true, closed: false, warnings: result.warnings || [] };
}

async function bybitFallback(path) {
  // Türkiye ve global erişim için resmi Bybit API alan adlarını sırayla dene.
  const hosts = ["https://api.bybit.tr", "https://api.bytick.com", "https://api.bybit.com"];
  let pathname = "";
  /** @type {Record<string, string>} */
  let params = {};
  let label = "Bybit API";

  if (path.startsWith("/fapi/v1/klines")) {
    const p = new URLSearchParams(path.split("?")[1] || "");
    const intervalMap = { "1m":"1", "3m":"3", "5m":"5", "15m":"15", "30m":"30", "1h":"60", "2h":"120", "4h":"240", "6h":"360", "8h":"480", "12h":"720", "1d":"D", "1w":"W", "1M":"M" };
    const interval = intervalMap[p.get("interval")];
    if (!interval) throw new Error("Bybit yedek veri: desteklenmeyen zaman dilimi.");
    pathname = "/v5/market/kline";
    params = { category:"linear", symbol:p.get("symbol"), interval, limit:p.get("limit") || "100" };
    label = "Bybit kline API";
  } else if (path === "/fapi/v1/exchangeInfo") {
    pathname = "/v5/market/instruments-info";
    params = { category:"linear", limit:"1000" };
    label = "Bybit enstrüman API";
  } else if (path === "/fapi/v1/ticker/24hr") {
    pathname = "/v5/market/tickers";
    params = { category:"linear" };
    label = "Bybit ticker API";
  } else {
    throw new Error("Bu Binance isteği için Bybit yedek dönüşümü tanımlı değil: " + path);
  }

  let lastError = null;
  for (const host of hosts) {
    try {
      const url = new URL(host);
      url.pathname = pathname;
      url.search = new URLSearchParams(params).toString();
      const response = await fetch(url.toString(), {
        headers: { "Accept":"application/json", "User-Agent":"Mozilla/5.0" },
        signal: AbortSignal.timeout(12000)
      });
      const data = await readApiJson(response, label + " (" + host + ")");
      if (!response.ok || data.retCode !== 0) {
        throw new Error(label + " HTTP " + response.status + ": " + (data.retMsg || "API hatası"));
      }
      if (pathname.endsWith("/kline")) {
        const duration = ({ "1":"60000","3":"180000","5":"300000","15":"900000","30":"1800000","60":"3600000","120":"7200000","240":"14400000","360":"21600000","480":"28800000","720":"43200000","D":"86400000","W":"604800000","M":"2592000000" })[params.interval];
        return (data.result.list || []).slice().reverse().map(row => {
          const openTime = Number(row[0]);
          return [openTime,row[1],row[2],row[3],row[4],row[5],openTime+Number(duration)-1,row[6] || "0","0","0","0","0"];
        });
      }
      if (pathname.endsWith("/instruments-info")) {
        return { symbols:(data.result.list || []).filter(x => x.quoteCoin === "USDT" && x.contractType === "LinearPerpetual").map(x => ({ symbol:x.symbol, status:x.status === "Trading" ? "TRADING" : x.status, contractType:"PERPETUAL", quoteAsset:x.quoteCoin })) };
      }
      return (data.result.list || []).map(x => ({ symbol:x.symbol, quoteVolume:x.turnover24h || "0", lastPrice:x.lastPrice || "0", priceChangePercent:(Number(x.price24hPcnt || 0)*100).toString() }));
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(label + " tüm resmi adreslerde başarısız oldu. Son hata: " + (lastError?.message || String(lastError)));
}


async function okxFallback(path) {
  let endpoint="", interval="";
  if(path.startsWith("/fapi/v1/klines")){
    const p=new URLSearchParams(path.split("?")[1]||"");
    const symbol=(p.get("symbol")||"").toUpperCase(); interval=p.get("interval")||"";
    const bars={"1m":"1m","3m":"3m","5m":"5m","15m":"15m","30m":"30m","1h":"1H","2h":"2H","4h":"4H","6h":"6H","8h":"8H","12h":"12H","1d":"1D","1w":"1W","1M":"1M"};
    const base=symbol.endsWith("USDT")?symbol.slice(0,-4):"";
    if(!bars[interval]||!base)throw new Error("OKX mum isteği için sembol/zaman dilimi geçersiz.");
    endpoint="https://www.okx.com/api/v5/market/candles?"+new URLSearchParams({instId:base+"-USDT-SWAP",bar:bars[interval],limit:p.get("limit")||"100"});
  } else if(path==="/fapi/v1/exchangeInfo") endpoint="https://www.okx.com/api/v5/public/instruments?instType=SWAP";
  else if(path==="/fapi/v1/ticker/24hr") endpoint="https://www.okx.com/api/v5/market/tickers?instType=SWAP";
  else throw new Error("OKX için desteklenmeyen istek: "+path);
  const response=await fetch(endpoint,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(12000)});
  const data=await readApiJson(response,"OKX API");
  if(!response.ok||data.code!=="0")throw new Error("OKX HTTP "+response.status+": "+(data.msg||"API hatası"));
  if(path.startsWith("/fapi/v1/klines")){
    const ms=({"1m":60000,"3m":180000,"5m":300000,"15m":900000,"30m":1800000,"1h":3600000,"2h":7200000,"4h":14400000,"6h":21600000,"8h":28800000,"12h":43200000,"1d":86400000,"1w":604800000,"1M":2592000000})[interval];
    return (data.data||[]).slice().reverse().map(r=>{const t=Number(r[0]);return [t,r[1],r[2],r[3],r[4],r[5],t+ms-1,r[7]||r[6]||"0","0","0","0","0"];});
  }
  if(path==="/fapi/v1/exchangeInfo")return {symbols:(data.data||[]).filter(x=>x.state==="live"&&x.ctType==="linear"&&x.settleCcy==="USDT"&&x.instId.endsWith("-USDT-SWAP")).map(x=>({symbol:x.instId.replace("-USDT-SWAP","")+"USDT",status:"TRADING",contractType:"PERPETUAL",quoteAsset:"USDT"}))};
  return (data.data||[]).filter(x=>x.instId.endsWith("-USDT-SWAP")).map(x=>{const last=Number(x.last||0),open=Number(x.open24h||0);return {symbol:x.instId.replace("-USDT-SWAP","")+"USDT",quoteVolume:(Number(x.volCcy24h||0)*last).toString(),lastPrice:x.last||"0",priceChangePercent:open>0?((last/open-1)*100).toString():"0"};});
}
async function gateFallback(path) {
  const base="https://api.gateio.ws/api/v4";
  const headers={"Accept":"application/json"};
  const intervalMap={"1m":"1m","3m":"5m","5m":"5m","15m":"15m","30m":"30m","1h":"1h","2h":"1h","4h":"4h","6h":"4h","8h":"8h","12h":"8h","1d":"1d","1w":"7d"};
  const durationMs={"1m":60000,"3m":300000,"5m":300000,"15m":900000,"30m":1800000,"1h":3600000,"2h":3600000,"4h":14400000,"6h":14400000,"8h":28800000,"12h":28800000,"1d":86400000,"1w":604800000};
  const request=async(url,label)=>{
    const response=await fetch(url,{headers,signal:AbortSignal.timeout(12000)});
    const data=await readApiJson(response,label);
    if(!response.ok||!Array.isArray(data))throw new Error(label+" HTTP "+response.status+": "+(data?.message||data?.label||"API yanıtı geçersiz"));
    return data;
  };
  if(path.startsWith("/fapi/v1/klines")){
    const p=new URLSearchParams(path.split("?")[1]||"");
    const symbol=(p.get("symbol")||"").toUpperCase();
    const interval=p.get("interval")||"15m";
    const contract=symbol.endsWith("USDT")?symbol.slice(0,-4)+"_USDT":"";
    if(!contract||!intervalMap[interval])throw new Error("Gate mum isteği için parite/zaman dilimi geçersiz.");
    const limit=Math.min(1000,Math.max(1,Number(p.get("limit")||100)));
    const rows=await request(base+"/futures/usdt/candlesticks?"+new URLSearchParams({contract,interval:intervalMap[interval],limit:String(limit)}),"Gate Futures mum API");
    const ms=durationMs[interval];
    return rows.map(x=>{const t=Number(x.t)*1000;return [t,x.o,x.h,x.l,x.c,x.v||"0",t+ms-1,x.sum||"0","0","0","0","0"];}).sort((a,b)=>Number(a[0])-Number(b[0]));
  }
  if(path==="/fapi/v1/exchangeInfo"){
    const rows=await request(base+"/futures/usdt/contracts","Gate Futures sözleşme API");
    return {symbols:rows.filter(x=>String(x.name||"").endsWith("_USDT")&&String(x.in_delisting||"0")!=="1"&&String(x.status||"trading").toLowerCase()==="trading").map(x=>({symbol:x.name.replace("_",""),status:"TRADING",contractType:"PERPETUAL",quoteAsset:"USDT"}))};
  }
  if(path==="/fapi/v1/ticker/24hr"){
    const rows=await request(base+"/futures/usdt/tickers","Gate Futures ticker API");
    return rows.filter(x=>String(x.contract||"").endsWith("_USDT")).map(x=>({symbol:x.contract.replace("_",""),lastPrice:x.last||"0",quoteVolume:x.volume_24h_usd||x.volume_24h_quote||x.volume_24h||"0",priceChangePercent:x.change_percentage||"0"}));
  }
  throw new Error("Gate için desteklenmeyen istek: "+path);
}

async function getMarketDataWithSource(path){
  const errors=[];
  const providers = [
    ["Binance", async () => await binance(path)],
    ["OKX", async () => await okxFallback(path)],
    ["Bybit", async () => await bybitFallback(path)],
    ["Gate.io", async () => await gateFallback(path)]
  ];
  for (const [name, fetchData] of providers) {
    try {
      return { source:name, data:await fetchData() };
    } catch (error) {
      errors.push(name + ": " + (error?.message || String(error)));
    }
  }
  throw new Error("Tüm piyasa sağlayıcıları başarısız. " + errors.join(" | "));
}

async function getMarketData(path){
  const result = await getMarketDataWithSource(path);
  return result.data;
}

async function binance(path) {
  const url = new URL("https://fapi.binance.com" + path);
  let primaryError = null;
  try {
    const response = await fetch(url.toString(), {
      headers: { "Accept": "application/json", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(12000)
    });
    const data = await readApiJson(response, "Binance Futures API");
    if (!response.ok || (data && typeof data === "object" && data.code && Number(data.code) < 0)) {
      throw new Error("Binance Futures HTTP " + response.status + ": " + (data.msg || "API hatası"));
    }
    return data;
  } catch (error) {
    primaryError = error;
  }
  throw new Error("Binance Futures erişemedi: " + primaryError.message);
}



function getBinanceAccountConfig(env) {
  const mode = env.BINANCE_FUTURES_ENV;

  if (mode === "demo") {
    if (!env.BINANCE_DEMO_API_KEY || !env.BINANCE_DEMO_API_SECRET) {
      throw new Error("Binance Demo API Key veya Secret eksik.");
    }
    return {
      baseUrl: "https://demo-fapi.binance.com",
      apiKey: env.BINANCE_DEMO_API_KEY,
      apiSecret: env.BINANCE_DEMO_API_SECRET
    };
  }

  if (mode === "live") {
    if (!env.BINANCE_API_KEY || !env.BINANCE_API_SECRET) {
      throw new Error("Binance Live API Key veya Secret eksik.");
    }
    return {
      baseUrl: "https://fapi.binance.com",
      apiKey: env.BINANCE_API_KEY,
      apiSecret: env.BINANCE_API_SECRET
    };
  }

  throw new Error("BINANCE_FUTURES_ENV demo veya live olarak ayarlanmalı.");
}

async function binanceSignedResponse(path, env) {
  const accountConfig = getBinanceAccountConfig(env);
  const params = new URLSearchParams({
    recvWindow: "5000",
    timestamp: String(Date.now())
  });

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(accountConfig.apiSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(params.toString())
  );

  const hex = Array.from(new Uint8Array(signature),
    b => b.toString(16).padStart(2, "0")
  ).join("");

  params.set("signature", hex);

  return fetch(
    accountConfig.baseUrl + path + "?" + params.toString(),
    {
      method: "GET",
      headers: {
        "X-MBX-APIKEY": accountConfig.apiKey,
        "Accept": "application/json"
      },
      signal: AbortSignal.timeout(12000)
    }
  );
}

async function binanceSignedGet(path, env) {
  const response = await binanceSignedResponse(path, env);
  const data = await readApiJson(response, "Binance imzalı hesap API");

  if (!response.ok ||
      (data && typeof data === "object" && Number(data.code) < 0)) {
    throw new Error(
      "Binance hesap API HTTP " + response.status + ": " +
      (data.msg || "API hatası")
    );
  }

  return data;
}

async function binanceSignedDiagnostic(env) {
  try {
    const response = await binanceSignedResponse("/fapi/v2/account", env);
    const raw = await response.text();

    return {
      ok: response.ok,
      mode: env.BINANCE_FUTURES_ENV,
      upstreamStatus: response.status,
      contentType: response.headers.get("content-type") || null,
      server: response.headers.get("server") || null,
      cfRay: response.headers.get("cf-ray") || null,
      bodyPreview: raw.slice(0, 320).replace(/\s+/g, " ").trim(),
      checkedAt: new Date().toISOString()
    };
  } catch (error) {
    return {
      ok: false,
      mode: env.BINANCE_FUTURES_ENV || null,
      error: error?.message || String(error),
      checkedAt: new Date().toISOString()
    };
  }
}

async function getBinanceAccountStatus(env) {
  const account = await binanceSignedGet("/fapi/v2/account", env);
  const usdt = (account.assets || []).find(x => x.asset === "USDT");
  const openPositions = (account.positions || []).filter(p => Math.abs(Number(p.positionAmt || 0)) > 0).map(p => ({
    symbol:p.symbol, positionAmt:p.positionAmt, entryPrice:p.entryPrice, markPrice:p.markPrice,
    unRealizedProfit:p.unRealizedProfit, leverage:p.leverage, isolated:p.isolated
  }));
  return {
    ok:true,
    source:"Binance USDⓈ-M Futures signed read-only endpoint",
    canTrade:Boolean(account.canTrade),
    canDeposit:Boolean(account.canDeposit),
    canWithdraw:Boolean(account.canWithdraw),
    totalWalletBalance:account.totalWalletBalance,
    availableBalance:account.availableBalance,
    totalUnrealizedProfit:account.totalUnrealizedProfit,
    usdt:usdt ? {walletBalance:usdt.walletBalance,availableBalance:usdt.availableBalance,crossWalletBalance:usdt.crossWalletBalance,unrealizedProfit:usdt.unrealizedProfit} : null,
    openPositions,
    openPositionCount:openPositions.length,
    checkedAt:new Date().toISOString()
  };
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

async function getKlinesWithSource(symbol, interval, limit = 100) {
  const path = "/fapi/v1/klines?symbol=" + encodeURIComponent(symbol) + "&interval=" + interval + "&limit=" + limit;
  return getMarketDataWithSource(path);
}

async function getKlines(symbol, interval, limit = 100) {
  const result = await getKlinesWithSource(symbol, interval, limit);
  return result.data;
}


function calcEma(a,n){let o=Array(a.length).fill(null);if(a.length<n)return o;let v=a.slice(0,n).reduce((x,y)=>x+y,0)/n,k=2/(n+1);o[n-1]=v;for(let i=n;i<a.length;i++){v=a[i]*k+v*(1-k);o[i]=v}return o}
function calcRma(a,n){let o=Array(a.length).fill(null);if(a.length<n)return o;let v=a.slice(0,n).reduce((x,y)=>x+y,0)/n;o[n-1]=v;for(let i=n;i<a.length;i++){v=(v*(n-1)+a[i])/n;o[i]=v}return o}
function calcRsiWilder(closes,n=14){if(closes.length<=n)return 50;const gains=[],losses=[];for(let i=1;i<closes.length;i++){const d=closes[i]-closes[i-1];gains.push(Math.max(d,0));losses.push(Math.max(-d,0))}const ag=calcRma(gains,n),al=calcRma(losses,n),g=ag.at(-1),l=al.at(-1);if(l===0)return 100;if(g===0)return 0;return 100-100/(1+g/l)}
function toBars(rows){return rows.map(k=>({time:Math.floor(Number(k[0])/1000),open:Number(k[1]),high:Number(k[2]),low:Number(k[3]),close:Number(k[4]),volume:Number(k[5]),closeTime:Number(k[6])}))}
function isExcludedNonCrypto(symbol){return /^(XAU|XAG|NVDA|SOXL|SOXS|EWY|TSLA|AAPL|AMZN|MSFT|META|GOOGL|COIN|MSTR|USO|UNG|GLD|SLV|ANTHROPIC|SNDK|SKHYNIX|MU|QQQ|SPY|IWM|DIA|AMD|INTC|AVGO|ORCL|IBM|NFLX|PLTR|HOOD|BABA|TQQQ|SQQQ)USDT$/.test(String(symbol||"").toUpperCase())}
function calcUtBotSignal(bars,keyValue=3,atrPeriod=10){
  if(!Array.isArray(bars)||bars.length<atrPeriod+2)return {signal:"NONE",stop:null,atr:null};
  const tr=bars.map((b,i)=>i===0?b.high-b.low:Math.max(b.high-b.low,Math.abs(b.high-bars[i-1].close),Math.abs(b.low-bars[i-1].close)));
  const atr=calcRma(tr,atrPeriod);
  const trailing=Array(bars.length).fill(null);
  for(let i=0;i<bars.length;i++){
    if(atr[i]===null)continue;
    const src=bars[i].close,prevSrc=i>0?bars[i-1].close:src;
    const prevStop=i>0&&Number.isFinite(trailing[i-1])?trailing[i-1]:0;
    const loss=keyValue*atr[i];
    if(src>prevStop&&prevSrc>prevStop)trailing[i]=Math.max(prevStop,src-loss);
    else if(src<prevStop&&prevSrc<prevStop)trailing[i]=Math.min(prevStop,src+loss);
    else if(src>prevStop)trailing[i]=src-loss;
    else trailing[i]=src+loss;
  }
  const i=bars.length-1,p=i-1;
  if(p<0||!Number.isFinite(trailing[i])||!Number.isFinite(trailing[p]))return {signal:"NONE",stop:trailing[i],atr:atr[i]};
  const buy=bars[p].close<=trailing[p]&&bars[i].close>trailing[i];
  const sell=bars[p].close>=trailing[p]&&bars[i].close<trailing[i];
  return {signal:buy?"BUY":sell?"SELL":"NONE",stop:trailing[i],atr:atr[i],barTime:bars[i].time};
}

function getClosedRows(rows, now=Date.now()) {
  return rows.filter(row => Number(row[6]) < now);
}

function findSwings(bars, left=2, right=2) {
  const highs=[], lows=[];
  for(let i=left;i<bars.length-right;i++){
    let isHigh=true,isLow=true;
    for(let j=i-left;j<=i+right;j++){
      if(j===i)continue;
      if(bars[j].high>=bars[i].high)isHigh=false;
      if(bars[j].low<=bars[i].low)isLow=false;
    }
    if(isHigh)highs.push({index:i,price:bars[i].high});
    if(isLow)lows.push({index:i,price:bars[i].low});
  }
  return {highs,lows};
}

async function analyzeSignalSymbol(symbol,ticker,marketSource="bybit"){
  if(isExcludedNonCrypto(symbol))return null;

  const query = (interval) =>
    "/fapi/v1/klines?" + new URLSearchParams({
      symbol,
      interval,
      limit:"250"
    }).toString();

  const providers = [
    ["Binance", binance],
    ["OKX", okxFallback],
    ["Bybit", bybitFallback],
    ["Gate.io", gateFallback]
  ];

  let market=null, trendMarket=null, source=null;
  const providerErrors=[];

  for(const [name,fetcher] of providers){
    try{
      const [rows15m,rows1h] = await Promise.all([
        fetcher(query("15m")),
        fetcher(query("1h"))
      ]);

      if(!Array.isArray(rows15m)||!Array.isArray(rows1h)){
        throw new Error("Mum verisi dizi formatında değil.");
      }

      if(rows15m.length<200||rows1h.length<200){
        throw new Error("Yeterli sayıda mum verisi alınamadı.");
      }

      market={source:name,data:rows15m};
      trendMarket={source:name,data:rows1h};
      source=name;
      break;
    }catch(error){
      providerErrors.push(name+": "+(error?.message||String(error)));
    }
  }

  if(!market||!trendMarket){
    return null;
  }

  const now = Date.now();
  const closedRows = getClosedRows(market.data,now);
  const trendRows = getClosedRows(trendMarket.data,now);
  const liveRows = market.data.filter(row=>Number(row[6])>=now);

  if(closedRows.length<200||trendRows.length<200)return null;

  const bars=toBars(closedRows),trendBars=toBars(trendRows);
  const last=bars.at(-1),trendLast=trendBars.at(-1);
  const ut=calcUtBotSignal(bars,3,10);
  const closes=bars.map(b=>b.close);
  const trendCloses=trendBars.map(b=>b.close);
  const ema15=calcEma(closes,200).at(-1);
  const ema1h=calcEma(trendCloses,200).at(-1);
  const currentRsi=calcRsiWilder(closes,14);
  const prior=bars.slice(-21,-1);
  const avgVol=prior.reduce((sum,b)=>sum+b.volume,0)/Math.max(1,prior.length);
  const volumeRatio=avgVol>0?last.volume/avgVol:0;

  const rsiOk=currentRsi>=20 && currentRsi<=70;
  const volumeOk=volumeRatio>=1.2;
  const longTrend=last.close>ema15 && trendLast.close>ema1h;
  const shortTrend=last.close<ema15 && trendLast.close<ema1h;

  const direction=
    ut.signal==="BUY" && longTrend && rsiOk && volumeOk ? "LONG" :
    ut.signal==="SELL" && shortTrend && rsiOk && volumeOk ? "SHORT" : "TAKİP";

  const confirmed=direction!=="TAKİP";
  const entry=confirmed?last.close:null;
  const stop=confirmed?(direction==="LONG"?entry*0.985:entry*1.015):null;
  const targets=confirmed
    ? (direction==="LONG"
      ? [entry*1.02,entry*1.025,entry*1.03]
      : [entry*0.98,entry*0.975,entry*0.97])
    : [null,null,null];

  const liveRow=liveRows.length?liveRows[liveRows.length-1]:null;
  let earlyDirection="",earlyEntry=null,earlyStop=null,earlyTp=null,earlyCandleTime=null;

  if(liveRow){
    const liveBars=bars.concat(toBars([liveRow]));
    const liveUt=calcUtBotSignal(liveBars,3,10);
    earlyDirection=liveUt.signal==="BUY"?"LONG":liveUt.signal==="SELL"?"SHORT":"";

    if(earlyDirection){
      earlyEntry=Number(liveRow[4]);
      earlyStop=earlyDirection==="LONG"?earlyEntry*0.98:earlyEntry*1.02;
      earlyTp=earlyDirection==="LONG"?earlyEntry*1.025:earlyEntry*0.975;
      earlyCandleTime=Math.floor(Number(liveRow[0])/1000);
    }
  }

  const score=confirmed
    ? Math.min(100,80+(volumeRatio>=1.2?10:0)+(currentRsi>=55&&direction==="LONG"||currentRsi<=45&&direction==="SHORT"?10:0))
    : 0;

  const reason=direction==="LONG"
    ?"15M UT Bot BUY: kapanmış mum teyidi."
    :direction==="SHORT"
      ?"15M UT Bot SELL: kapanmış mum teyidi."
      :"Son kapanmış 15M mumda yeni UT Bot kesişimi yok.";

  return {
    symbol,
    source,
    direction,
    entry,
    stop,
    tp1:targets[0],
    tp2:targets[1],
    tp3:targets[2],
    riskReward:confirmed?"1R / 1.5R / 2R":"—",
    candleTime:last.time,
    price:last.close,
    score,
    longScore:direction==="LONG"?score:0,
    shortScore:direction==="SHORT"?score:0,
    rsi:Number(currentRsi.toFixed(2)),
    volumeRatio:Number(volumeRatio.toFixed(2)),
    support:ut.stop,
    resistance:ut.stop,
    confirmed,
    earlyDirection,
    earlyEntry,
    earlyStop,
    earlyTp,
    earlyCandleTime,
    timeframe:"15m",
    trend4h:"EMA200 1H + 15M",
    structure1h:"EMA200",
    ema200_1h:Number(ema1h.toFixed(8)),
    ema200_15m:Number(ema15.toFixed(8)),
    ema200_4h:null,
    ema50_1h:null,
    ema20_15m:null,
    strategy:"15M UT Bot Alert (ATR 10, Key 3) — kapanmış mum",
    reason,
    change24h:Number(ticker?.priceChangePercent||0),
    quoteVolume:Number(ticker?.quoteVolume||0)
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


const PAPER_KEY = "paper:ledger:v1";
const PAPER_CONFIG = { initialBalance:10000, leverage:10, riskPct:0.01, maxOpenRiskPct:0.05, tpFractions:[0.4,0.3,0.3] };

async function loadPaper(env) {
  if (!env.SIGNAL_DEDUPE) throw new Error("Sanal işlem defteri için SIGNAL_DEDUPE KV binding gerekli.");
  let state = await env.SIGNAL_DEDUPE.get(PAPER_KEY, "json");
  if (!state || typeof state !== "object") {
    state = { config:PAPER_CONFIG, balance:PAPER_CONFIG.initialBalance, realizedPnl:0, trades:[], createdAt:new Date().toISOString() };
    await env.SIGNAL_DEDUPE.put(PAPER_KEY, JSON.stringify(state));
  }
  return state;
}
async function savePaper(env,state) {
  await env.SIGNAL_DEDUPE.put(PAPER_KEY, JSON.stringify(state));
}
function paperPnl(direction,entry,exit,qty) {
  return (direction === "LONG" ? exit-entry : entry-exit) * qty;
}
async function openPaperSignal(env,signal) {
  if (!env.SIGNAL_DEDUPE || !signal?.confirmed || !["LONG","SHORT"].includes(signal.direction)) return {opened:false,reason:"no-signal"};
  const state=await loadPaper(env);
  const key=signal.symbol+":"+signal.candleTime;
  if (state.trades.some(t=>t.signalKey===key) || state.trades.some(t=>t.symbol===signal.symbol&&t.status==="OPEN")) return {opened:false,reason:"duplicate-or-open"};
  const entry=Number(signal.entry), stop=Number(signal.stop), tp1=Number(signal.tp1), tp2=Number(signal.tp2), tp3=Number(signal.tp3);
  if (![entry,stop,tp1,tp2,tp3].every(Number.isFinite) || entry<=0 || stop<=0) return {opened:false,reason:"invalid-levels"};
  const validLevels = signal.direction==="LONG"
    ? stop<entry && entry<tp1 && tp1<tp2 && tp2<tp3
    : tp3<tp2 && tp2<tp1 && tp1<entry && entry<stop;
  if (!validLevels) return {opened:false,reason:"invalid-level-order"};
  const distance=Math.abs(entry-stop), fraction=distance/entry;
  if (fraction<=0 || fraction>0.04) return {opened:false,reason:"invalid-stop-distance"};
  const equity=state.balance+state.trades.reduce((sum,t)=>sum+(t.status==="OPEN"?Number(t.realizedPnl||0):0),0);
  const riskAmount=equity*PAPER_CONFIG.riskPct;
  const openRisk=state.trades.filter(t=>t.status==="OPEN").reduce((sum,t)=>sum+Number(t.riskAmount||0)-Number(t.realizedRiskCredit||0),0);
  if (openRisk+riskAmount>equity*PAPER_CONFIG.maxOpenRiskPct) return {opened:false,reason:"open-risk-cap"};
  const qty=riskAmount/distance;
  const notional=qty*entry;
  const margin=notional/PAPER_CONFIG.leverage;
  if (margin>equity) return {opened:false,reason:"margin-cap"};
  const trade={id:key,signalKey:key,symbol:signal.symbol,direction:signal.direction,entry,initialStop:stop,stop,tp1,tp2,tp3,qty,remainingQty:qty,notional,margin,leverage:PAPER_CONFIG.leverage,riskAmount,realizedPnl:0,realizedRiskCredit:0,tpHits:[],stopStage:0,targetModel:"TP_2_2.5_3_SL_1.5",status:"OPEN",openedAt:new Date().toISOString(),signalTime:signal.candleTime,lastPrice:entry};
  state.trades.unshift(trade);
  await savePaper(env,state);
  return {opened:true,trade};
}
async function markPaperTrades(env,prices) {
  if (!env.SIGNAL_DEDUPE) return {updated:0};
  const state=await loadPaper(env); let updated=0;
  for (const t of state.trades.filter(x=>x.status==="OPEN")) {
    const long=t.direction==="LONG";
    const hits=Array.isArray(t.tpHits)?t.tpHits:[];
    const stagedTargets=Math.abs(Number(t.tp1)-Number(t.tp2))>=1e-10 || Math.abs(Number(t.tp2)-Number(t.tp3))>=1e-10;
    // Repair stop levels for staged trades whose TP was recorded before the stop move was persisted.
    if (stagedTargets && hits.includes(2)) {
      const desiredStop=Number(t.tp1);
      const currentStop=Number(t.stop);
      const tighter=Number.isFinite(desiredStop) && (!Number.isFinite(currentStop) || (long?desiredStop>currentStop:desiredStop<currentStop));
      if (tighter) { t.stop=desiredStop; t.stopStage=2; t.stopMovedAt=new Date().toISOString(); updated++; }
    } else if (stagedTargets && hits.includes(1)) {
      const desiredStop=Number(t.entry);
      const currentStop=Number(t.stop);
      const tighter=Number.isFinite(desiredStop) && (!Number.isFinite(currentStop) || (long?desiredStop>currentStop:desiredStop<currentStop));
      if (tighter) { t.stop=desiredStop; t.stopStage=1; t.stopMovedAt=new Date().toISOString(); updated++; }
    }
    const price=Number(prices[t.symbol]);
    if (!Number.isFinite(price)||price<=0) continue;
    t.lastPrice=price; t.updatedAt=new Date().toISOString();
    const stopHit=long?price<=t.stop:price>=t.stop;
    if (stopHit) {
      const pnl=paperPnl(t.direction,t.entry,t.stop,t.remainingQty);
      t.realizedPnl+=pnl; t.remainingQty=0; t.status="STOP"; t.closedAt=new Date().toISOString(); t.closePrice=t.stop;
      state.balance+=t.realizedPnl; state.realizedPnl+=t.realizedPnl; updated++; continue;
    }
    const targets=[t.tp1,t.tp2,t.tp3];
    const singleTarget=Math.abs(Number(t.tp1)-Number(t.tp2))<1e-10 && Math.abs(Number(t.tp2)-Number(t.tp3))<1e-10;
    if(singleTarget) {
      const hit=long?price>=Number(t.tp1):price<=Number(t.tp1);
      if(hit) {
        const portion=t.remainingQty;
        const pnl=paperPnl(t.direction,t.entry,Number(t.tp1),portion);
        t.realizedPnl+=pnl; t.remainingQty=0; t.tpHits=[1,2,3]; updated++;
        t.status="OK"; t.closedAt=new Date().toISOString(); t.closePrice=Number(t.tp1);
        state.balance+=t.realizedPnl; state.realizedPnl+=t.realizedPnl;
      }
      continue;
    }
    const fractions=PAPER_CONFIG.tpFractions;
    for(let i=0;i<3;i++) {
      t.tpHits=t.tpHits||[];
      if(t.tpHits.includes(i+1)) continue;
      const hit=long?price>=targets[i]:price<=targets[i];
      if(!hit) break;
      const portion=Math.min(t.qty*fractions[i],t.remainingQty);
      const pnl=paperPnl(t.direction,t.entry,targets[i],portion);
      t.realizedPnl+=pnl; t.remainingQty-=portion; t.tpHits.push(i+1); updated++;
      if(i===0) { t.stop=t.entry; t.stopStage=1; t.stopMovedAt=new Date().toISOString(); }
      if(i===1) { t.stop=Number(t.tp1); t.stopStage=2; t.stopMovedAt=new Date().toISOString(); }
    }
    if(t.remainingQty<=t.qty*0.000001) {
      t.remainingQty=0; t.status="OK"; t.closedAt=new Date().toISOString(); t.closePrice=t.tp3;
      state.balance+=t.realizedPnl; state.realizedPnl+=t.realizedPnl;
    }
  }
  if(updated) await savePaper(env,state);
  return {updated};
}
async function paperSnapshot(env) {
  const state=await loadPaper(env);
  const open=state.trades.filter(t=>t.status==="OPEN");
  const closed=state.trades.filter(t=>t.status!=="OPEN");
  const unrealized=open.reduce((sum,t)=>sum+paperPnl(t.direction,t.entry,Number(t.lastPrice||t.entry),t.remainingQty),0);
  const wins=closed.filter(t=>t.realizedPnl>0).length;
  return {ok:true,config:state.config,balance:Number(state.balance.toFixed(4)),realizedPnl:Number(state.realizedPnl.toFixed(4)),unrealizedPnl:Number(unrealized.toFixed(4)),equity:Number((state.balance+open.reduce((sum,t)=>sum+Number(t.realizedPnl||0),0)+unrealized).toFixed(4)),openCount:open.length,closedCount:closed.length,winRate:closed.length?Number((wins/closed.length*100).toFixed(2)):0,trades:state.trades.slice(0,200)};
}

async function scheduledScan(env) {
  if (!env.SIGNAL_DEDUPE) throw new Error("SIGNAL_DEDUPE KV binding eksik; zamanlanmış tarama ve tekrar engelleme için gerekli.");
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error("Telegram Secret eksik: TELEGRAM_BOT_TOKEN ve TELEGRAM_CHAT_ID tanımlanmalı.");
  const [info,tickers]=await Promise.all([getMarketData("/fapi/v1/exchangeInfo"),getMarketData("/fapi/v1/ticker/24hr")]);
  const allowed=new Set(info.symbols.filter(s=>s.status==="TRADING"&&s.contractType==="PERPETUAL"&&s.quoteAsset==="USDT"&&!isExcludedNonCrypto(s.symbol)).map(s=>s.symbol));
  const universe=tickers.filter(t=>allowed.has(t.symbol)).sort((a,b)=>Number(b.quoteVolume)-Number(a.quoteVolume)).slice(0,100);
  const cursorKey="scanner:top100:cursor";
  const cursor=Number(await env.SIGNAL_DEDUPE.get(cursorKey)||0)%3;
  const offset=cursor*34;
  const top=universe.slice(offset,offset+34);
  await env.SIGNAL_DEDUPE.put(cursorKey,String((cursor+1)%3));
  let sentEarly=0,sentConfirmed=0,errors=[];
  const fmt=n=>Number(n).toLocaleString("en-US",{maximumFractionDigits:8});
  for(let offset=0;offset<top.length;offset+=5){
    const batch=await Promise.all(top.slice(offset,offset+5).map(async ticker=>{
      try{return await analyzeSignalSymbol(ticker.symbol,ticker,"bybit");}
      catch(e){errors.push(ticker.symbol+": "+e.message);return null;}
    }));
    for(const signal of batch.filter(Boolean)){
      if(signal.earlyDirection&&signal.earlyCandleTime){
        const earlyKey="early:"+signal.symbol+":"+signal.earlyCandleTime;
        if(!(await env.SIGNAL_DEDUPE.get(earlyKey))){
          const icon=signal.earlyDirection==="LONG"?"🟢":"🔴";
          const msg=icon+" "+signal.symbol+" · ERKEN "+signal.earlyDirection+
            "\n📍 Anlık giriş: "+fmt(signal.earlyEntry)+
            "\n🛑 Stop: "+fmt(signal.earlyStop)+
            "\n🎯 Hedef: "+fmt(signal.earlyTp)+
            "\n⏱ 15M mum kapanmadan oluşan geçici UT Bot sinyali. Teyit değildir; sanal işlem açılmaz.";
          try{await sendTelegram(env,msg);await env.SIGNAL_DEDUPE.put(earlyKey,"sent",{expirationTtl:172800});sentEarly++;}
          catch(e){errors.push(signal.symbol+" erken Telegram: "+e.message);}
        }
      }
      if(signal.confirmed&&["LONG","SHORT"].includes(signal.direction)&&[signal.entry,signal.stop,signal.tp1,signal.tp2,signal.tp3].every(v=>Number.isFinite(Number(v)))&&signal.candleTime){
        const key="signal:"+signal.symbol+":"+signal.candleTime;
        if(await env.SIGNAL_DEDUPE.get(key))continue;
        const icon=signal.direction==="LONG"?"🟢":"🔴";
        const msg=icon+" "+signal.symbol+" · TEYİTLİ "+signal.direction+
          "\n📍 Giriş: "+fmt(signal.entry)+
          "\n🛑 Stop: "+fmt(signal.stop)+
          "\n🎯 TP1: "+fmt(signal.tp1)+" · TP2: "+fmt(signal.tp2)+" · TP3: "+fmt(signal.tp3)+
          "\n📊 Hacim oranı: "+signal.volumeRatio+" · Puan: "+signal.score+"/100"+
          "\n⏱ 15M kapanış: "+new Date(signal.candleTime*1000).toISOString()+
          "\nTradingView UT Bot Alert (ATR 10, Key 3) — kapanmış mum teyidi.";
        try{
          if(signal.source !== "Binance"){
            await sendTelegram(env,msg+"\n⚠️ Preflight yapılmadı: Kaynak "+String(signal.source||"bilinmiyor")+". Sanal işlem açılmadı.");
            await env.SIGNAL_DEDUPE.put(key,"sent-non-binance",{expirationTtl:1209600});
            sentConfirmed++;
            continue;
          }

          const preflight = await runVercelPreflight(env,signal);
          if(!preflight.ok){
            await sendTelegram(env,msg+"\n⛔ Vercel preflight RED: "+String(preflight.error||"kontrol başarısız")+". Sanal işlem açılmadı.");
            await env.SIGNAL_DEDUPE.put(key,"preflight-rejected",{expirationTtl:1209600});
            errors.push(signal.symbol+" preflight reddedildi: "+String(preflight.error||"bilinmeyen hata"));
            continue;
          }

          const executionEnabled =
            (env.BINANCE_FUTURES_ENV === "demo" &&
             env.REAL_TRADING_DEMO_EXECUTION_ENABLED === "true") ||
            (env.BINANCE_FUTURES_ENV === "live" &&
             env.LIVE_TRADING === "true" &&
             env.REAL_TRADING_EXECUTION_ENABLED === "true");

          if (executionEnabled) {
            const executed = await runVercelExecution(env,signal);
            if (!executed?.ok || executed.protectionVerified !== true) {
              const reason = signal.symbol+": Emir yürütme onaylanmadı: "+
                String(executed?.error||"koruma emirleri doğrulanamadı");
              errors.push(reason);
              await env.SIGNAL_DEDUPE.put(key,"execution-rejected",{expirationTtl:1209600});
              await sendTelegram(env,"⛔ "+reason+"\nOtomatik tekrar engellendi; hesap kontrol edilmeli.");
              continue;
            }

            const liveTrade = {
              tradeId: signal.symbol + ":" + String(signal.candleTime),
              symbol: executed.symbol,
              direction: executed.direction,
              candleTime: Number(signal.candleTime),
              averagePrice: Number(executed.averagePrice),
              executedQty: Number(executed.executedQty),
              levels: executed.levels,
              tpQuantities: executed.tpQuantities,
              protectiveOrderIds: executed.protectiveOrderIds.map(Number),
              stopAlgoId: Number(executed.protectiveOrderIds[0]),
              tpAlgoIds: executed.protectiveOrderIds.slice(1).map(Number),
              stopStage: 0,
              pendingStopCancelIds: [],
              createdAt: new Date().toISOString()
            };
            try {
              await env.SIGNAL_DEDUPE.put("live:trade:active", JSON.stringify(liveTrade));
            } catch (stateError) {
              const fatal = "GERÇEK POZİSYON AÇILDI ancak yönetici kaydı yazılamadı: " +
                signal.symbol + " / " + stateError.message;
              errors.push(fatal);
              await sendTelegram(env, "🚨 " + fatal +
                "\nİlk SL/TP emirleri Binance'te doğrulandı; yeni işlem açılmamalı ve hesap hemen kontrol edilmeli.");
              await env.SIGNAL_DEDUPE.put(key,"execution-state-persist-failed",{expirationTtl:1209600});
              continue;
            }
            await env.SIGNAL_DEDUPE.put(key,"executed",{expirationTtl:1209600});
            sentConfirmed++;
            await sendTelegram(env,msg+
              "\n✅ Binance emri açıldı. SL/TP korumaları doğrulandı; pozisyon yöneticisine kaydedildi.");
            continue;
          }

          const opened=await openPaperSignal(env,signal);
          if(!opened?.opened){
            const reason=signal.symbol+": Preflight onaylandı ancak sanal işlem açılamadı: "+String(opened?.reason||"bilinmeyen neden");
            errors.push(reason);
            await sendTelegram(env,"⚠️ "+reason);
            await env.SIGNAL_DEDUPE.put(key,"paper-not-opened",{expirationTtl:1209600});
            continue;
          }
          await env.SIGNAL_DEDUPE.put(key,"sent",{expirationTtl:1209600});
          sentConfirmed++;
          try {
            await sendTelegram(env,msg+"\n✅ Vercel preflight: ONAYLANDI (sanal işlem açıldı, emir gönderilmedi).");
          } catch (telegramError) {
            errors.push(signal.symbol+": Sanal işlem açıldı ancak Telegram bildirimi başarısız: "+telegramError.message);
            console.error("Telegram notification failed:",signal.symbol,telegramError);
          }
        }catch(e){
          const reason=signal.symbol+": Preflight/işlem bağlantı hatası: "+e.message+". Sanal işlem açılmadı.";
          errors.push(reason);
          console.error("Cron preflight failed:",signal.symbol,e);
          try{await sendTelegram(env,"⚠️ "+reason);}
          catch(te){errors.push("Telegram: "+te.message);}
        }
      }
    }
  }
  // Manage every open paper position on each cron run, independent of the rotating 34-symbol scan slice.
  // Use the full 24h ticker response so open positions outside this scan batch are updated too.
  try{
    const allPrices=Object.fromEntries(tickers.map(t=>[t.symbol,Number(t.lastPrice||0)]));
    const paperResult=await markPaperTrades(env,allPrices);
    if(paperResult.updated) console.log("Paper trades updated:",paperResult.updated);
  }catch(e){errors.push("Sanal işlem fiyat güncelleme: "+e.message);}
  return {scanned:top.length,universe:top.length,sentEarly,sentConfirmed,errors:errors.slice(0,10),planMode:"CRON_15M_TOP100_ROTATING_34_BINANCE_BYBIT_OKX"};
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

async function runScanner(limit = 48, env = null, offset = 0) {
  const providers = [
    ["Binance", binance],
    ["OKX", okxFallback],
    ["Bybit", bybitFallback],
    ["Gate.io", gateFallback]
  ];

  let info = null;
  let tickers = null;
  let scannerSource = null;
  const providerErrors = [];

  for (const [name, fetcher] of providers) {
    try {
      const [exchangeInfo, tickerData] = await Promise.all([
        fetcher("/fapi/v1/exchangeInfo"),
        fetcher("/fapi/v1/ticker/24hr")
      ]);

      if (!Array.isArray(exchangeInfo?.symbols) || !Array.isArray(tickerData)) {
        throw new Error("Piyasa verisi beklenen formatta değil.");
      }

      info = exchangeInfo;
      tickers = tickerData;
      scannerSource = name;
      break;
    } catch (error) {
      providerErrors.push(name + ": " + (error?.message || String(error)));
    }
  }

  if (!info || !tickers) {
    throw new Error("Tarayıcı piyasa listesi alınamadı: " + providerErrors.join(" | "));
  }

  const allowed = new Set(info.symbols
    .filter(s => s.status === "TRADING" && s.contractType === "PERPETUAL" && s.quoteAsset === "USDT" && !isExcludedNonCrypto(s.symbol))
    .map(s => s.symbol));

  const top = tickers.filter(t => allowed.has(t.symbol))
    .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
    .slice(Math.max(0, offset), Math.max(0, offset) + Math.min(100, limit));
  const results = [];
  for (let i = 0; i < top.length; i += 5) {
    const batch = await Promise.all(top.slice(i, i + 5).map(async ticker => {
      try {
        const item = await analyzeSignalSymbol(ticker.symbol, ticker, "bybit");
        if (!item) return { symbol:ticker.symbol, direction:"TAKİP", confirmed:false, entry:null, stop:null, tp1:null, tp2:null, reason:"Sinyal verisi yetersiz." };
        item.change24h = Number(ticker.priceChangePercent || 0);
        item.quoteVolume = Number(ticker.quoteVolume || 0);
        item.scannerSource = scannerSource;
        return item;
      } catch (error) {
        return { symbol: ticker.symbol, error: error.message };
      }
    }));
    results.push(...batch);
  }
  let openedCount=0,telegramSent=0,telegramErrors=[];
  if(env?.SIGNAL_DEDUPE){
    for(const signal of results.filter(x=>x?.confirmed&&["LONG","SHORT"].includes(x.direction))){
      const key="signal:"+signal.symbol+":"+signal.candleTime;
      if(await env.SIGNAL_DEDUPE.get(key)) continue;
      try{
        if(signal.source !== "Binance"){
          const reason=signal.symbol+": Binance dışı kaynak; preflight yapılmadı, sanal işlem açılmadı.";
          telegramErrors.push(reason);
          await env.SIGNAL_DEDUPE.put(key,"sent-non-binance",{expirationTtl:1209600});
          if(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID){
            try{await sendTelegram(env,"⛔ "+reason);}catch(e){telegramErrors.push("Telegram: "+e.message);}
          }
          continue;
        }
        const preflight=await runVercelPreflight(env,signal);
        if(!preflight.ok){
          const reason=signal.symbol+": Vercel preflight reddedildi: "+String(preflight.error||"bilinmeyen hata")+". Sanal işlem açılmadı.";
          telegramErrors.push(reason);
          await env.SIGNAL_DEDUPE.put(key,"preflight-rejected",{expirationTtl:1209600});
          if(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID){
            try{await sendTelegram(env,"⛔ "+reason);}catch(e){telegramErrors.push("Telegram: "+e.message);}
          }
          continue;
        }
        const opened=await openPaperSignal(env,signal);
        if(!opened?.opened){
          const reason=signal.symbol+": Preflight onaylandı ancak sanal işlem açılamadı: "+String(opened?.reason||"bilinmeyen neden");
          telegramErrors.push(reason);
          await env.SIGNAL_DEDUPE.put(key,"paper-not-opened",{expirationTtl:1209600});
          if(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID){
            try{await sendTelegram(env,"⚠️ "+reason);}catch(e){telegramErrors.push("Telegram: "+e.message);}
          }
          continue;
        }
        await env.SIGNAL_DEDUPE.put(key,"sent",{expirationTtl:1209600});
        if(opened?.opened){
          openedCount++;
          if(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID){
            const fmt=n=>Number(n).toLocaleString("en-US",{maximumFractionDigits:8});
            const icon=signal.direction==="LONG"?"🟢":"🔴";
            const message=icon+" "+signal.symbol+" · TEYİTLİ "+signal.direction+
              "\\n📍 Sanal giriş: "+fmt(signal.entry)+
              "\\n🛑 Stop: "+fmt(signal.stop)+
              "\\n🎯 TP1: "+fmt(signal.tp1)+" · TP2: "+fmt(signal.tp2)+" · TP3: "+fmt(signal.tp3)+
              "\\n📊 Kaynak: Web sitesi ŞİMDİ TARA"+
              "\\n🤖 15M UT Bot — sanal işlem açıldı.";
            try{await sendTelegram(env,message);telegramSent++;}
            catch(error){telegramErrors.push(signal.symbol+": "+error.message);console.error("Scanner Telegram failed:",signal.symbol,error);}
          } else {
            telegramErrors.push("Telegram Secret eksik.");
          }
        }
      }catch(error){
        const reason=signal.symbol+": Preflight/işlem bağlantı hatası: "+error.message+". Sanal işlem açılmadı.";
        telegramErrors.push(reason);
        console.error("Scanner preflight failed:",signal.symbol,error);
        if(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID){
          try{await sendTelegram(env,"⚠️ "+reason);}catch(e){telegramErrors.push("Telegram: "+e.message);}
        }
      }
    }
    try{await markPaperTrades(env,Object.fromEntries(top.map(t=>[t.symbol,Number(t.lastPrice||0)])));}catch(error){console.error("Paper mark failed:",error);}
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
    ctx.waitUntil((async () => {
      try {
        await runVercelPositionManager(env);
      } catch (error) {
        console.error("Position manager failed:", error);
        if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
          try { await sendTelegram(env, "🚨 Pozisyon yöneticisi çalıştırılamadı: " + error.message); }
          catch (telegramError) { console.error("Position manager Telegram failed:", telegramError); }
        }
      }
      const scheduledAt = new Date(controller.scheduledTime);
      if (scheduledAt.getUTCMinutes() % 15 === 0) {
        try { await scheduledScan(env); }
        catch (error) { console.error("Scheduled scan failed:", error); }
      }
    })());
  },
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/trading-lock" && request.method === "POST") {
        if (!env.TRADING_LOCK) return json({ ok:false, error:"TRADING_LOCK binding bulunamadı." },503);
        const id = env.TRADING_LOCK.idFromName("global-account-lock");
        const stub = env.TRADING_LOCK.get(id);
        return await stub.fetch("https://trading-lock.internal/", request);
      }
      if (url.pathname === "/demo-test/execute" && request.method === "POST") {
        if (env.BINANCE_FUTURES_ENV !== "demo") {
          return json({ ok:false, error:"DEMO_MODE_REQUIRED" }, 423);
        }
        const supplied = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
        if (!env.REAL_TRADING_API_SECRET || supplied !== env.REAL_TRADING_API_SECRET) {
          return json({ ok:false, error:"UNAUTHORIZED" }, 401);
        }
        if (!env.SIGNAL_DEDUPE) return json({ ok:false, error:"SIGNAL_DEDUPE_KV_MISSING" }, 503);
        const active = await env.SIGNAL_DEDUPE.get("live:trade:active");
        if (active) return json({ ok:false, error:"ACTIVE_TRADE_ALREADY_EXISTS" }, 409);
        const body = await request.json();
        const signal = {
          source:"Binance",
          symbol:String(body.symbol || "").toUpperCase(),
          direction:body.direction,
          entry:Number(body.entry),
          candleTime:Number(body.candleTime),
          timeframe:"15m",
          confirmed:true
        };
        if (!/^[A-Z0-9]{2,30}USDT$/.test(signal.symbol) ||
            !["LONG","SHORT"].includes(signal.direction) ||
            !Number.isFinite(signal.entry) || signal.entry <= 0 ||
            !Number.isFinite(signal.candleTime) || signal.candleTime <= 0) {
          return json({ ok:false, error:"INVALID_DEMO_TEST_SIGNAL" }, 400);
        }
        const preflight = await runVercelPreflight(env, signal);
        if (!preflight.ok) return json({ ok:false, error:"PREFLIGHT_REJECTED", details:preflight }, 409);
        const executed = await runVercelExecution(env, signal, true);
        if (!executed?.ok || executed.protectionVerified !== true ||
            !Array.isArray(executed.protectiveOrderIds) || executed.protectiveOrderIds.length !== 4) {
          return json({ ok:false, error:executed?.error || "PROTECTIVE_ORDERS_NOT_CONFIRMED" }, 409);
        }
        const liveTrade = {
          tradeId: signal.symbol + ":" + String(signal.candleTime),
          symbol: executed.symbol,
          direction: executed.direction,
          candleTime: signal.candleTime,
          averagePrice: Number(executed.averagePrice),
          executedQty: Number(executed.executedQty),
          levels: executed.levels,
          tpQuantities: executed.tpQuantities,
          protectiveOrderIds: executed.protectiveOrderIds.map(Number),
          stopAlgoId: Number(executed.protectiveOrderIds[0]),
          tpAlgoIds: executed.protectiveOrderIds.slice(1).map(Number),
          stopStage:0,
          pendingStopCancelIds:[],
          createdAt:new Date().toISOString(),
          testMode:"DEMO_MANUAL"
        };
        await env.SIGNAL_DEDUPE.put("live:trade:active", JSON.stringify(liveTrade));
        return json({ ok:true, mode:"demo", scannerExecutionEnabled:env.REAL_TRADING_DEMO_EXECUTION_ENABLED === "true", trade:liveTrade, protectionVerified:true });
      }
      if (url.pathname === "/" || url.pathname === "/health") {
        return json({ ok: true, service: "chart-pattern-ai-api", status: "healthy", market: "Binance → OKX → Bybit → Gate.io otomatik yedekli USDT perpetual piyasa verisi", chartOverlay: true, telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), scheduledScanner: Boolean(env.SIGNAL_DEDUPE), strategy: "15M UT Bot Alert (ATR 10, Key 3) — kapanmış mum" , model: "gemini-3.5-flash-lite" });
      }
      if (url.pathname === "/binance/signed-diagnostic" && request.method === "GET") {
        if (!env.BINANCE_STATUS_TOKEN) return json({ok:false,error:"BINANCE_STATUS_TOKEN Secret tanımlanmamış."},503);
        const supplied = request.headers.get("Authorization") || "";
        if (supplied !== "Bearer " + env.BINANCE_STATUS_TOKEN) return json({ok:false,error:"Yetkisiz istek."},401);
        return json(await binanceSignedDiagnostic(env));
      }
      if (url.pathname === "/binance/account-status" && request.method === "GET") {
        if (!env.BINANCE_STATUS_TOKEN) return json({ ok:false, error:"BINANCE_STATUS_TOKEN Secret tanımlanmamış." }, 503);
        const supplied = request.headers.get("Authorization") || "";
        if (supplied !== "Bearer " + env.BINANCE_STATUS_TOKEN) return json({ ok:false, error:"Yetkisiz istek." }, 401);
        return json(await getBinanceAccountStatus(env));
      }
      if (url.pathname === "/telegram-test" && request.method === "POST") {
        if (!env.TELEGRAM_TEST_TOKEN) return json({ ok:false, error:"TELEGRAM_TEST_TOKEN Secret tanımlanmamış." }, 503);
        const supplied = request.headers.get("Authorization") || "";
        if (supplied !== "Bearer " + env.TELEGRAM_TEST_TOKEN) return json({ ok:false, error:"Yetkisiz istek." }, 401);
        await sendTelegram(env, "✅ Telegram bağlantı testi başarılı.\\nWorker: chart-pattern-ai-api\\nZaman: " + new Date().toISOString());
        return json({ ok:true, message:"Test bildirimi Telegram'a gönderildi." });
      }
      if (url.pathname === "/paper/status" && request.method === "GET") {
        return json(await paperSnapshot(env));
      }
      if (url.pathname === "/paper/trades" && request.method === "GET") {
        const snapshot=await paperSnapshot(env); return json({ok:true,trades:snapshot.trades});
      }
      if (url.pathname === "/scanner" && request.method === "GET") {
        const requested = Number(url.searchParams.get("limit") || 100);
        const offset = Number(url.searchParams.get("offset") || 0);
        const limit = Math.min(100, Math.max(1, Number.isFinite(requested) ? requested : 100));
        const safeOffset = Math.min(99, Math.max(0, Number.isFinite(offset) ? offset : 0));
        const results = await runScanner(limit,env,safeOffset);
        return json({ ok: true, planMode:"FREE_SAFE_TOP100_IN_5_SYMBOL_CHUNKS", scannerSource: results.find(x => x.scannerSource)?.scannerSource || null, offset:safeOffset, count: results.filter(x => !x.error).length, scanned: results.length, failed: results.filter(x => x.error).length, results, updatedAt: new Date().toISOString() });
      }
      if (url.pathname === "/binance-test") {
        const candles = await getKlines("BTCUSDT", "15m", 3);
        return json({ ok: true, message: "Piyasa verisi bağlantısı başarılı (Binance → OKX → Bybit → Gate.io yedekli). Gate.io kullanımı ayrıca doğrulanmalıdır.", candles });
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
