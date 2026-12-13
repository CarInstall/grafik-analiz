// Binance USDT-M Futures — UT Bot + Godmode 4.0.2 Supply/Demand
// Godmode benchmark: BTCUSDT proxy for TradingView CRYPTOCAP:BTC (not identical feed).
const BASE = "https://fapi.binance.com";
async function get(path) {
  const r = await fetch(BASE + path, { headers: { "Accept": "application/json" } });
  if (!r.ok) throw new Error("Binance API " + r.status + ": " + path);
  return r.json();
}
function emaSeries(values, length) {
  const out=Array(values.length).fill(null), alpha=2/(length+1);
  let prev=null;
  for(let i=0;i<values.length;i++){
    const v=values[i];
    if(v==null || !Number.isFinite(v)) continue;
    prev=prev==null?v:alpha*v+(1-alpha)*prev;
    out[i]=prev;
  }
  return out;
}
function smaSeries(values,length){
  const out=Array(values.length).fill(null);
  for(let i=length-1;i<values.length;i++){
    const a=values.slice(i-length+1,i+1);
    if(a.every(Number.isFinite))out[i]=a.reduce((x,y)=>x+y,0)/length;
  }
  return out;
}
function sumSeries(values,length){
  const out=Array(values.length).fill(null);
  for(let i=length-1;i<values.length;i++){
    const a=values.slice(i-length+1,i+1);
    if(a.every(Number.isFinite))out[i]=a.reduce((x,y)=>x+y,0);
  }
  return out;
}
function rsiSeries(values,length){
  const out=Array(values.length).fill(null);
  let ag=null,al=null;
  for(let i=1;i<values.length;i++){
    const d=values[i]-values[i-1],g=Math.max(d,0),l=Math.max(-d,0);
    if(i===length){ag=values.slice(1,length+1).reduce((s,_,j)=>s+Math.max(values[j+1]-values[j],0),0)/length;al=values.slice(1,length+1).reduce((s,_,j)=>s+Math.max(values[j]-values[j+1],0),0)/length;}
    else if(i>length){ag=(ag*(length-1)+g)/length;al=(al*(length-1)+l)/length;}
    if(i>=length)out[i]=al===0?100:ag===0?0:100-100/(1+ag/al);
  }
  return out;
}
function highest(values,length){
  const out=Array(values.length).fill(null);
  for(let i=length-1;i<values.length;i++){const a=values.slice(i-length+1,i+1);if(a.every(Number.isFinite))out[i]=Math.max(...a);}
  return out;
}
function lowest(values,length){
  const out=Array(values.length).fill(null);
  for(let i=length-1;i<values.length;i++){const a=values.slice(i-length+1,i+1);if(a.every(Number.isFinite))out[i]=Math.min(...a);}
  return out;
}
function atrSeries(rows,length){
  const out=Array(rows.length).fill(null),tr=[];
  for(let i=0;i<rows.length;i++)tr.push(i===0?rows[i].h-rows[i].l:Math.max(rows[i].h-rows[i].l,Math.abs(rows[i].h-rows[i-1].c),Math.abs(rows[i].l-rows[i-1].c)));
  if(rows.length<length)return out;
  let v=tr.slice(0,length).reduce((a,b)=>a+b,0)/length;out[length-1]=v;
  for(let i=length;i<rows.length;i++){v=(v*(length-1)+tr[i])/length;out[i]=v;}
  return out;
}
async function candles(symbol,interval="15m",limit=1000){
  const a=await get("/fapi/v1/klines?symbol="+symbol+"&interval="+interval+"&limit="+limit);
  return a.slice(0,-1).map(x=>({t:+x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[5]}));
}
function utBot(rows,keyvalue=3,atrperiod=10){
  const atrs=atrSeries(rows,atrperiod),stops=Array(rows.length).fill(0),positions=Array(rows.length).fill(0);
  for(let i=0;i<rows.length;i++){
    const src=rows[i].c,prevSrc=i?rows[i-1].c:0,prevStop=i?(stops[i-1]||0):0,loss=keyvalue*(atrs[i]||0);
    if(src>prevStop&&prevSrc>prevStop)stops[i]=Math.max(prevStop,src-loss);
    else if(src<prevStop&&prevSrc<prevStop)stops[i]=Math.min(prevStop,src+loss);
    else if(src>prevStop)stops[i]=src-loss;else stops[i]=src+loss;
    positions[i]=i&&prevSrc<prevStop&&src>prevStop?1:i&&prevSrc>prevStop&&src<prevStop?-1:i?(positions[i-1]||0):0;
  }
  const i=rows.length-1,p=i-1,buy=rows[i].c>stops[i]&&rows[p].c<=stops[p],sell=rows[i].c<stops[i]&&rows[p].c>=stops[p];
  return{side:buy?"LONG":sell?"SHORT":"BEKLE",buy,sell,price:rows[i].c,trailingStop:stops[i],position:positions[i],atr:atrs[i],candleTime:rows[i].t};
}
// Port of Godmode 4.0.2 default settings: len0=9,len1=26,len2=13,cou0=5,smo0=false.
// Its default CRYPTOCAP:BTC benchmark is approximated with Binance BTCUSDT candles.
function godmode(rows,benchmark){
  const n=rows.length,L0=9,L1=26,L2=13,COU=5;
  const src=benchmark.map(r=>(r.h+r.l+r.c)/3),change=src.map((v,i)=>i?v-src[i-1]:null);
  const pc=src.map((v,i)=>i?(v-(src[i-1]))/((v+src[i-1])/2):null);
  const ma0=emaSeries(pc,L0),ma1=emaSeries(ma0,L1),apc=src.map((v,i)=>i?Math.abs(v-src[i-1]):null);
  const ma2=emaSeries(apc,L0),ma3=emaSeries(ma2,L1);
  const ttsi=src.map((_,i)=>ma3[i]&&ma3[i]!==0?100*ma1[i]/ma3[i]:null);
  const eSrc=emaSeries(src,L0),dev=src.map((v,i)=>Math.abs(v-(eSrc[i]??v))),eDev=emaSeries(dev,L0);
  const tciRaw=src.map((v,i)=>eDev[i]&&eDev[i]!==0?(v-eSrc[i])/(0.025*eDev[i]):null),tciE=emaSeries(tciRaw,L1),tci=tciE.map(v=>v==null?null:v+50);
  const gain=change.map(v=>v==null?0:Math.max(v,0)),loss=change.map(v=>v==null?0:Math.max(-v,0));
  const upFlow=src.map((v,i)=>benchmark[i].v*(change[i]!=null&&change[i]>0?v:0)),downFlow=src.map((v,i)=>benchmark[i].v*(change[i]!=null&&change[i]<0?v:0));
  const mfUp=sumSeries(upFlow,L2),mfDown=sumSeries(downFlow,L2);
  const mf=mfUp.map((v,i)=>v==null||mfDown[i]==null?null:mfDown[i]===0?100:100-100/(1+v/mfDown[i]));
  const hh=highest(src,L1),ll=lowest(src,L1),willy=src.map((v,i)=>hh[i]==null||hh[i]===ll[i]?null:60*(v-hh[i])/(hh[i]-ll[i])+80);
  const rsi=rsiSeries(src,L2),csi=rsi.map((v,i)=>v==null||ttsi[i]==null?null:(v+(ttsi[i]*50+50))/2);
  const gm=src.map((_,i)=>[tci[i],csi[i],mf[i],willy[i]].every(Number.isFinite)?(tci[i]+csi[i]+mf[i]+willy[i])/4:null);
  let up=0,down=0,both=0,last={supportHigh:null,supportLow:null,resistanceHigh:null,resistanceLow:null,bothHigh:null,bothLow:null};
  const history=[];
  for(let i=0;i<n;i++){
    const g=gm[i];
    up=g!=null&&g>70?up+1:0;down=g!=null&&g<30?down+1:0;both=g!=null&&(g>70||g<30)?both+1:0;
    if(down>=COU){last.supportHigh=rows[i].h;last.supportLow=rows[i].l;history.push({kind:"support",high:rows[i].h,low:rows[i].l,index:i});}
    if(up>=COU){last.resistanceHigh=rows[i].h;last.resistanceLow=rows[i].l;history.push({kind:"resistance",high:rows[i].h,low:rows[i].l,index:i});}
    if(both>=COU){last.bothHigh=rows[i].h;last.bothLow=rows[i].l;}
  }
  return{gm:gm[n-1],...last,history};
}
async function baseCandidate(symbol){
 const [r4,r1,r15]=await Promise.all([candles(symbol,"4h",210),candles(symbol,"1h",220),candles(symbol,"15m",1000)]);
 if(r4.length<200||r1.length<50||r15.length<21)throw new Error("MTF aday taraması için yetersiz mum");
 const c4=r4.map(x=>x.c),c1=r1.map(x=>x.c),c15=r15.map(x=>x.c);
 const e4=emaSeries(c4,200).at(-1),e1=emaSeries(c1,50).at(-1),e1_200=emaSeries(c1,200).at(-1),rv=rsiSeries(c15,14).at(-1);
 const last=r15.at(-1),prior=r15.slice(-21,-1),priorLow=Math.min(...prior.map(x=>x.l)),priorHigh=Math.max(...prior.map(x=>x.h));
 const sweepDown=last.l<priorLow&&last.c>priorLow,sweepUp=last.h>priorHigh&&last.c<priorHigh;
 const bull=last.c>last.o,bear=last.c<last.o,trendLong=c4.at(-1)>e4,trendShort=c4.at(-1)<e4,structureLong=c1.at(-1)>e1,structureShort=c1.at(-1)<e1;
 const longScore=(trendLong?30:0)+(structureLong?25:0)+(sweepDown?25:0)+(bull?10:0)+(rv<=48?10:0);
 const last1=r1.at(-1),prev1=r1.at(-2),ema200Reject=!!(e1_200&&last1.h>=e1_200*.997&&last1.c<e1_200&&last1.c<last1.o);
 const bearishEngulf=!!(prev1&&prev1.c>prev1.o&&last1.c<last1.o&&last1.o>=prev1.c&&last1.c<=prev1.o);
 const priorResistance=Math.max(...r1.slice(-25,-1).map(x=>x.h)),resistanceReject=last1.h>=priorResistance*.997&&last1.c<priorResistance,rejection15m=last.c<last.o&&last.c<r15.at(-2).l;
 const rejectionScore=(bearishEngulf?25:0)+(ema200Reject?25:0)+(resistanceReject?20:0)+(rejection15m?15:0)+(trendShort?10:0)+(structureShort?5:0);
 const shortScore=Math.max((trendShort?30:0)+(structureShort?25:0)+(sweepUp?25:0)+(bear?10:0)+(rv>=52?10:0),rejectionScore);
 let side="BEKLE",score=Math.max(longScore,shortScore);
 if(trendLong&&structureLong&&sweepDown&&bull&&rv<=48&&longScore>=70)side="LONG";
 if((trendShort&&structureShort&&sweepUp&&bear&&rv>=52&&shortScore>=70)||(bearishEngulf&&ema200Reject&&resistanceReject&&rejectionScore>=70))side="SHORT";
 return{side,score,r15,last};
}
function analyzeSetup(symbol,rows,benchmark){
  const u=utBot(rows),g=godmode(rows,benchmark),i=rows.length-1,prev=rows[i-1],bar=rows[i],round=x=>x==null||!Number.isFinite(x)?null:Number(x.toPrecision(8));
  const buffer=Math.max((u.atr||0)*0.1,bar.c*0.0001);
  const brokeResistance=g.resistanceHigh!=null&&prev.c<=g.resistanceHigh&&bar.c>g.resistanceHigh;
  const brokeSupport=g.supportLow!=null&&prev.c>=g.supportLow&&bar.c<g.supportLow;
  const side=u.side==="LONG"&&brokeResistance?"LONG":u.side==="SHORT"&&brokeSupport?"SHORT":"BEKLE";
  let entry=null,stop=null,tp1=null,tp2=null,risk=null,targets=[];
  if(side==="LONG"){
    entry=bar.c;
    const supportFloor=[g.supportLow,g.bothLow].filter(x=>x!=null&&x<entry);
    stop=(supportFloor.length?Math.min(...supportFloor):u.trailingStop)-buffer;
    risk=entry-stop;
    const resistanceTargets=g.history.filter(z=>z.kind==="resistance"&&z.high>entry).map(z=>z.high).sort((a,b)=>a-b);
    targets=[...new Set(resistanceTargets)];
  }else if(side==="SHORT"){
    entry=bar.c;
    const resistanceCeiling=[g.resistanceHigh,g.bothHigh].filter(x=>x!=null&&x>entry);
    stop=(resistanceCeiling.length?Math.max(...resistanceCeiling):u.trailingStop)+buffer;
    risk=stop-entry;
    const supportTargets=g.history.filter(z=>z.kind==="support"&&z.low<entry).map(z=>z.low).sort((a,b)=>b-a);
    targets=[...new Set(supportTargets)];
  }
  if(side!=="BEKLE"){
    if(!(risk>0)){return{symbol,side:"BEKLE",reason:"Geçerli Godmode stop mesafesi yok",utBotSide:u.side};}
    const eligible=targets.filter(t=>side==="LONG"?(t-entry)>=risk*1.5:(entry-t)>=risk*1.5);
    tp1=eligible[0]??null;tp2=eligible.find(t=>t!==tp1&&(side==="LONG"?(t-entry)>=risk*2:(entry-t)>=risk*2))??null;
    if(tp1==null||tp2==null){return{symbol,side:"BEKLE",reason:"Godmode bölgelerinde hem 1.5R hem 2R hedef bulunamadı",utBotSide:u.side,entry:round(entry),stop:round(stop),godmode:g};}
  }
  return{symbol,side,reason:side==="BEKLE"?"UT Bot sinyali ve Godmode bölge kırılımı aynı mumda doğrulanmadı":null,score:side==="BEKLE"?0:100,price:round(bar.c),entry:round(entry),stop:round(stop),tp1:round(tp1),tp2:round(tp2),risk:round(risk),riskRewardTargets:[1.5,2],utBotSide:u.side,utBotBuy:u.buy,utBotSell:u.sell,utBotTrailingStop:round(u.trailingStop),atr:round(u.atr),godmode:{benchmark:"BTCUSDT proxy (TradingView CRYPTOCAP:BTC yerine)",value:round(g.gm),supportHigh:round(g.supportHigh),supportLow:round(g.supportLow),resistanceHigh:round(g.resistanceHigh),resistanceLow:round(g.resistanceLow),bothHigh:round(g.bothHigh),bothLow:round(g.bothLow),breakoutConfirmed:side!=="BEKLE"},keyvalue:3,atrPeriod:10,timeframe:"15m",candleTime:bar.t,updatedAt:new Date().toISOString()};
}
async function analyze(symbol,benchmark){
 const candidate=await baseCandidate(symbol);
 if(candidate.side==="BEKLE")return{symbol,side:"BEKLE",score:candidate.score,price:candidate.last.c,reason:"Ön taramada LONG/SHORT adayı yok"};
 const rows=candidate.r15;
 if(rows.length<100||benchmark.length<100)throw new Error("Godmode/UT Bot için yetersiz mum verisi");
 const alignedBenchmark=benchmark.slice(-rows.length);\n const u=utBot(rows),g=godmode(rows,alignedBenchmark),i=rows.length-1,bar=rows[i],round=x=>x==null||!Number.isFinite(x)?null:Number(x.toPrecision(8));
 // UT Bot confirmation is directional state, not a requirement for a fresh crossover on this exact candle.
 const utConfirmed=candidate.side==="LONG"?(u.position===1&&bar.c>u.trailingStop):(u.position===-1&&bar.c<u.trailingStop);
 // Godmode confirmation: LONG from its oversold/support regime; SHORT from its overbought/resistance regime.
 const godmodeConfirmed=candidate.side==="LONG"?(g.gm!=null&&g.gm<30&&g.supportLow!=null):(g.gm!=null&&g.gm>70&&g.resistanceHigh!=null);
 const side=utConfirmed&&godmodeConfirmed?candidate.side:"BEKLE";
 let entry=null,stop=null,tp1=null,tp2=null,tp3=null,risk=null;
 if(side==="LONG"){
  entry=bar.c;const floors=[g.supportLow,g.bothLow].filter(x=>x!=null&&x<entry);
  stop=(floors.length?Math.min(...floors):u.trailingStop)-Math.max((u.atr||0)*.1,entry*.0001);
  risk=entry-stop;if(risk>0){tp1=entry+risk*1.5;tp2=entry+risk*2;tp3=entry+risk*2.5;}
 }else if(side==="SHORT"){
  entry=bar.c;const ceilings=[g.resistanceHigh,g.bothHigh].filter(x=>x!=null&&x>entry);
  stop=(ceilings.length?Math.max(...ceilings):u.trailingStop)+Math.max((u.atr||0)*.1,entry*.0001);
  risk=stop-entry;if(risk>0){tp1=entry-risk*1.5;tp2=entry-risk*2;tp3=entry-risk*2.5;}
 }
 if(side!=="BEKLE"&&!(risk>0))return{symbol,side:"BEKLE",score:candidate.score,price:round(bar.c),reason:"Godmode/UT Bot stop mesafesi geçersiz",candidateSide:candidate.side};
 return{symbol,side,score:side?candidate.score:0,candidateSide:candidate.side,price:round(bar.c),entry:round(entry),stop:round(stop),tp1:round(tp1),tp2:round(tp2),tp3:round(tp3),utBotSide:u.side,utBotConfirmed:utConfirmed,utBotTrailingStop:round(u.trailingStop),godmodeConfirmed,godmode:{benchmark:"BTCUSDT proxy",value:round(g.gm),supportHigh:round(g.supportHigh),supportLow:round(g.supportLow),resistanceHigh:round(g.resistanceHigh),resistanceLow:round(g.resistanceLow),bothHigh:round(g.bothHigh),bothLow:round(g.bothLow)},timeframe:"15m",candleTime:bar.t,updatedAt:new Date().toISOString(),reason:side?null:"Aday sinyal var; UT Bot veya Godmode onayı yok"};
}
export default async function handler(req,res){
  res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type");res.setHeader("Cache-Control","no-store");
  if(req.method==="OPTIONS")return res.status(204).end();
  if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
  try{
    const [info,tickers]=await Promise.all([get("/fapi/v1/exchangeInfo"),get("/fapi/v1/ticker/24hr")]);
    const quoteVol=new Map(tickers.map(t=>[t.symbol,+t.quoteVolume||0]));
    const universe=info.symbols.filter(s=>s.status==="TRADING"&&s.contractType==="PERPETUAL"&&s.quoteAsset==="USDT"&&s.marginAsset==="USDT"&&!s.symbol.includes("_")).map(s=>({symbol:s.symbol,quoteVolume:quoteVol.get(s.symbol)||0})).filter(x=>x.quoteVolume>0).sort((a,b)=>b.quoteVolume-a.quoteVolume);
    const offset=Math.max(0,Math.min(universe.length,Number(req.query?.offset)||0)),batchSize=Math.max(1,Math.min(10,Number(req.query?.batchSize)||8)),selected=universe.slice(offset,offset+batchSize);
    const results=[],errors=[];
    // One BTC benchmark fetch per batch; all selected coins then run UT Bot + Godmode together.
    const benchmark=await candles("BTCUSDT");
    if(benchmark.length<100)throw new Error("BTCUSDT benchmark verisi yetersiz");
    const batch=await Promise.all(selected.map(async x=>{try{return await analyze(x.symbol,benchmark)}catch(e){errors.push({symbol:x.symbol,error:e.message});return null}}));
    results.push(...batch.filter(Boolean));
    results.sort((a,b)=>b.score-a.score);
    return res.status(200).json({ok:true,exchange:"Binance USDT-M Futures",strategy:"UT Bot + Godmode 4.0.2",universeTotal:universe.length,scanned:selected.length,analyzed:results.length,offset,nextOffset:offset+selected.length,done:offset+selected.length>=universe.length,batchSize,results,signals:results.filter(x=>x.side!=="BEKLE"),errors:errors.slice(0,10),rules:{utBot:"Original UT Bot v4 logic, keyvalue=3, ATR=10",godmode:"Godmode 4.0.2 defaults: channel=9, average=26, short=13, count=5, smoothing=false",benchmark:"BTCUSDT proxy for CRYPTOCAP:BTC",timeframe:"15m",entry:"Önce eski radar LONG/SHORT adayını bulur; ardından UT Bot yönü ve Godmode rejimi aynı yönü onaylarsa sinyal verir",stop:"Beyond opposite Godmode zone with 0.10 ATR buffer",targets:"1.5R, 2R, 2.5R; stop Godmode karşı bölgesi veya UT Bot trailing stop",closedCandlesOnly:true},updatedAt:new Date().toISOString()});
  }catch(e){return res.status(502).json({ok:false,error:e.message||"Binance bağlantı hatası"});}
}