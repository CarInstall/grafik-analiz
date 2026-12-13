// Binance USDT-M Tepe-Dip Radar — mirrors tradingview/tepe-dip-radar.pine
const BASE = "https://fapi.binance.com";
const json = (res, body) => res.status(res.statusCode || 200).json(body);
async function get(path) {
  const r = await fetch(BASE + path, { headers: { "Accept": "application/json" } });
  if (!r.ok) throw new Error("Binance API " + r.status + ": " + path);
  return r.json();
}
function ema(values, length) {
  if (values.length < length) return null;
  const k = 2 / (length + 1);
  let v = values.slice(0, length).reduce((a,b)=>a+b,0)/length;
  for (let i=length;i<values.length;i++) v = values[i]*k + v*(1-k);
  return v;
}
function rsi(values, length=14) {
  if (values.length <= length) return null;
  let gain=0, loss=0;
  for(let i=1;i<=length;i++){const d=values[i]-values[i-1];if(d>0)gain+=d;else loss-=d;}
  let ag=gain/length, al=loss/length;
  for(let i=length+1;i<values.length;i++){const d=values[i]-values[i-1];ag=(ag*(length-1)+Math.max(d,0))/length;al=(al*(length-1)+Math.max(-d,0))/length;}
  return al===0?100:100-100/(1+ag/al);
}
function atr(rows, length=14) {
  if(rows.length<length+1)return null;
  const tr=[];
  for(let i=1;i<rows.length;i++)tr.push(Math.max(rows[i].h-rows[i].l,Math.abs(rows[i].h-rows[i-1].c),Math.abs(rows[i].l-rows[i-1].c)));
  return tr.slice(-length).reduce((a,b)=>a+b,0)/length;
}
async function candles(symbol, interval, limit) {
  const a=await get("/fapi/v1/klines?symbol="+symbol+"&interval="+interval+"&limit="+limit);
  // Discard the still-forming candle: only completed bars can trigger a signal.
  return a.slice(0,-1).map(x=>({t:+x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[5]}));
}
async function analyze(symbol) {
  const [r4,r1,r15]=await Promise.all([
    candles(symbol,"4h",210),candles(symbol,"1h",220),candles(symbol,"15m",40)
  ]);
  if(r4.length<200||r1.length<50||r15.length<21) throw new Error("Yetersiz mum verisi");
  const c4=r4.map(x=>x.c), c1=r1.map(x=>x.c), c15=r15.map(x=>x.c);
  const e4=ema(c4,200), e1=ema(c1,50), e1_200=ema(c1,200), rv=rsi(c15,14), av=atr(r15,14);
  const last=r15.at(-1), prior=r15.slice(-21,-1);
  const priorLow=Math.min(...prior.map(x=>x.l)), priorHigh=Math.max(...prior.map(x=>x.h));
  const sweepDown=last.l<priorLow&&last.c>priorLow;
  const sweepUp=last.h>priorHigh&&last.c<priorHigh;
  const bull=last.c>last.o, bear=last.c<last.o;
  const trendLong=c4.at(-1)>e4, trendShort=c4.at(-1)<e4;
  const structureLong=c1.at(-1)>e1, structureShort=c1.at(-1)<e1;
  const longScore=(trendLong?30:0)+(structureLong?25:0)+(sweepDown?25:0)+(bull?10:0)+(rv<=48?10:0);

  // 1H direnç + EMA200 reddi ve ayı yutan mum mevcut SHORT puanlamasına eklenir.
  // Ayrı sinyal kategorisi oluşturulmaz; sonuç yine mevcut SHORT sinyalidir.
  const last1=r1.at(-1), prev1=r1.at(-2);
  const ema200Reject=!!(e1_200 && last1.h>=e1_200*0.997 && last1.c<e1_200 && last1.c<last1.o);
  const bearishEngulf=!!(prev1 && prev1.c>prev1.o && last1.c<last1.o &&
    last1.o>=prev1.c && last1.c<=prev1.o);
  const priorResistance=Math.max(...r1.slice(-25,-1).map(x=>x.h));
  const resistanceReject=last1.h>=priorResistance*0.997 && last1.c<priorResistance;
  const rejection15m=last.c<last.o && last.c<r15.at(-2).l;
  const rejectionScore=(bearishEngulf?25:0)+(ema200Reject?25:0)+
    (resistanceReject?20:0)+(rejection15m?15:0)+(trendShort?10:0)+
    (structureShort?5:0);
  const shortScore=Math.max(
    (trendShort?30:0)+(structureShort?25:0)+(sweepUp?25:0)+(bear?10:0)+(rv>=52?10:0),
    rejectionScore
  );
  let side=null,score=0;
  if(trendLong&&structureLong&&sweepDown&&bull&&rv<=48&&longScore>=70){side="LONG";score=longScore;}
  if((trendShort&&structureShort&&sweepUp&&bear&&rv>=52&&shortScore>=70) ||
     (bearishEngulf&&ema200Reject&&resistanceReject&&rejectionScore>=70)){
    side="SHORT";score=shortScore;
  }
  const entry=last.c;
  let stop=null,tp1=null,tp2=null,tp3=null;
  if(side==="LONG"){
    const swing=Math.min(...r15.slice(-21,-1).map(x=>x.l))-Math.max((av||entry*.01)*.1,entry*.000001);
    stop=Math.min(swing,entry*.98);
    const risk=entry-stop;tp1=entry+risk;tp2=entry+risk*2;tp3=entry+risk*3;
  } else if(side==="SHORT"){
    const swing=Math.max(...r15.slice(-21,-1).map(x=>x.h))+Math.max((av||entry*.01)*.1,entry*.000001);
    stop=Math.max(swing,entry*1.02);
    const risk=stop-entry;tp1=entry-risk;tp2=entry-risk*2;tp3=entry-risk*3;
  }
  const round=x=>x==null?null:Number(x.toPrecision(8));
  return {symbol,side:side||"BEKLE",score:side?score:Math.max(longScore,shortScore),price:round(entry),entry:side?round(entry):null,stop:round(stop),tp1:round(tp1),tp2:round(tp2),tp3:round(tp3),rsi:round(rv),trend4h:trendLong?"YUKARI":trendShort?"AŞAĞI":"NÖTR",structure1h:structureLong?"YUKARI":structureShort?"AŞAĞI":"NÖTR",sweep15m:side==="LONG"?"AŞAĞI SÜPÜRME":side==="SHORT"?"YUKARI SÜPÜRME":sweepDown?"AŞAĞI ADAY":sweepUp?"YUKARI ADAY":"YOK",bearishEngulf,ema200Reject,resistanceReject,rejection15m,rejectionScore,ema200_1h:round(e1_200),candleTime:last.t,updatedAt:new Date().toISOString()};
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
    return res.status(200).json({ok:true,exchange:"Binance USDT-M Futures",strategy:"Tepe-Dip Radar MTF",universeTotal:universe.length,scanned:selected.length,analyzed:results.length,offset,nextOffset:offset+selected.length,done:offset+selected.length>=universe.length,batchSize,results,signals:results.filter(x=>x.side!=="BEKLE"),errors:errors.slice(0,10),rules:{ema4h:200,ema1h:50,ema200_1h_rejection:true,bearishEngulfing:true,resistanceRejection:true,sweepLookback15m:20,rsi:14,longRsiMax:48,shortRsiMin:52,minScore:70,stopMinPct:2,targetR:[1,2,3],closedCandlesOnly:true},updatedAt:new Date().toISOString()});
  }catch(e){return res.status(502).json({ok:false,error:e.message||"Binance bağlantı hatası"});}
}