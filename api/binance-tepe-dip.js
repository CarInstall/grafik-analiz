// Binance USDT-M Tepe-Dip Radar — mirrors tradingview/tepe-dip-radar.pine
const BASE = "https://fapi.binance.com";
const json = (res, body) => res.status(res.statusCode || 200).json(body);
async function get(path) {
  const r = await fetch(BASE + path, { headers: { "Accept": "application/json" } });
  if (!r.ok) throw new Error("Binance API " + r.status + ": " + path);
  return r.json();
}
function atrSeries(rows, length) {
  const out = Array(rows.length).fill(null);
  if (rows.length <= length) return out;
  const tr = [];
  for (let i = 0; i < rows.length; i++) {
    if (i === 0) tr.push(rows[i].h - rows[i].l);
    else tr.push(Math.max(rows[i].h - rows[i].l, Math.abs(rows[i].h - rows[i-1].c), Math.abs(rows[i].l - rows[i-1].c)));
  }
  let value = tr.slice(0, length).reduce((a,b)=>a+b,0) / length;
  out[length-1] = value;
  for (let i = length; i < rows.length; i++) {
    value = (value * (length - 1) + tr[i]) / length;
    out[i] = value;
  }
  return out;
}
async function candles(symbol, interval, limit) {
  const a=await get("/fapi/v1/klines?symbol="+symbol+"&interval="+interval+"&limit="+limit);
  // UT Bot signals are evaluated only on completed candles.
  return a.slice(0,-1).map(x=>({t:+x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[5]}));
}
function utBot(rows, keyvalue=3, atrperiod=10) {
  if (rows.length < atrperiod + 2) throw new Error("UT Bot için yetersiz mum verisi");
  const atrs=atrSeries(rows,atrperiod);
  const stops=Array(rows.length).fill(0);
  const positions=Array(rows.length).fill(0);
  for(let i=0;i<rows.length;i++){
    const src=rows[i].c, prevSrc=i>0?rows[i-1].c:0;
    const prevStop=i>0?(stops[i-1]||0):0;
    const loss=keyvalue*(atrs[i]||0);
    if(src>prevStop && prevSrc>prevStop) stops[i]=Math.max(prevStop,src-loss);
    else if(src<prevStop && prevSrc<prevStop) stops[i]=Math.min(prevStop,src+loss);
    else if(src>prevStop) stops[i]=src-loss;
    else stops[i]=src+loss;
    positions[i]=(i>0 && prevSrc<prevStop && src>prevStop)?1:
      (i>0 && prevSrc>prevStop && src<prevStop)?-1:
      (i>0?(positions[i-1]||0):0);
  }
  const i=rows.length-1, prev=i-1;
  const buy=rows[i].c>stops[i] && rows[prev].c<=stops[prev];
  const sell=rows[i].c<stops[i] && rows[prev].c>=stops[prev];
  return {side:buy?"LONG":sell?"SHORT":"BEKLE",buy,sell,price:rows[i].c,trailingStop:stops[i],position:positions[i],atr:atrs[i],candleTime:rows[i].t};
}
async function analyze(symbol) {
  const rows=await candles(symbol,"15m",300);
  if(rows.length<20) throw new Error("Yetersiz mum verisi");
  const signal=utBot(rows,3,10);
  const round=x=>x==null?null:Number(x.toPrecision(8));
  let stop=null,tp1=null,tp2=null,tp3=null,entry=null,risk=null;
  if(signal.side==="LONG" || signal.side==="SHORT"){
    entry=signal.price;
    // Stop, UT Bot'un sinyal mumundaki ATR takip çizgisinin hemen dışına konur.
    // Küçük tampon, çizgiye temas/yuvarlama kaynaklı erken stop riskini azaltır.
    const buffer=Math.max(signal.atr*0.10,entry*0.0001);
    stop=signal.side==="LONG"?signal.trailingStop-buffer:signal.trailingStop+buffer;
    risk=signal.side==="LONG"?entry-stop:stop-entry;
    if(risk>0){
      tp1=signal.side==="LONG"?entry+risk*1.5:entry-risk*1.5;
      tp2=signal.side==="LONG"?entry+risk*2:entry-risk*2;
    } else { stop=null; tp1=null; tp2=null; entry=null; }
  }
  return {
    symbol,side:signal.side,score:signal.side==="BEKLE"?0:100,
    price:round(signal.price),entry:round(entry),
    stop:round(stop),tp1:round(tp1),tp2:round(tp2),tp3:null,
    risk:round(risk),riskRewardTargets:[1.5,2],
    stopBasis:"UT Bot ATR trailing stop + 0.10 ATR buffer",
    utBotBuy:signal.buy,utBotSell:signal.sell,
    trailingStop:round(signal.trailingStop),atr:round(signal.atr),
    position:signal.position,keyvalue:3,atrPeriod:10,timeframe:"15m",
    candleTime:signal.candleTime,updatedAt:new Date().toISOString()
  };
}
export default async function handler(req,res){
  res.setHeader("Access-Control-Allow-Origin","*");
  res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers","Content-Type");
  res.setHeader("Cache-Control","no-store");
  if(req.method==="OPTIONS")return res.status(204).end();
  if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
  try{
    const [info,tickers]=await Promise.all([get("/fapi/v1/exchangeInfo"),get("/fapi/v1/ticker/24hr")]);
    const quoteVol=new Map(tickers.map(t=>[t.symbol,+t.quoteVolume||0]));
    const universe=info.symbols.filter(s=>s.status==="TRADING"&&s.contractType==="PERPETUAL"&&s.quoteAsset==="USDT"&&s.marginAsset==="USDT"&&!s.symbol.includes("_")).map(s=>({symbol:s.symbol,quoteVolume:quoteVol.get(s.symbol)||0})).filter(x=>x.quoteVolume>0).sort((a,b)=>b.quoteVolume-a.quoteVolume);
    const offset=Math.max(0,Math.min(universe.length,Number(req.query?.offset)||0));
    const batchSize=Math.max(1,Math.min(10,Number(req.query?.batchSize)||8));
    const selected=universe.slice(offset,offset+batchSize);
    const results=[],errors=[];
    for(let i=0;i<selected.length;i+=4){
      const batch=await Promise.all(selected.slice(i,i+4).map(async x=>{try{return await analyze(x.symbol)}catch(e){errors.push({symbol:x.symbol,error:e.message});return null}}));
      results.push(...batch.filter(Boolean));
    }
    results.sort((a,b)=>b.score-a.score);
    return res.status(200).json({ok:true,exchange:"Binance USDT-M Futures",strategy:"UT Bot",universeTotal:universe.length,scanned:selected.length,analyzed:results.length,offset,nextOffset:offset+selected.length,done:offset+selected.length>=universe.length,batchSize,results,signals:results.filter(x=>x.side!=="BEKLE"),errors:errors.slice(0,10),rules:{indicator:"UT Bot",keyvalue:3,atrPeriod:10,timeframe:"15m",signal:"close crossover ATR trailing stop",closedCandlesOnly:true},updatedAt:new Date().toISOString()});
  }catch(e){return res.status(502).json({ok:false,error:e.message||"Binance bağlantı hatası"});}
}