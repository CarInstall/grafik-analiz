const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,n)=>{if(a.length<n)return null;let v=avg(a.slice(0,n)),k=2/(n+1);for(let i=n;i<a.length;i++)v=a[i]*k+v*(1-k);return v};
const rsi=a=>{let g=0,l=0;for(let i=Math.max(1,a.length-14);i<a.length;i++){let d=a[i]-a[i-1];g+=Math.max(d,0);l+=Math.max(-d,0)}return l?100-100/(1+g/l):100};
const utBot=(rows)=>{
 const c=rows.map(x=>+x[4]),a=atr(rows),n=a*1.5;
 let stop=c[0];
 for(let i=1;i<c.length;i++){
  const prev=c[i-1],now=c[i];
  if(now>stop&&prev>stop)stop=Math.max(stop,now-n);
  else if(now<stop&&prev<stop)stop=Math.min(stop,now+n);
  else stop=now>stop?now-n:now+n;
 }
 return {state:c.at(-1)>stop?"BULL":"BEAR",stop};
};
const atr=r=>{let t=[];for(let i=1;i<r.length;i++){let h=+r[i][2],l=+r[i][3],p=+r[i-1][4];t.push(Math.max(h-l,Math.abs(h-p),Math.abs(l-p)))}return ema(t,14)||avg(t.slice(-14))};
const structure=(r,p)=>{let hs=[],ls=[];for(let i=2;i<r.length-2;i++){let h=+r[i][2],l=+r[i][3],w=r.slice(i-2,i+3);if(w.every(x=>h>=+x[2]))hs.push(h);if(w.every(x=>l<=+x[3]))ls.push(l)}let h=hs.slice(-2),l=ls.slice(-2),trend=h.length>1&&l.length>1?(h[1]>h[0]&&l[1]>l[0]?"HH / HL":h[1]<h[0]&&l[1]<l[0]?"LH / LL":"RANGE"):"RANGE",event="Yapı teyidi yok";if(h.length&&p>h.at(-1))event=trend==="LH / LL"?"Bullish CHoCH":"Bullish BOS";if(l.length&&p<l.at(-1))event=trend==="HH / HL"?"Bearish CHoCH":"Bearish BOS";return {trend,event,support:l.at(-1),resistance:h.at(-1)}};
async function okx(path){const r=await fetch("https://www.okx.com"+path,{headers:{"Accept":"application/json"}});if(!r.ok)throw Error("OKX HTTP "+r.status+" "+path.split("?")[0]);const d=await r.json();if(d.code!=="0")throw Error("OKX "+d.code+": "+d.msg);return d.data}
async function candles(id,bar){const a=await okx("/api/v5/market/candles?instId="+encodeURIComponent(id)+"&bar="+bar+"&limit=120"),r=a.filter(x=>x[8]==="1").reverse();if(r.length<60)throw Error("Yetersiz kapanmis mum: "+bar);return {rows:r,c:r.map(x=>+x[4]),v:r.map(x=>+x[7])}}
async function analyze(id,t){
 const [h4,h1,m]=await Promise.all([candles(id,"4H"),candles(id,"1H"),candles(id,"15m")]),p=+t.last,c=m.c,a=atr(m.rows),e20=ema(c,20),e50=ema(c,50),r=rsi(c);
 const trend4=h4.c.at(-1)>ema(h4.c,20),trend1=h1.c.at(-1)>ema(h1.c,20),mac=ema(c,12)-ema(c,26),st=structure(h1.rows,p),st15=structure(m.rows,p);
 const u=utBot(m.rows),q=ema(c.slice(-30),5)>ema(c.slice(-30),14)?"BULL":"BEAR",vol=avg(m.v.slice(-21,-1)),vr=vol?m.v.at(-1)/vol:0;
 const bull=(trend4?2:0)+(trend1?2:0)+(e20>e50?1:0)+(mac>0?1:0)+(u.state==="BULL"?1:0)+(q==="BULL"?1:0)+(st.trend==="HH / HL"?1:0)+(r>50&&r<70?1:0)+(vr>1.2?1:0);
 const bear=(!trend4?2:0)+(!trend1?2:0)+(e20<e50?1:0)+(mac<0?1:0)+(u.state==="BEAR"?1:0)+(q==="BEAR"?1:0)+(st.trend==="LH / LL"?1:0)+(r<50&&r>30?1:0)+(vr>1.2?1:0);
 const score=(bull-bear)*10,d=score>=40?"LONG":score<=-40?"SHORT":"TAKİP",stop=d==="LONG"?p-a*1.5:d==="SHORT"?p+a*1.5:null,risk=stop===null?null:Math.abs(p-stop),hi=Math.max(...m.rows.slice(-60).map(x=>+x[2])),lo=Math.min(...m.rows.slice(-60).map(x=>+x[3])),range=hi-lo;
 return {symbol:id.replace("-USDT-SWAP","USDT"),direction:d,score,price:p,change24h:+t.open24h?(p-+t.open24h)/+t.open24h*100:0,rsi:+r.toFixed(1),volumeRatio:+vr.toFixed(2),quoteVolume:+t.volCcy24h||0,trend4h:trend4?"BULL":"BEAR",trend1h:trend1?"BULL":"BEAR",macd:mac>0?"BULL":"BEAR",utBot:u.state,utStop:u.stop,qqe:q,structure:st.trend,marketEvent:st.event,support:st15.support||lo,resistance:st15.resistance||hi,fib382:hi-range*.382,fib500:hi-range*.5,fib618:hi-range*.618,atr:a,stopLoss:stop,tp1:risk===null?null:p+(d==="LONG"?risk:-risk),tp2:risk===null?null:p+(d==="LONG"?2*risk:-2*risk),tp3:risk===null?null:p+(d==="LONG"?3*risk:-3*risk)};
}
export default async function handler(req,res){
 if(req.method==="OPTIONS"){res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");return res.status(204).end()}
 if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
 try{const [ins,ticks]=await Promise.all([okx("/api/v5/public/instruments?instType=SWAP"),okx("/api/v5/market/tickers?instType=SWAP")]),live=new Set(ins.filter(x=>x.state==="live"&&x.ctType==="linear"&&x.settleCcy==="USDT"&&x.instId.endsWith("-USDT-SWAP")).map(x=>x.instId)),top=ticks.filter(x=>live.has(x.instId)).sort((a,b)=>+b.volCcy24h-+a.volCcy24h).slice(0,15),out=[];
 for(let i=0;i<top.length;i+=5)out.push(...await Promise.all(top.slice(i,i+5).map(async t=>{try{return await analyze(t.instId,t)}catch(e){return {symbol:t.instId,error:e.message}}})));
 const results=out.filter(x=>!x.error).sort((a,b)=>Math.abs(b.score)-Math.abs(a.score));return res.status(200).json({ok:results.length>0,source:"OKX V5 closed candles",exchange:"OKX",results,failed:out.length-results.length,updatedAt:new Date().toISOString()});
 }catch(e){return res.status(502).json({ok:false,error:e.message||"OKX error"})}
}