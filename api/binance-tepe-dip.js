// Binance USDT-M scanner: faithful calculation port of the supplied UT Bot and Godmode 4.0.2.
// No extra trend, RSI, BOS, sweep, candidate, or scoring strategy is applied.
const BASE="https://fapi.binance.com";
async function get(path){const r=await fetch(BASE+path,{headers:{Accept:"application/json"}});if(!r.ok)throw new Error("Binance API "+r.status);return r.json();}
async function candles(symbol,interval="15m",limit=300){const a=await get("/fapi/v1/klines?symbol="+symbol+"&interval="+interval+"&limit="+limit);return a.slice(0,-1).map(x=>({t:+x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[5]}));}
function ema(a,n){const o=Array(a.length).fill(null),k=2/(n+1);let p=null;for(let i=0;i<a.length;i++){if(!Number.isFinite(a[i]))continue;p=p==null?a[i]:a[i]*k+p*(1-k);o[i]=p;}return o;}
function sma(a,n){const o=Array(a.length).fill(null);for(let i=n-1;i<a.length;i++){const z=a.slice(i-n+1,i+1);if(z.every(Number.isFinite))o[i]=z.reduce((s,v)=>s+v,0)/n;}return o;}
function sum(a,n){const o=Array(a.length).fill(null);for(let i=n-1;i<a.length;i++){const z=a.slice(i-n+1,i+1);if(z.every(Number.isFinite))o[i]=z.reduce((s,v)=>s+v,0);}return o;}
function rsi(a,n){const o=Array(a.length).fill(null);let ag=null,al=null;for(let i=1;i<a.length;i++){const d=a[i]-a[i-1],g=Math.max(d,0),l=Math.max(-d,0);if(i===n){ag=0;al=0;for(let j=1;j<=n;j++){const q=a[j]-a[j-1];ag+=Math.max(q,0)/n;al+=Math.max(-q,0)/n;}}else if(i>n){ag=(ag*(n-1)+g)/n;al=(al*(n-1)+l)/n;}if(i>=n)o[i]=al===0?100:ag===0?0:100-100/(1+ag/al);}return o;}
function highest(a,n){const o=Array(a.length).fill(null);for(let i=n-1;i<a.length;i++){const z=a.slice(i-n+1,i+1);if(z.every(Number.isFinite))o[i]=Math.max(...z);}return o;}
function lowest(a,n){const o=Array(a.length).fill(null);for(let i=n-1;i<a.length;i++){const z=a.slice(i-n+1,i+1);if(z.every(Number.isFinite))o[i]=Math.min(...z);}return o;}
function atr(rows,n){const tr=rows.map((r,i)=>i?Math.max(r.h-r.l,Math.abs(r.h-rows[i-1].c),Math.abs(r.l-rows[i-1].c)):r.h-r.l),o=Array(rows.length).fill(null);if(rows.length<n)return o;let v=tr.slice(0,n).reduce((s,x)=>s+x,0)/n;o[n-1]=v;for(let i=n;i<rows.length;i++){v=(v*(n-1)+tr[i])/n;o[i]=v;}return o;}
function utBot(rows){
 const a=atr(rows,10),stop=Array(rows.length).fill(0),pos=Array(rows.length).fill(0);
 for(let i=0;i<rows.length;i++){const src=rows[i].c,prev=i?rows[i-1].c:0,ps=i?stop[i-1]:0,loss=3*(a[i]||0);
  if(src>ps&&prev>ps)stop[i]=Math.max(ps,src-loss);
  else if(src<ps&&prev<ps)stop[i]=Math.min(ps,src+loss);
  else if(src>ps)stop[i]=src-loss;else stop[i]=src+loss;
  pos[i]=i&&prev<ps&&src>ps?1:i&&prev>ps&&src<ps?-1:i?(pos[i-1]||0):0;
 }
 const i=rows.length-1,p=i-1,buy=rows[i].c>stop[i]&&rows[p].c<=stop[p],sell=rows[i].c<stop[i]&&rows[p].c>=stop[p],state=rows[i].c>stop[i]?"YUKARI":rows[i].c<stop[i]?"AŞAĞI":"NÖTR";
 return{state,position:pos[i],buy,sell,trailingStop:stop[i],atr:a[i]};
}
// Godmode 4.0.2 defaults from the supplied source: len0=9,len1=26,len2=13,cou0=5,smo0=false.
// Godmode oscillator source is CRYPTOCAP:BTC; BTCUSDT is the available Binance proxy.
// The support/resistance levels use the scanned coin's own high/low, as the Pine source does.
function godmode(rows,benchmark){
 const n=rows.length,L0=9,L1=26,L2=13,COU=5,src=benchmark.map(x=>(x.h+x.l+x.c)/3),chg=src.map((v,i)=>i?v-src[i-1]:null);
 const pc=src.map((v,i)=>i?(v-src[i-1])/((v+src[i-1])/2):null),ma0=ema(pc,L0),ma1=ema(ma0,L1),apc=src.map((v,i)=>i?Math.abs(v-src[i-1]):null),ma2=ema(apc,L0),ma3=ema(ma2,L1);
 const ttsi=src.map((_,i)=>ma3[i]&&ma1[i]!=null?100*ma1[i]/ma3[i]:null),es=ema(src,L0),dev=src.map((v,i)=>Math.abs(v-(es[i]??v))),ed=ema(dev,L0),tci0=src.map((v,i)=>ed[i]&&ed[i]!==0?(v-es[i])/(.025*ed[i]):null),tci=ema(tci0,L1).map(v=>v==null?null:v+50);
 const upFlow=rows.map((r,i)=>rows[i].v*(chg[i]!=null&&chg[i]>0?src[i]:0)),dnFlow=rows.map((r,i)=>rows[i].v*(chg[i]!=null&&chg[i]<0?src[i]:0)),mfUp=sum(upFlow,L2),mfDn=sum(dnFlow,L2);
 // The original script's mf() is an RSI of its two rolling money-flow series.
 const mfRatio=mfUp.map((v,i)=>mfDn[i]==null||v==null?null:mfDn[i]===0?100:100-100/(1+v/mfDn[i]));
 const hh=highest(src,L1),ll=lowest(src,L1),willy=src.map((v,i)=>hh[i]==null||hh[i]===ll[i]?null:60*(v-hh[i])/(hh[i]-ll[i])+80),rr=rsi(src,L2),csi=rr.map((v,i)=>v==null||ttsi[i]==null?null:(v+ttsi[i]*50+50)/2);
 const gm=src.map((_,i)=>[tci[i],csi[i],mfRatio[i],willy[i]].every(Number.isFinite)?(tci[i]+csi[i]+mfRatio[i]+willy[i])/4:null);
 let over=0,under=0,last={supportHigh:null,supportLow:null,resistanceHigh:null,resistanceLow:null};
 for(let i=0;i<n;i++){const v=gm[i];over=v!=null&&v>70?over+1:0;under=v!=null&&v<30?under+1:0;if(under>=COU){last.supportHigh=rows[i].h;last.supportLow=rows[i].l;}if(over>=COU){last.resistanceHigh=rows[i].h;last.resistanceLow=rows[i].l;}}
 const value=gm[n-1],zone=value==null?"VERİ YOK":value<30?"DESTEK BÖLGESİ":value>70?"DİRENÇ BÖLGESİ":"NÖTR";
 return{value,zone,...last};
}
function rsiLast(rows,n=14){const a=rows.map(x=>x.c);if(a.length<=n)return null;let gain=0,loss=0;for(let i=1;i<=n;i++){const d=a[i]-a[i-1];gain+=Math.max(d,0)/n;loss+=Math.max(-d,0)/n;}for(let i=n+1;i<a.length;i++){const d=a[i]-a[i-1];gain=(gain*(n-1)+Math.max(d,0))/n;loss=(loss*(n-1)+Math.max(-d,0))/n;}return loss===0?100:gain===0?0:100-100/(1+gain/loss);}
function volumeRatio(rows,n=20){if(rows.length<=n)return null;const recent=rows.at(-1).v,base=rows.slice(-n-1,-1).reduce((s,x)=>s+x.v,0)/n;return base>0?recent/base:null;}
async function analyze(symbol,benchmark,ticker){const rows=await candles(symbol,"15m",300);if(rows.length<100)throw new Error("Mum verisi yetersiz");const map=new Map(benchmark.map(x=>[x.t,x])),aligned=rows.map(x=>map.get(x.t));if(aligned.some(x=>!x))throw new Error("BTC benchmark zaman eşleşmesi eksik");const u=utBot(rows),g=godmode(rows,aligned),last=rows.at(-1),utConfirm=u.state==="YUKARI"?"YÜKSELİŞ POTANSİYELİ":u.state==="AŞAĞI"?"DÜŞÜŞ POTANSİYELİ":"NÖTR";const same=(u.state==="YUKARI"&&g.zone==="DESTEK BÖLGESİ")||(u.state==="AŞAĞI"&&g.zone==="DİRENÇ BÖLGESİ");return{symbol,price:last.c,priceChangePercent:Number(ticker?.priceChangePercent),rsi:rsiLast(rows),volumeRatio:volumeRatio(rows),score:same?"2/2":"1/2",utBot:utConfirm,utBotState:u.state,utBotBuy:u.buy,utBotSell:u.sell,utBotLine:u.trailingStop,godmode:g.zone,godmodeValue:g.value,supportHigh:g.supportHigh,supportLow:g.supportLow,resistanceHigh:g.resistanceHigh,resistanceLow:g.resistanceLow,confirmation:same?(u.state==="YUKARI"?"LONG YÖNÜ ONAYI":"SHORT YÖNÜ ONAYI"):"ONAY YOK",side:same?(u.state==="YUKARI"?"LONG":"SHORT"):"BEKLE",candleTime:last.t};}
export default async function handler(req,res){
 res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type");res.setHeader("Cache-Control","no-store");if(req.method==="OPTIONS")return res.status(204).end();if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
 try{const [info,tickers]=await Promise.all([get("/fapi/v1/exchangeInfo"),get("/fapi/v1/ticker/24hr")]);const tickerMap=new Map(tickers.map(x=>[x.symbol,x]));const vols=new Map(tickers.map(x=>[x.symbol,+x.quoteVolume||0]));const universe=info.symbols.filter(x=>x.status==="TRADING"&&x.contractType==="PERPETUAL"&&x.quoteAsset==="USDT"&&x.marginAsset==="USDT"&&!x.symbol.includes("_")).map(x=>({symbol:x.symbol,volume:vols.get(x.symbol)||0})).filter(x=>x.volume>0).sort((a,b)=>b.volume-a.volume).slice(0,100);
 const offset=Math.max(0,Math.min(100,Number(req.query?.offset)||0)),size=Math.max(1,Math.min(10,Number(req.query?.batchSize)||10)),selected=universe.slice(offset,offset+size),benchmark=await candles("BTCUSDT","15m",300);const settled=await Promise.all(selected.map(async x=>{try{return{ok:true,value:await analyze(x.symbol,benchmark,tickerMap.get(x.symbol))}}catch(e){return{ok:false,symbol:x.symbol,error:e.message}}}));const results=settled.filter(x=>x.ok).map(x=>x.value),errors=settled.filter(x=>!x.ok).map(x=>({symbol:x.symbol,error:x.error}));return res.status(200).json({ok:true,exchange:"Binance USDT-M Futures",universeTotal:universe.length,scanned:selected.length,analyzed:results.length,offset,nextOffset:offset+selected.length,done:offset+selected.length>=universe.length,results,errors,rules:{utBot:"Provided original UT Bot v4 formula, keyvalue 3, ATR 10",godmode:"Provided Godmode 4.0.2 defaults; BTCUSDT proxy for CRYPTOCAP:BTC",timeframe:"15m",historyCandles:300,extraStrategy:"NONE"},updatedAt:new Date().toISOString()});
 }catch(e){return res.status(502).json({ok:false,error:e.message||"Binance connection error"});}
}