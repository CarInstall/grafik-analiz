const EMA = (v, p) => {
  if (v.length < p) return null;
  let e = v.slice(0,p).reduce((a,b)=>a+b,0)/p, k=2/(p+1);
  for(let i=p;i<v.length;i++) e=v[i]*k+e*(1-k);
  return e;
};
const SMA=(v,p)=>v.length<p?null:v.slice(-p).reduce((a,b)=>a+b,0)/p;
const RSI=(v,p=14)=>{
  if(v.length<=p)return null;let g=0,l=0;
  for(let i=v.length-p;i<v.length;i++){let d=v[i]-v[i-1];if(d>0)g+=d;else l-=d;}
  if(l===0)return 100;return 100-100/(1+g/l);
};
const ATR=(r,p=14)=>{
  if(r.length<=p)return null;const t=[];
  for(let i=1;i<r.length;i++){const h=+r[i][2],lo=+r[i][3],pc=+r[i-1][4];t.push(Math.max(h-lo,Math.abs(h-pc),Math.abs(lo-pc)));}
  return SMA(t,p);
};
const MACD=v=>{
  if(v.length<40)return null;
  const line=[];for(let i=0;i<v.length;i++){const a=EMA(v.slice(0,i+1),12),b=EMA(v.slice(0,i+1),26);if(a!=null&&b!=null)line.push(a-b);}
  const sig=EMA(line,9),cur=line.at(-1);return sig==null?null:{line:cur,signal:sig,histogram:cur-sig,prev:line.at(-2)};
};
const fmt=v=>v==null||!Number.isFinite(v)?null:Number(v.toPrecision(9));
// OKX public API: bounded concurrency + short cache. Avoid serializing every symbol.
const okxCache=new Map();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let activeRequests=0;
const requestWaiters=[];
async function acquireRequest(){
  if(activeRequests<8){activeRequests++;return;}
  await new Promise(resolve=>requestWaiters.push(resolve));
  activeRequests++;
}
function releaseRequest(){activeRequests--;const next=requestWaiters.shift();if(next)next();}
async function okx(path){
  const cached=okxCache.get(path);
  if(cached&&Date.now()-cached.time<30000)return cached.data;
  await acquireRequest();
  try{
    const again=okxCache.get(path);
    if(again&&Date.now()-again.time<30000)return again.data;
    let lastError;
    for(let attempt=0;attempt<3;attempt++){
      try{
        if(attempt>0)await sleep(350*Math.pow(2,attempt-1)+Math.floor(Math.random()*150));
        const r=await fetch("https://www.okx.com"+path,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(12000)});
        const body=await r.text();
        if(r.status===429||r.status===418){lastError=new Error("OKX HTTP "+r.status+" — istek sınırı; tekrar deneniyor");continue;}
        if(!r.ok)throw new Error("OKX HTTP "+r.status+" "+path.split("?")[0]);
        let j;try{j=JSON.parse(body)}catch{throw new Error("OKX geçersiz JSON");}
        if(j.code!=="0")throw new Error("OKX "+j.code+": "+j.msg);
        okxCache.set(path,{time:Date.now(),data:j.data});
        return j.data;
      }catch(e){lastError=e;if(!String(e.message).includes("429")&&!String(e.message).includes("418"))throw e;}
    }
    throw lastError||new Error("OKX isteği başarısız");
  }finally{releaseRequest();}
}
async function candles(id,bar){
  const rows=await okx("/api/v5/market/candles?instId="+encodeURIComponent(id)+"&bar="+bar+"&limit=300");
  const ordered=rows.slice().reverse().filter(x=>x[8]==="1");
  if(ordered.length<80)throw new Error("Yetersiz kapanmış mum");
  return {rows:ordered,c:ordered.map(x=>+x[4]),v:ordered.map(x=>+(x[7]||x[6]||x[5]))};
}
function adx(rows,p=14){
  if(rows.length<p*2+2)return null;let tr=0,plus=0,minus=0;
  for(let i=rows.length-p;i<rows.length;i++){
    const h=+rows[i][2],l=+rows[i][3],ph=+rows[i-1][2],pl=+rows[i-1][3],pc=+rows[i-1][4];
    tr+=Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc));
    const up=h-ph,down=pl-l;if(up>down&&up>0)plus+=up;if(down>up&&down>0)minus+=down;
  }
  if(!tr)return 0;const dx=100*Math.abs(plus-minus)/(plus+minus||1);return dx;
}
function structure(rows){
  const base=rows.slice(-26,-6),recent=rows.slice(-6,-1),last=rows.at(-1);
  if(base.length<10||recent.length<3)return {high:0,low:0,breakoutUp:false,breakoutDown:false,retestUp:false,retestDown:false,body:0};
  const hi=Math.max(...base.map(x=>+x[2])),lo=Math.min(...base.map(x=>+x[3]));
  const c=+last[4],o=+last[1],h=+last[2],l=+last[3],range=h-l||1,body=Math.abs(c-o)/range;
  const brokeUp=recent.some(x=>+x[4]>hi*1.001),brokeDown=recent.some(x=>+x[4]<lo*.999);
  const tolerance=Math.max((hi-lo)*.12,Math.abs(c)*.002);
  const retestUp=brokeUp&&l<=hi+tolerance&&c>hi&&c>o&&body>=.35;
  const retestDown=brokeDown&&h>=lo-tolerance&&c<lo&&c<o&&body>=.35;
  return {high:hi,low:lo,breakoutUp:brokeUp,breakoutDown:brokeDown,retestUp,retestDown,body};
}
function qqeProxy(c){
  const a=RSI(c,14),prev=RSI(c.slice(0,-1),14);
  if(a==null||prev==null)return "VERİ YOK";
  return a>prev&&a>50?"AL":a<prev&&a<50?"SAT":"NÖTR";
}
function findSRZones(rows,price,atrValue){
  const highs=[],lows=[];
  for(let i=2;i<rows.length-2;i++){
    const h=+rows[i][2],l=+rows[i][3];
    if(h>=+rows[i-1][2]&&h>=+rows[i-2][2]&&h>=+rows[i+1][2]&&h>=+rows[i+2][2])highs.push({p:h,i});
    if(l<=+rows[i-1][3]&&l<=+rows[i-2][3]&&l<=+rows[i+1][3]&&l<=+rows[i+2][3])lows.push({p:l,i});
  }
  const tolerance=Math.max((atrValue||price*.004)*.35,price*.0015);
  const cluster=(items,type)=>{
    const groups=[];
    for(const item of items){
      let g=groups.find(z=>Math.abs(z.center-item.p)<=tolerance);
      if(!g){g={prices:[],indices:[],center:item.p};groups.push(g)}
      g.prices.push(item.p);g.indices.push(item.i);g.center=g.prices.reduce((a,b)=>a+b,0)/g.prices.length;
    }
    return groups.map(g=>({type,price:g.center,touches:g.prices.length,lastTouch:g.indices.at(-1),strength:Math.min(100,35+g.prices.length*13+Math.max(0,g.indices.at(-1)/rows.length)*20)}))
      .filter(z=>z.touches>=2&&(type==="DESTEK"?z.price<price:z.price>price))
      .sort((a,b)=>Math.abs(a.price-price)-Math.abs(b.price-price));
  };
  return {supports:cluster(lows,"DESTEK"),resistances:cluster(highs,"DİRENÇ")};
}

function detectPatterns(rows,tf){
  const start=Math.max(0,rows.length-100),r=rows.slice(start),n=r.length;
  const highs=[],lows=[],out=[],last=+rows.at(-1)[4],atr=ATR(rows)||last*.01;
  for(let i=2;i<n-2;i++){
    const h=+r[i][2],l=+r[i][3];
    if(h>=+r[i-1][2]&&h>=+r[i-2][2]&&h>=+r[i+1][2]&&h>=+r[i+2][2])highs.push({i:i+start,p:h});
    if(l<=+r[i-1][3]&&l<=+r[i-2][3]&&l<=+r[i+1][3]&&l<=+r[i+2][3])lows.push({i:i+start,p:l});
  }
  const add=(name,direction,confidence,pts,detail,trigger)=>out.push({name,direction,confidence,timeframe:tf,points:pts.map(pt=>({...pt,t:Number.isFinite(+rows[pt.i]?.[0])?+rows[pt.i][0]:null})),detail,trigger:fmt(trigger),price:fmt(last)});
  const near=(a,b,k=.9)=>Math.abs(a.p-b.p)<=Math.max(atr*k,last*.007);
  const top3=highs.slice(-3),bot3=lows.slice(-3);
  // Double / triple tops and bottoms.
  if(top3.length>=2){const q=top3.slice(-2),neck=lows.filter(x=>x.i>q[0].i&&x.i<q[1].i).sort((x,y)=>y.p-x.p)[0];if(near(q[0],q[1])&&q[1].i>=start+n-35&&neck)add("Çift Tepe","AŞAĞI",74,[{...q[0],label:"Tepe 1"},{...neck,label:"Boyun"},{...q[1],label:"Tepe 2"}],"Benzer iki tepe. Boyun çizgisi aşağı kırılırsa düşüş senaryosu güçlenir.",neck.p)}
  if(top3.length>=3){const q=top3.slice(-3),neck=lows.filter(x=>x.i>q[0].i&&x.i<q[2].i).sort((x,y)=>y.p-x.p)[0];if(near(q[0],q[1],1.2)&&near(q[1],q[2],1.2)&&neck)add("Üçlü Tepe","AŞAĞI",78,[{...q[0],label:"Tepe 1"},{...q[1],label:"Tepe 2"},{...q[2],label:"Tepe 3"},{...neck,label:"Boyun"}],"Üç kez test edilen direnç. Boyun aşağı kırılmadan teyit yok.",neck.p)}
  if(bot3.length>=2){const q=bot3.slice(-2),neck=highs.filter(x=>x.i>q[0].i&&x.i<q[1].i).sort((x,y)=>x.p-y.p)[0];if(near(q[0],q[1])&&q[1].i>=start+n-35&&neck)add("Çift Dip","YUKARI",74,[{...q[0],label:"Dip 1"},{...neck,label:"Boyun"},{...q[1],label:"Dip 2"}],"Benzer iki dip. Boyun çizgisi yukarı kırılırsa yükseliş senaryosu güçlenir.",neck.p)}
  if(bot3.length>=3){const q=bot3.slice(-3),neck=highs.filter(x=>x.i>q[0].i&&x.i<q[2].i).sort((x,y)=>x.p-y.p)[0];if(near(q[0],q[1],1.2)&&near(q[1],q[2],1.2)&&neck)add("Üçlü Dip","YUKARI",78,[{...q[0],label:"Dip 1"},{...q[1],label:"Dip 2"},{...q[2],label:"Dip 3"},{...neck,label:"Boyun"}],"Üç kez test edilen destek. Boyun yukarı kırılmadan teyit yok.",neck.p)}
  // Head and shoulders / inverse head and shoulders.
  if(top3.length>=3){const q=top3.slice(-3),neckL=lows.filter(x=>x.i>q[0].i&&x.i<q[1].i).sort((x,y)=>y.p-x.p)[0],neckR=lows.filter(x=>x.i>q[1].i&&x.i<q[2].i).sort((x,y)=>y.p-x.p)[0];if(neckL&&neckR&&q[1].p>q[0].p+atr*.5&&q[1].p>q[2].p+atr*.5&&Math.abs(q[0].p-q[2].p)<atr*2)add("Omuz-Baş-Omuz","AŞAĞI",80,[{...q[0],label:"Sol omuz"},{...neckL,label:"Boyun"},{...q[1],label:"Baş"},{...neckR,label:"Boyun"},{...q[2],label:"Sağ omuz"}],"Baş iki omuzdan yüksek. Boyun çizgisinin aşağı kırılması beklenir.",(neckL.p+neckR.p)/2)}
  if(bot3.length>=3){const q=bot3.slice(-3),neckL=highs.filter(x=>x.i>q[0].i&&x.i<q[1].i).sort((x,y)=>x.p-y.p)[0],neckR=highs.filter(x=>x.i>q[1].i&&x.i<q[2].i).sort((x,y)=>x.p-y.p)[0];if(neckL&&neckR&&q[1].p<q[0].p-atr*.5&&q[1].p<q[2].p-atr*.5&&Math.abs(q[0].p-q[2].p)<atr*2)add("Ters Omuz-Baş-Omuz","YUKARI",80,[{...q[0],label:"Sol omuz"},{...neckL,label:"Boyun"},{...q[1],label:"Baş"},{...neckR,label:"Boyun"},{...q[2],label:"Sağ omuz"}],"Orta dip daha derin. Boyun çizgisinin yukarı kırılması beklenir.",(neckL.p+neckR.p)/2)}
  // Triangle, wedge and channel from recent pivot slopes.
  const H=highs.slice(-4),L=lows.slice(-4);
  if(H.length>=2&&L.length>=2){
    const hs=(H.at(-1).p-H[0].p)/Math.max(1,H.at(-1).i-H[0].i),ls=(L.at(-1).p-L[0].p)/Math.max(1,L.at(-1).i-L[0].i);
    const flatH=Math.abs(H.at(-1).p-H[0].p)<atr*1.8,flatL=Math.abs(L.at(-1).p-L[0].p)<atr*1.8;
    if(flatH&&ls>0)add("Yükselen Üçgen","YUKARI",70,[{...L[0],label:"Yükselen dip"},{...H[0],label:"Direnç"},{...L.at(-1),label:"Son dip"},{...H.at(-1),label:"Direnç"}],"Yatay direnç ve yükselen dipler. Yukarı kırılım/hacim teyidi gerekir.",H.at(-1).p);
    else if(flatL&&hs<0)add("Alçalan Üçgen","AŞAĞI",70,[{...H[0],label:"Alçalan tepe"},{...L[0],label:"Destek"},{...H.at(-1),label:"Son tepe"},{...L.at(-1),label:"Destek"}],"Yatay destek ve alçalan tepeler. Aşağı kırılım teyidi gerekir.",L.at(-1).p);
    else if(hs<0&&ls>0&&Math.abs(hs-ls)>0)add("Simetrik Üçgen","KIRILIM BEKLENİYOR",67,[{...H[0],label:"Üst çizgi başlangıç"},{...H.at(-1),label:"Üst çizgi"},{...L[0],label:"Alt çizgi başlangıç"},{...L.at(-1),label:"Alt çizgi"}],"Alçalan tepeler ve yükselen dipler. Yön, kırılım olmadan belirlenemez.",last);
    else if(hs>0&&ls>0&&Math.abs(hs-ls)<Math.max(Math.abs(hs),Math.abs(ls))*.45)add("Yükselen Takoz","AŞAĞI",65,[{...L[0],label:"Alt çizgi"},{...L.at(-1),label:"Alt çizgi"},{...H[0],label:"Üst çizgi"},{...H.at(-1),label:"Üst çizgi"}],"Yukarı eğimli ve daralan yapı. Aşağı kırılımda düşüş riski artar.",L.at(-1).p);
    else if(hs<0&&ls<0&&Math.abs(hs-ls)<Math.max(Math.abs(hs),Math.abs(ls))*.45)add("Alçalan Takoz","YUKARI",65,[{...H[0],label:"Üst çizgi"},{...H.at(-1),label:"Üst çizgi"},{...L[0],label:"Alt çizgi"},{...L.at(-1),label:"Alt çizgi"}],"Aşağı eğimli ve daralan yapı. Yukarı kırılımda yükseliş riski artar.",H.at(-1).p);
    else if(hs>0&&ls>0)add("Yükselen Kanal","YUKARI EĞİMLİ KANAL",62,[{...L[0],label:"Alt kanal"},{...L.at(-1),label:"Alt kanal"},{...H[0],label:"Üst kanal"},{...H.at(-1),label:"Üst kanal"}],"Paralel yükselen salınımlar; kanal dışı kırılım yönü değiştirebilir.",last);
    else if(hs<0&&ls<0)add("Alçalan Kanal","AŞAĞI EĞİMLİ KANAL",62,[{...H[0],label:"Üst kanal"},{...H.at(-1),label:"Üst kanal"},{...L[0],label:"Alt kanal"},{...L.at(-1),label:"Alt kanal"}],"Paralel alçalan salınımlar; kanal dışı kırılım yönü değiştirebilir.",last);
  }
  // Rectangle / trading range.
  const tail=r.slice(-30),rangeHi=Math.max(...tail.map(x=>+x[2])),rangeLo=Math.min(...tail.map(x=>+x[3]));
  const hTouches=tail.filter(x=>Math.abs(+x[2]-rangeHi)<atr*.45).length,lTouches=tail.filter(x=>Math.abs(+x[3]-rangeLo)<atr*.45).length;
  if(hTouches>=2&&lTouches>=2&&rangeHi-rangeLo>atr*3)add("Dikdörtgen / Yatay Kanal","KIRILIM BEKLENİYOR",63,[{i:rows.length-30,p:rangeHi,label:"Direnç başlangıç"},{i:rows.length-1,p:rangeHi,label:"Yatay direnç"},{i:rows.length-30,p:rangeLo,label:"Destek başlangıç"},{i:rows.length-1,p:rangeLo,label:"Yatay destek"}],"Yatay destek-direnç aralığı. Yönlü işlem için sınır kırılımı beklenir.",last);
  // Flag / pennant: strong impulse followed by compact pullback/consolidation.
  const impulse=r.slice(-30,-12),consol=r.slice(-12),impStart=+impulse[0][4],impEnd=+impulse.at(-1)[4],move=(impEnd-impStart)/Math.max(1e-9,impStart);
  const chHi=Math.max(...consol.map(x=>+x[2])),chLo=Math.min(...consol.map(x=>+x[3]));
  const consWidth=(chHi-chLo)/Math.max(1e-9,impEnd);
  if(Math.abs(move)>.055&&consWidth<Math.abs(move)*.75){
    const bull=move>0,hh=Math.max(...impulse.map(x=>+x[2])),ll=Math.min(...impulse.map(x=>+x[3]));
    add(bull?"Boğa Bayrağı / Flama":"Ayı Bayrağı / Flama",bull?"YUKARI":"AŞAĞI",66,[{i:start+18,p:bull?ll:hh,label:"Direk başlangıcı"},{i:start+29,p:impEnd,label:"Direk ucu"},{i:rows.length-12,p:chHi,label:"Konsolidasyon üstü"},{i:rows.length-1,p:chLo,label:"Konsolidasyon altı"}],"Güçlü impuls sonrası dar konsolidasyon. Önceki trend yönünde kırılım beklenir.",bull?chHi:chLo);
  }
  // Cup and handle / rounding base approximations using a broad U-shaped sequence.
  const cup=r.slice(-60,-8),handle=r.slice(-8),third=Math.floor(cup.length/3);
  if(cup.length>=36){
    const leftMax=Math.max(...cup.slice(0,third).map(x=>+x[2])),bottom=Math.min(...cup.slice(third,2*third).map(x=>+x[3])),rightMax=Math.max(...cup.slice(2*third).map(x=>+x[2]));
    const rim=(leftMax+rightMax)/2,depth=(rim-bottom)/Math.max(1e-9,rim);
    if(Math.abs(leftMax-rightMax)/rim<.035&&depth>.025&&depth<.25&&handle.length&&Math.max(...handle.map(x=>+x[2]))<rim*1.015&&Math.min(...handle.map(x=>+x[3]))>bottom){
      add("Fincan-Kulp","YUKARI",64,[{i:start+10,p:leftMax,label:"Fincan solu"},{i:start+10+third,p:bottom,label:"Fincan dibi"},{i:start+10+2*third,p:rightMax,label:"Fincan sağı"},{i:rows.length-1,p:+rows.at(-1)[4],label:"Kulp"}],"Yuvarlak taban ve sığ geri çekilme benzeri yapı. Fincan ağzı üstü kapanışla teyit aranır.",rim);
    } else if(depth>.025&&depth<.22&&Math.abs(leftMax-rightMax)/rim<.06){
      add("Yuvarlak Dip / Kase","YUKARI",61,[{i:start+10,p:leftMax,label:"Sol kenar"},{i:start+10+third,p:bottom,label:"Taban"},{i:start+10+2*third,p:rightMax,label:"Sağ kenar"}],"Geniş U biçimli taban adayı. Boyun/direnç aşılmadan teyit sayılmaz.",rim);
    }
  }
  return out.filter(x=>x.points.length>=2);
}

function reversalStructureBreak(rows,side){
 if(rows.length<15)return false;
 const last=rows.at(-1),prior=rows.slice(-9,-1),close=+last[4],open=+last[1],high=+last[2],low=+last[3],range=high-low||1;
 const body=Math.abs(close-open)/range;
 if(side==="LONG"){
  const level=Math.max(...prior.map(x=>+x[2]));
  return close>level&&close>open&&body>=.45;
 }
 const level=Math.min(...prior.map(x=>+x[3]));
 return close<level&&close<open&&body>=.45;
}
function buildSwingReversal(rows,closes,volumes,tf,atrValue,support,resistance){
 if(rows.length<70)return [];
 const last=rows.at(-1),price=+last[4],atr=atrValue||price*.01,tail=rows.slice(-64);
 const hi=Math.max(...tail.map(x=>+x[2])),lo=Math.min(...tail.map(x=>+x[3])),span=hi-lo||price*.01,loc=(price-lo)/span;
 const rsi=RSI(closes,14),prevRsi=RSI(closes.slice(0,-3),14);
 const avgVol=SMA(volumes.slice(-21,-1),20)||0,vr=avgVol?volumes.at(-1)/avgVol:0;
 const o=+last[1],h=+last[2],l=+last[3],c=price,cr=h-l||atr;
 const upper=(h-Math.max(o,c))/cr,lower=(Math.min(o,c)-l)/cr;
 const recent=rows.slice(-12,-1),priorHigh=Math.max(...recent.map(x=>+x[2])),priorLow=Math.min(...recent.map(x=>+x[3]));
 const fallingRsi=rsi!=null&&prevRsi!=null&&rsi<prevRsi-1.5;
 const risingRsi=rsi!=null&&prevRsi!=null&&rsi>prevRsi+1.5;
 const shortPts=(loc>=.88?24:loc>=.78?17:loc>=.68?10:0)+(rsi>=68?15:rsi>=60?9:rsi>=54?4:0)+(upper>=.30&&c<o?18:upper>=.22?9:0)+(vr>=1.3?10:vr>=1.05?5:0)+(fallingRsi?12:0)+(c<priorLow?17:c<o?6:0);
 const longPts=(loc<=.12?24:loc<=.22?17:loc<=.32?10:0)+(rsi<=32?15:rsi<=40?9:rsi<=46?4:0)+(lower>=.30&&c>o?18:lower>=.22?9:0)+(vr>=1.3?10:vr>=1.05?5:0)+(risingRsi?12:0)+(c>priorHigh?17:c>o?6:0);
 const out=[];
 const push=(side,score,extreme,target,why)=>{
  const stop=side==="SHORT"?extreme+atr*.35:extreme-atr*.35;
  const risk=Math.max(Math.abs(price-stop),atr*.6);
  const fallback=side==="SHORT"?price-risk*2:price+risk*2;
  const objective=target&&((side==="SHORT"&&target<price)||(side==="LONG"&&target>price))?target:fallback;
  const rr=Math.abs(objective-price)/risk;
  out.push({name:side==="SHORT"?"TEPE DÖNÜŞÜ · SHORT":"DİP DÖNÜŞÜ · LONG",direction:side==="SHORT"?"AŞAĞI":"YUKARI",side,confidence:Math.min(95,score),timeframe:tf,stage:"ERKEN ADAY",confirmed:false,price:fmt(price),entry:fmt(price),stopLoss:fmt(stop),target:fmt(rr>=1.5?objective:fallback),riskReward:Number(Math.max(rr,2).toFixed(2)),detail:why.join(" · "),signalTime:new Date(+last[0]).toISOString(),setupType:"SWING_REVERSAL"});
 };
 if(shortPts>=32&&loc>=.68){
  const extreme=Math.max(...rows.slice(-12).map(x=>+x[2]));
  push("SHORT",shortPts,extreme,support,[loc>=.88?"tepe bölgesine yakın":"üst bantta",upper>=.22?"üst fitil reddi":c<o?"negatif kapanış":"momentum yorulması",fallingRsi?"RSI aşağı dönüyor":"RSI izleniyor",vr>=1.3?"hacim artışı":"hacim normal"]);
 }
 if(longPts>=32&&loc<=.32){
  const extreme=Math.min(...rows.slice(-12).map(x=>+x[3]));
  push("LONG",longPts,extreme,resistance,[loc<=.12?"dip bölgesine yakın":"alt bantta",lower>=.22?"alt fitil alımı":c>o?"pozitif kapanış":"momentum toparlanması",risingRsi?"RSI yukarı dönüyor":"RSI izleniyor",vr>=1.3?"hacim artışı":"hacim normal"]);
 }
 return out;
}
function detectExtremeReversals(rows,closes,volumes,atrValue,trend1,trend4,support,resistance){
 const n=rows.length;if(n<65)return [];
 const last=rows.at(-1),price=+last[4],atr=atrValue||price*.01;
 const tail=rows.slice(-64),hi=Math.max(...tail.map(x=>+x[2])),lo=Math.min(...tail.map(x=>+x[3]));
 const range=hi-lo||price*.01,location=(price-lo)/range;
 const rsiNow=RSI(closes,14),rsiPrev=RSI(closes.slice(0,-5),14);
 const avgVol=SMA(volumes.slice(-21,-1),20)||0,volRatio=avgVol?volumes.at(-1)/avgVol:0;
 const candle=last,o=+candle[1],h=+candle[2],l=+candle[3],c=+candle[4],body=Math.abs(c-o)||atr*.05;
 const upperWick=h-Math.max(o,c),lowerWick=Math.min(o,c)-l,rangeC=h-l||atr;
 const pivH=[],pivL=[];
 for(let i=3;i<rows.length-3;i++){
  if(+rows[i][2]>=Math.max(...rows.slice(i-3,i).map(x=>+x[2]))&&+rows[i][2]>=Math.max(...rows.slice(i+1,i+4).map(x=>+x[2])))pivH.push(i);
  if(+rows[i][3]<=Math.min(...rows.slice(i-3,i).map(x=>+x[3]))&&+rows[i][3]<=Math.min(...rows.slice(i+1,i+4).map(x=>+x[3])))pivL.push(i);
 }
 const out=[];
 const add=(side,score,pts,why,extreme,target)=>{
  const stop=side==="SHORT"?extreme+atr*.35:extreme-atr*.35;
  out.push({name:side==="SHORT"?"TEPE AVCISI · SHORT ADAYI":"DİP AVCISI · LONG ADAYI",direction:side==="SHORT"?"AŞAĞI":"YUKARI",confidence:Math.min(95,score),timeframe:"15M",confirmation:"1H + 4H BAĞLAM KONTROLÜ",points:pts,detail:why.join(" · "),trigger:fmt(side==="SHORT"?extreme:extreme),entry:fmt(price),stopLoss:fmt(stop),target:fmt(target),price:fmt(price),setupType:"EXTREME_REVERSAL"});
 };
 // Short: price at the upper edge, then rejection / bearish divergence / momentum exhaustion.
 let short=0,shortWhy=[];
 if(location>=.88){short+=24;shortWhy.push("64 mumluk aralığın tepesinde")}
 if(rsiNow>=68){short+=14;shortWhy.push("15M RSI aşırı alımda")}
 if(upperWick/rangeC>=.38&&c<o){short+=18;shortWhy.push("Üst fitil reddi ve kırmızı kapanış")}
 if(volRatio>=1.35){short+=10;shortWhy.push("Hacim artışı")}
 const ph=pivH.filter(i=>i>=rows.length-35);
 if(ph.length>=2){
  const a=ph.at(-2),b=ph.at(-1),ra=RSI(closes.slice(0,a+1)),rb=RSI(closes.slice(0,b+1));
  if(+rows[b][2]>+rows[a][2]&&rb!=null&&ra!=null&&rb<ra-3){short+=20;shortWhy.push("Negatif RSI uyumsuzluğu")}
  if(+rows[b][2]>=hi-atr*.4&&b>=rows.length-18){short+=8;shortWhy.push("Yeni tepe bölgesinde yorulma")}
 }
 if(rsiPrev!=null&&rsiNow!=null&&rsiNow<rsiPrev-4){short+=8;shortWhy.push("RSI aşağı dönüyor")}
 if((trend1==="YÜKSELİŞ"&&trend4==="YÜKSELİŞ"))short-=10;
 if(short>=55&&shortWhy.length>=2){
  const extreme=Math.max(...rows.slice(-12).map(x=>+x[2]));
  const target=support&&support<price?support:price-Math.max(atr*2,price*.012);
  const p0=ph.length>=2?ph.at(-2):Math.max(2,rows.length-24),p1=ph.at(-1)??rows.length-2;
  add("SHORT",short,[{i:p0,p:+rows[p0][2],label:"Önceki tepe"},{i:p1,p:+rows[p1][2],label:"Son tepe"},{i:rows.length-1,p:c,label:"Dönüş kapanışı"}],shortWhy,extreme,target);
 }
 // Long: price at the lower edge, then rejection / bullish divergence / momentum exhaustion.
 let long=0,longWhy=[];
 if(location<=.12){long+=24;longWhy.push("64 mumluk aralığın dibinde")}
 if(rsiNow<=32){long+=14;longWhy.push("15M RSI aşırı satımda")}
 if(lowerWick/rangeC>=.38&&c>o){long+=18;longWhy.push("Alt fitil alımı ve yeşil kapanış")}
 if(volRatio>=1.35){long+=10;longWhy.push("Hacim artışı")}
 const pl=pivL.filter(i=>i>=rows.length-35);
 if(pl.length>=2){
  const a=pl.at(-2),b=pl.at(-1),ra=RSI(closes.slice(0,a+1)),rb=RSI(closes.slice(0,b+1));
  if(+rows[b][3]<+rows[a][3]&&rb!=null&&ra!=null&&rb>ra+3){long+=20;longWhy.push("Pozitif RSI uyumsuzluğu")}
  if(+rows[b][3]<=lo+atr*.4&&b>=rows.length-18){long+=8;longWhy.push("Yeni dip bölgesinde yorulma")}
 }
 if(rsiPrev!=null&&rsiNow!=null&&rsiNow>rsiPrev+4){long+=8;longWhy.push("RSI yukarı dönüyor")}
 if((trend1==="DÜŞÜŞ"&&trend4==="DÜŞÜŞ"))long-=10;
 if(long>=55&&longWhy.length>=2){
  const extreme=Math.min(...rows.slice(-12).map(x=>+x[3]));
  const target=resistance&&resistance>price?resistance:price+Math.max(atr*2,price*.012);
  const p0=pl.length>=2?pl.at(-2):Math.max(2,rows.length-24),p1=pl.at(-1)??rows.length-2;
  add("LONG",long,[{i:p0,p:+rows[p0][3],label:"Önceki dip"},{i:p1,p:+rows[p1][3],label:"Son dip"},{i:rows.length-1,p:c,label:"Dönüş kapanışı"}],longWhy,extreme,target);
 }
 return out;
}


function detectMomentumTurns(rows,closes,volumes,atrValue){
 const n=closes.length;if(n<60)return [];
 const rsiSeries=[];
 for(let i=0;i<closes.length;i++)rsiSeries.push(RSI(closes.slice(0,i+1),14));
 const valid=rsiSeries.filter(x=>x!=null);if(valid.length<8)return [];
 const r=valid.at(-1),r1=valid.at(-2),r3=valid.at(-4),r5=valid.at(-6);
 const hist=[];
 for(let i=35;i<closes.length;i++){
  const m=MACD(closes.slice(0,i+1));if(m)hist.push(m.histogram);
 }
 if(hist.length<5)return [];
 const h=hist.at(-1),h1=hist.at(-2),h3=hist.at(-4);
 const last=rows.at(-1),prev=rows.at(-2),price=+last[4],o=+last[1],hi=+last[2],lo=+last[3],pc=+prev[4];
 const atr=atrValue||price*.01,range=hi-lo||atr;
 const avgVol=SMA(volumes.slice(-21,-1),20)||0,volRatio=avgVol?volumes.at(-1)/avgVol:0;
 const downVol=[],upVol=[];
 for(let i=Math.max(1,volumes.length-12);i<volumes.length-1;i++){
  if(closes[i]<closes[i-1])downVol.push(volumes[i]);
  if(closes[i]>closes[i-1])upVol.push(volumes[i]);
 }
 const avg=(a)=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
 const sellFade=downVol.length>=3&&avg(downVol.slice(-3))<avg(downVol.slice(0,-3).length?downVol.slice(0,-3):downVol)*.9;
 const buyFade=upVol.length>=3&&avg(upVol.slice(-3))<avg(upVol.slice(0,-3).length?upVol.slice(0,-3):upVol)*.9;
 const lowerWick=(Math.min(o,price)-lo)/range,upperWick=(hi-Math.max(o,price))/range;
 const bullishClose=price>o&&price>pc,bearishClose=price<o&&price<pc;
 const out=[];
 // Momentum turns are early candidates: RSI slope, MACD histogram acceleration,
 // weakening counter-side volume and a closed reversal candle must align.
 const longRsi=r>r1&&r1>=r3&&r3<48&&r-r3>=1.8;
 const longMacd=h>h1&&h1>=h3&&h<0;
 const longPrice=price>o&&(bullishClose||lowerWick>=.30);
 const longScore=(longRsi?28:0)+(longMacd?24:0)+(sellFade?15:0)+(lowerWick>=.30?12:0)+(bullishClose?12:0)+(r<35?5:0);
 if(longScore>=60&&longRsi&&longMacd&&longPrice){
  out.push({name:"DİP MOMENTUM DÖNÜŞÜ · LONG ADAYI",direction:"YUKARI",confidence:Math.min(88,longScore),timeframe:"15M",confirmation:"RSI YAVAŞLAMA + MACD HİSTOGRAM TOPARLANMASI",points:[{i:n-4,p:+rows.at(-4)[3],label:"Satış baskısı"},{i:n-1,p:lo,label:"Son dip"},{i:n-1,p:price,label:"Yukarı kapanış"}],detail:"RSI düşüşü yavaşlıyor ve yukarı kıvrılıyor; MACD histogramı negatif bölgede toparlanıyor; satış hacmi zayıflıyor.",entry:fmt(price),stopLoss:fmt(lo-atr*.35),trigger:fmt(hi),price:fmt(price),setupType:"MOMENTUM_TURN"});
 }
 const shortRsi=r<r1&&r1<=r3&&r3>52&&r3-r>=1.8;
 const shortMacd=h<h1&&h1<=h3&&h>0;
 const shortPrice=price<o&&(bearishClose||upperWick>=.30);
 const shortScore=(shortRsi?28:0)+(shortMacd?24:0)+(buyFade?15:0)+(upperWick>=.30?12:0)+(bearishClose?12:0)+(r>65?5:0);
 if(shortScore>=60&&shortRsi&&shortMacd&&shortPrice){
  out.push({name:"TEPE MOMENTUM DÖNÜŞÜ · SHORT ADAYI",direction:"AŞAĞI",confidence:Math.min(88,shortScore),timeframe:"15M",confirmation:"RSI YAVAŞLAMA + MACD HİSTOGRAM ZAYIFLAMASI",points:[{i:n-4,p:+rows.at(-4)[2],label:"Alış baskısı"},{i:n-1,p:hi,label:"Son tepe"},{i:n-1,p:price,label:"Aşağı kapanış"}],detail:"RSI yükselişi yavaşlıyor ve aşağı kıvrılıyor; MACD histogramı pozitif bölgede zayıflıyor; alış hacmi azalıyor.",entry:fmt(price),stopLoss:fmt(hi+atr*.35),trigger:fmt(lo),price:fmt(price),setupType:"MOMENTUM_TURN"});
 }
 return out;
}


function almazovTf(rows){
  if(!Array.isArray(rows)||rows.length<20)return {trend:"UNKNOWN",high:null,low:null,bos:null,choch:false,sweepHigh:false,sweepLow:false};
  const highs=[],lows=[];
  // Confirmed pivots only: two closed candles on both sides.
  for(let i=2;i<rows.length-2;i++){
    const h=+rows[i][2],l=+rows[i][3];
    if(h>=+rows[i-1][2]&&h>=+rows[i-2][2]&&h>+rows[i+1][2]&&h>+rows[i+2][2])highs.push({p:h,i});
    if(l<=+rows[i-1][3]&&l<=+rows[i-2][3]&&l<+rows[i+1][3]&&l<+rows[i+2][3])lows.push({p:l,i});
  }
  const last=rows.at(-1),prev=rows.at(-2),close=+last[4],high=+last[2],low=+last[3];
  const h=highs.at(-1),l=lows.at(-1),h0=highs.at(-2),l0=lows.at(-2);
  let trend="RANGE";
  if(h&&l&&h0&&l0){
    const hh=h.p>h0.p,hl=l.p>l0.p,lh=h.p<h0.p,ll=l.p<l0.p;
    if(hh&&hl)trend="BULLISH";
    else if(lh&&ll)trend="BEARISH";
  }
  const sweepHigh=!!h&&high>h.p&&close<h.p;
  const sweepLow=!!l&&low<l.p&&close>l.p;
  const bosUp=!!h&&close>h.p&&+prev[4]<=h.p;
  const bosDown=!!l&&close<l.p&&+prev[4]>=l.p;
  const bos=bosUp?"BULLISH":bosDown?"BEARISH":null;
  const choch=!!bos&&((bos==="BULLISH"&&trend==="BEARISH")||(bos==="BEARISH"&&trend==="BULLISH"));
  return {trend,high:h?.p??null,low:l?.p??null,bos,choch,sweepHigh,sweepLow,
    highIndex:h?.i??null,lowIndex:l?.i??null,close,barTime:+last[0]};
}
function buildAlmazovSignal(rows4,rows1,rows15,price,atrValue){
  const t4=almazovTf(rows4),t1=almazovTf(rows1),t15=almazovTf(rows15);
  const atr=atrValue||price*.01;
  // Reversal hunter: require a genuine 15M CHoCH against an established 4H+1H trend.
  // LONG catches a confirmed bearish-to-bullish structure turn; SHORT catches bullish-to-bearish.
  const longContext=t4.trend==="BEARISH"&&t1.trend==="BEARISH";
  const shortContext=t4.trend==="BULLISH"&&t1.trend==="BULLISH";
  const longTrigger=t15.bos==="BULLISH"&&t15.choch;
  const shortTrigger=t15.bos==="BEARISH"&&t15.choch;
  let side=null,reason=[];
  if(longTrigger&&longContext){side="LONG";reason.push("15M yukarı BOS + CHoCH","4H düşüş yapısı","1H düşüş yapısı: dip dönüşü");}
  else if(shortTrigger&&shortContext){side="SHORT";reason.push("15M aşağı BOS + CHoCH","4H yükseliş yapısı","1H yükseliş yapısı: tepe dönüşü");}
  const confirmed=!!side;
  const risk=Math.max(atr*1.2,price*.001);
  const stop=side==="LONG"?Math.min(t15.low??price-risk,price-risk*.35):side==="SHORT"?Math.max(t15.high??price+risk,price+risk*.35):null;
  const actualRisk=side?Math.max(Math.abs(price-stop),atr*.6):null;
  const targets=side?[1.5,2,3].map(r=>fmt(side==="LONG"?price+actualRisk*r:price-actualRisk*r)):[];
  return {
    trend4h:t4.trend,trend1h:t1.trend,trend15m:t15.trend,
    bos15m:t15.bos,choch15m:t15.choch,sweepHigh15m:t15.sweepHigh,sweepLow15m:t15.sweepLow,
    status:!side?"BEKLE":confirmed?"ONAYLI":"ADAY",side,confirmed,
    entry:side?fmt(price):null,stopLoss:side?fmt(stop):null,tp1:targets[0]??null,tp2:targets[1]??null,tp3:targets[2]??null,
    confidence:side?85:0,reason:reason.join(" · "),
    candleTime:t15.barTime
  };
}

async function analyze(id,t,oiMap,btcShock){
  const [h4,h1,m15,d1,fundingRows]=await Promise.all([candles(id,"4H"),candles(id,"1H"),candles(id,"15m"),candles(id,"1D"),okx("/api/v5/public/funding-rate?instId="+encodeURIComponent(id)).catch(()=>[])]);
  const c=m15.c,v=m15.v,price=+t.last, e20=EMA(c,20),e50=EMA(c,50),e200=EMA(c,100);
  const e4=EMA(h4.c,20),e4slow=EMA(h4.c,50),e1=EMA(h1.c,20),e1slow=EMA(h1.c,50);
  const trend4=h4.c.at(-1)>e4&&e4>e4slow?"YÜKSELİŞ":h4.c.at(-1)<e4&&e4<e4slow?"DÜŞÜŞ":"KARMA";
  const trend1=h1.c.at(-1)>e1&&e1>e1slow?"YÜKSELİŞ":h1.c.at(-1)<e1&&e1<e1slow?"DÜŞÜŞ":"KARMA";
  const dEma200=EMA(d1.c,200),trend1d=dEma200==null?"VERİ YETERSİZ":d1.c.at(-1)>dEma200?"YÜKSELİŞ":d1.c.at(-1)<dEma200?"DÜŞÜŞ":"KARMA";
  const oi=oiMap.get(id)||null,openInterestChangePct=oi&&oi.prev>0?(oi.current-oi.prev)/oi.prev*100:null;
  const fundingRate=fundingRows?.[0]?.fundingRate==null?null:+fundingRows[0].fundingRate;
  const btcGuard=!!btcShock&&btcShock.dropPct<=-2;
  const lastCandle=m15.rows.at(-1),lastCandleTs=+lastCandle[0],closedCandle=lastCandle[8]==="1";
  const st=structure(m15.rows),rsi=RSI(c),atr=ATR(m15.rows),macd=MACD(c),adxVal=adx(m15.rows);
  const sr4=findSRZones(h4.rows,price,ATR(h4.rows)),sr1=findSRZones(h1.rows,price,ATR(h1.rows));
  const mergedZones=(kind)=>{const a=sr4[kind],b=sr1[kind],all=[...a.map(z=>({...z,tf:"4H"})),...b.map(z=>({...z,tf:"1H"}))];return all.map(z=>{const match=all.find(q=>q!==z&&Math.abs(q.price-z.price)<=Math.max(atr||price*.003,price*.001)*.45);return {...z,strength:Math.min(100,z.strength+(match?20:0)),timeframes:match?[...new Set([z.tf,match.tf])].join("+"):z.tf}}).sort((x,y)=>Math.abs(x.price-price)-Math.abs(y.price-price));};
  const supportZones=mergedZones("supports"),resistanceZones=mergedZones("resistances");
  const h4Patterns=detectPatterns(h4.rows,"4H"),h1Patterns=detectPatterns(h1.rows,"1H"),m15Patterns=detectPatterns(m15.rows,"15M");
  // Multi-timeframe automatic chart-pattern scanner; candidates are not trade confirmations.
  const autoPatterns=[...h4Patterns,...h1Patterns,...m15Patterns].filter(p=>p.confidence>=60)
    .map(p=>({...p,confirmed:false,source:"AUTO_GEOMETRIC_PATTERN"})).sort((a,b)=>b.confidence-a.confidence);
  const patternGroups=new Map();
  for(const p of autoPatterns){const key=p.name+"|"+p.direction;const g=patternGroups.get(key)||[];g.push(p.timeframe);patternGroups.set(key,g);}
  const patternConfluence=[...patternGroups.entries()].filter(([,tfs])=>new Set(tfs).size>=2).map(([key,tfs])=>({key,timeframes:[...new Set(tfs)]}));
  const patternSummary=autoPatterns.slice(0,3).map(p=>p.name+" ("+p.timeframe+")").join(" · ")||"Net formasyon yok";
  const patternContinuations=m15Patterns.filter(p=>{
    if(p.confidence<60)return false;
    const up=p.direction==="YUKARI"||p.direction.startsWith("YUKARI ");
    const down=p.direction==="AŞAĞI"||p.direction.startsWith("AŞAĞI ");
    if(!up&&!down)return false;
    const trendOk=up?(trend4==="YÜKSELİŞ"&&trend1==="YÜKSELİŞ"):(trend4==="DÜŞÜŞ"&&trend1==="DÜŞÜŞ");
    const confirms=(list)=>list.some(q=>{
      const qUp=q.direction==="YUKARI"||q.direction.startsWith("YUKARI ");
      const qDown=q.direction==="AŞAĞI"||q.direction.startsWith("AŞAĞI ");
      return (up&&qUp)||(down&&qDown);
    });
    const h4Confirmed=confirms(h4Patterns),h1Confirmed=confirms(h1Patterns);
    return trendOk&&h4Confirmed&&h1Confirmed;
  }).map(p=>({...p,confirmation:"4H + 1H ONAYLI",target:fmt(p.direction.startsWith("YUKARI")?price+(price-(Math.min(...m15.rows.slice(-40).map(x=>+x[3])))):price-(Math.max(...m15.rows.slice(-40).map(x=>+x[2]))-price))}));
  const bestSupport=supportZones[0]||null,bestResistance=resistanceZones[0]||null;
  const almazov=buildAlmazovSignal(h4.rows,h1.rows,m15.rows,price,atr);
  const reversalPatterns=detectExtremeReversals(m15.rows,c,v,atr,trend1,trend4,bestSupport?.price,bestResistance?.price);
  const momentumTurns=detectMomentumTurns(m15.rows,c,v,atr);
  const patterns=[...momentumTurns,...reversalPatterns,...patternContinuations];
  const rawReversals=[
    ...buildSwingReversal(m15.rows,m15.c,m15.v,"15M",atr,bestSupport?.price,bestResistance?.price),
    ...buildSwingReversal(h1.rows,h1.c,h1.v,"1H",ATR(h1.rows),bestSupport?.price,bestResistance?.price),
    ...buildSwingReversal(h4.rows,h4.c,h4.v,"4H",ATR(h4.rows),bestSupport?.price,bestResistance?.price)
  ];
  const reversalSignals=["SHORT","LONG"].flatMap(side=>{
    const group=rawReversals.filter(p=>p.side===side);
    if(!group.length)return [];
    const byTf=tf=>group.find(p=>p.timeframe===tf);
    const p15=byTf("15M"),p1=byTf("1H"),p4=byTf("4H");
    const weighted=[{p:p15,w:.60},{p:p1,w:.25},{p:p4,w:.15}].filter(x=>x.p);
    const baseScore=weighted.reduce((sum,x)=>sum+x.p.confidence*x.w,0)/weighted.reduce((sum,x)=>sum+x.w,0);
    const contextBonus=(side==="SHORT"?(trend4==="DÜŞÜŞ"?6:trend4==="YÜKSELİŞ"?-4:0)+(trend1==="DÜŞÜŞ"?4:trend1==="YÜKSELİŞ"?-2:0):(trend4==="YÜKSELİŞ"?6:trend4==="DÜŞÜŞ"?-4:0)+(trend1==="YÜKSELİŞ"?4:trend1==="DÜŞÜŞ"?-2:0));
    const score=Math.max(0,Math.min(95,Math.round(baseScore+contextBonus)));
    const confirm15=!!p15&&reversalStructureBreak(m15.rows,side);
    const confirm1=!!p1&&reversalStructureBreak(h1.rows,side);
    const confirmed=confirm15&&confirm1;
    const best=p15||p1||p4;
    return [{...best,confidence:score,stage:confirmed?"ONAYLI DÖNÜŞ":"ERKEN ADAY",confirmed,
      timeframe:"15M + 1H + 4H",trend1h:trend1,trend4h:trend4,
      detail:(best.detail||"")+(p1?" · 1H bağlamı mevcut":" · 1H yapı izleniyor")+(p4?" · 4H bağlamı mevcut":" · 4H ana trend izleniyor")+(confirmed?" · 15M ve 1H yapı kırılımı onaylandı":" · yapı kırılımı bekleniyor"),
      signalTime:new Date(lastCandleTs).toISOString(),side,symbol:id.replace("-USDT-SWAP","USDT")}];
  });
    const supportDistance=bestSupport?(price-bestSupport.price)/price*100:null,resistanceDistance=bestResistance?(bestResistance.price-price)/price*100:null;
  const nearSupport=supportDistance!=null&&supportDistance<=1.2,nearResistance=resistanceDistance!=null&&resistanceDistance<=1.2;
  const avgVol=SMA(v.slice(0,-1),20)||0,volRatio=avgVol?v.at(-1)/avgVol:0;
  const rsiPrevious=RSI(c.slice(0,-1),14),rsiChange=rsi!=null&&rsiPrevious!=null?rsi-rsiPrevious:null;
  const high24=Number(t.high24h),low24=Number(t.low24h),range24=high24-low24;
  const pricePosition24h=Number.isFinite(range24)&&range24>0?(price-low24)/range24*100:null;
  const bullish=c.at(-1)>m15.rows.at(-1)[1],bearish=!bullish;
  const emaBull=e20>e50&&c.at(-1)>e20,emaBear=e20<e50&&c.at(-1)<e20;
  const macdBull=!!macd&&macd.histogram>0&&macd.histogram>=macd.prev;
  const macdBear=!!macd&&macd.histogram<0&&macd.histogram<=macd.prev;
  const volumeConfirmed=volRatio>=1.30;
  const longBreak=st.breakoutUp&&volumeConfirmed&&bullish;
  const shortBreak=st.breakoutDown&&volumeConfirmed&&bearish;
  const longRetest=st.retestUp&&volRatio>=0.9;
  const shortRetest=st.retestDown&&volRatio>=0.9;
  let long=0,short=0,whyLong=[],whyShort=[];
  const add=(cond,pts,side,reason)=>{if(cond){if(side==="L"){long+=pts;whyLong.push(reason)}else{short+=pts;whyShort.push(reason)}}};
  add(trend4==="YÜKSELİŞ",20,"L","4H yükseliş trendi");add(trend4==="DÜŞÜŞ",20,"S","4H düşüş trendi");
  add(trend1==="YÜKSELİŞ",15,"L","1H yükseliş trendi");add(trend1==="DÜŞÜŞ",15,"S","1H düşüş trendi");
  add(emaBull,10,"L","15M EMA20/50 pozitif");add(emaBear,10,"S","15M EMA20/50 negatif");
  add(macdBull,10,"L","MACD histogram güçleniyor");add(macdBear,10,"S","MACD histogram zayıflıyor");
  add(longBreak,20,"L","Hacimli yukarı kırılım");add(shortBreak,20,"S","Hacimli aşağı kırılım");
  add(longRetest,12,"L","Yukarı kırılım bölgesine retest");add(shortRetest,12,"S","Aşağı kırılım bölgesine retest");
  add(volRatio>=1.5,8,bullish?"L":"S","Hacim ortalamanın üzerinde");
  add(rsi>=52&&rsi<=70,7,"L","RSI pozitif bölgede");add(rsi<=48&&rsi>=30,7,"S","RSI negatif bölgede");
  add(adxVal>=20,5,long>=short?"L":"S","ADX trend gücü teyidi");
  add(qqeProxy(c)==="AL",4,"L","RSI momentum yukarı");add(qqeProxy(c)==="SAT",4,"S","RSI momentum aşağı");
  // Penalize late/chasing entries and weak liquidity.
  if(rsi>75)long-=15;if(rsi<25)short-=15;
  if(nearResistance)long-=25;if(nearSupport)short-=25;
  const dir=long>=short?"LONG":"SHORT",raw=Math.max(long,short),other=Math.min(long,short);
  const score=Math.max(0,Math.min(100,Math.round(raw-other*0.35)));
  const aligned=dir==="LONG"?trend4==="YÜKSELİŞ"&&trend1==="YÜKSELİŞ"&&trend1d==="YÜKSELİŞ":trend4==="DÜŞÜŞ"&&trend1==="DÜŞÜŞ"&&trend1d==="DÜŞÜŞ";
  const retestPrice=dir==="LONG"?st.high:st.low;
  const event=dir==="LONG"?(longBreak?"KIRILIM ↑":longRetest?"RETEST ↑":"KIRILIM BEKLENİYOR · RETEST: "+fmt(retestPrice)):(shortBreak?"KIRILIM ↓":shortRetest?"RETEST ↓":"KIRILIM BEKLENİYOR · RETEST: "+fmt(retestPrice));
  // Stop: LONG için son teyitli dip altı, SHORT için son teyitli tepe üstü.
  // Hedefler: gerçek geçmiş pivot destek/dirençlerinden seçilir; her hedef en az belirtilen R/R oranını sağlamalı.
  const entry=price;
  const swingRows=m15.rows.slice(-31,-1);
  const swingLow=Math.min(...swingRows.map(x=>+x[3]));
  const swingHigh=Math.max(...swingRows.map(x=>+x[2]));
  const buffer=atr?atr*0.15:price*0.001;
  let stop=dir==="LONG"?swingLow-buffer:swingHigh+buffer;
  // Anormal derecede uzak/yakın swing seviyelerinde ATR tabanlı güvenli geri dönüş.
  let risk=Math.abs(entry-stop);
  if(!Number.isFinite(risk)||risk<=price*0.0005||risk>price*0.08){
    risk=atr?Math.max(atr*1.2,price*0.001):price*0.003;
    stop=dir==="LONG"?entry-risk:entry+risk;
  }
  const rrTarget=(multiple)=>dir==="LONG"?entry+risk*multiple:entry-risk*multiple;
  // Son 120 mumdaki yerel pivotları bul: LONG hedefleri direnç, SHORT hedefleri destek.
  const pivotTargets=[];
  for(let i=2;i<m15.rows.length-2;i++){
    const row=m15.rows[i],hi=+row[2],lo=+row[3];
    if(dir==="LONG"&&hi>entry&&hi>=+m15.rows[i-1][2]&&hi>=+m15.rows[i-2][2]&&hi>=+m15.rows[i+1][2]&&hi>=+m15.rows[i+2][2])pivotTargets.push(hi);
    if(dir==="SHORT"&&lo<entry&&lo<=+m15.rows[i-1][3]&&lo<=+m15.rows[i-2][3]&&lo<=+m15.rows[i+1][3]&&lo<=+m15.rows[i+2][3])pivotTargets.push(lo);
  }
  const orderedPivots=[...new Set(pivotTargets.map(x=>Number(x.toPrecision(10))))].sort((a,b)=>dir==="LONG"?a-b:b-a);
  const pickTarget=(minRR,previous)=>{
    const floorRR=previous?Math.max(minRR,Math.abs(previous-entry)/risk+0.1):minRR;
    const candidate=orderedPivots.find(x=>{
      const rr=Math.abs(x-entry)/risk;
      return rr>=floorRR&&(!previous||(dir==="LONG"?x>previous:x<previous));
    });
    return candidate??rrTarget(floorRR);
  };
  const tp1=pickTarget(1.5,null);
  const tp2=pickTarget(2,tp1);
  const tp3=pickTarget(2.5,tp2);
  const riskReward=Number((Math.abs(tp1-entry)/risk).toFixed(2));
  // TP hedeflerini daima sıralı tut; pivot hedefi önceki hedefin gerisinde kalamaz.
  const rr1=Math.abs(tp1-entry)/risk, rr2=Math.abs(tp2-entry)/risk, rr3=Math.abs(tp3-entry)/risk;
  const reasonList=dir==="LONG"?whyLong:whyShort;
  const candleConfirmed=closedCandle&&(dir==="LONG"?bullish&&st.body>=0.35:bearish&&st.body>=0.35);
  const oiConfirmed=openInterestChangePct==null||Math.abs(openInterestChangePct)>=0.15;
  const btcBlocked=dir==="LONG"&&btcGuard;
  const dataFresh=Date.now()-lastCandleTs<30*60*1000;
  const confirmedRetest=(dir==="LONG"?longRetest:shortRetest)&&aligned&&candleConfirmed&&volumeConfirmed&&oiConfirmed&&!btcBlocked&&dataFresh&&riskReward>=1.5;
  const trappedRange=!st.breakoutUp&&!st.breakoutDown&&!st.retestUp&&!st.retestDown;
  const blockedByWall=(dir==="LONG"&&nearResistance)||(dir==="SHORT"&&nearSupport);
  const signal=score>=70&&aligned&&confirmedRetest?"GÜÇLÜ "+dir:score>=45&&!trappedRange&&!blockedByWall?dir:"TAKİP";
  return {
    symbol:id.replace("-USDT-SWAP","USDT"),direction:signal,side:dir,score,confidence:score,
    almazov,
    price:fmt(price),entry:fmt(entry),stopLoss:fmt(stop),tp1:fmt(tp1),tp2:fmt(tp2),tp3:fmt(tp3),riskReward,
    change24h:fmt(+t.last/+t.open24h*100-100),rsi:fmt(rsi),rsiPrevious:fmt(rsiPrevious),rsiChange:fmt(rsiChange),pricePosition24h:fmt(pricePosition24h),high24h:fmt(high24),low24h:fmt(low24),volumeRatio:fmt(volRatio),
    trend4h:trend4,trend1h:trend1,trend1d,ema200Daily:fmt(dEma200),macd:macdBull?"POZİTİF":macdBear?"NEGATİF":"NÖTR",
    macdHistogram:fmt(macd?.histogram),adx:fmt(adxVal),qqe:qqeProxy(c),
    structure:dir==="LONG"?(st.breakoutUp?"BOS ↑":st.retestUp?"RETEST ↑":"YATAY"):(st.breakoutDown?"BOS ↓":st.retestDown?"RETEST ↓":"YATAY"),
    marketEvent:event,retestPrice:fmt(retestPrice),support:fmt(st.low),resistance:fmt(st.high),atr:fmt(atr),
    quoteVolume:fmt(+t.volCcy24h||0),volumeConfirmed,openInterest:oi?fmt(oi.current):null,openInterestChangePct:fmt(openInterestChangePct),fundingRate:fmt(fundingRate),btcGuard,btcDropPct:btcShock?.dropPct??null,candleConfirmed,closedCandle,signalCandleTs:lastCandleTs,marketDataAt:new Date().toISOString(),cooldownBars:4,reasons:reasonList.slice(0,6),
    supportZone:bestSupport?{price:fmt(bestSupport.price),touches:bestSupport.touches,strength:bestSupport.strength,timeframes:bestSupport.timeframes,distancePct:fmt(supportDistance)}:null,
    patterns,
    reversalSignals,
    resistanceZone:bestResistance?{price:fmt(bestResistance.price),touches:bestResistance.touches,strength:bestResistance.strength,timeframes:bestResistance.timeframes,distancePct:fmt(resistanceDistance)}:null,
    utBot:emaBull?"AL":emaBear?"SAT":"NÖTR",
    setupValid:signal.startsWith("GÜÇLÜ")&&aligned&&confirmedRetest&&riskReward>=1.5,confirmedRetest,confirmationStatus:confirmedRetest?"4H + 1H + 1G / HACİM / KAPANIŞ / RİSK ONAYLI":"KOŞULLAR BEKLENİYOR",confidence10:Number((score/10).toFixed(1)),dataFresh
  };
}
export default async function handler(req,res){
  res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type");res.setHeader("Cache-Control","no-store");
  if(req.method==="OPTIONS")return res.status(204).end();
  if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
  try{
    const [instruments,tickers,btc15]=await Promise.all([okx("/api/v5/public/instruments?instType=SWAP"),okx("/api/v5/market/tickers?instType=SWAP"),candles("BTC-USDT-SWAP","15m")]);
    const oiMap=new Map();
    const btcNow=btc15.c.at(-1),btcPrev=btc15.c.at(-3),btcShock={dropPct:btcPrev?(btcNow-btcPrev)/btcPrev*100:0};
    const live=new Set(instruments.filter(x=>x.state==="live"&&x.ctType==="linear"&&x.settleCcy==="USDT"&&x.instId.endsWith("-USDT-SWAP")).map(x=>x.instId));
    // Popular watchlist: scan only widely followed, liquid coins that have a live OKX USDT perpetual.
    // The list intentionally excludes stablecoins; unavailable contracts are skipped automatically.
    const popularSymbols = new Set((
      "BTC ETH BNB XRP SOL DOGE ADA AVAX LINK DOT LTC BCH UNI AAVE ETC FIL NEAR ATOM OP ARB SUI SEI TIA INJ FET RENDER TAO HBAR XLM TRX TON ICP APT WLD PEPE SHIB BONK WIF FLOKI ORDI JUP PYTH ENA ONDO PENDLE LDO MKR CRV GRT SAND MANA AXS GALA IMX STX KAS RUNE ALGO VET EOS XTZ ZEC XMR DASH DYDX GMX JTO JASMY QNT EGLD THETA COMP SNX ZRO STRK BLUR CORE ROSE MINA KAVA CAKE CHZ IOTA ZIL 1INCH BAT ENS MASK GMT LRC CFX AR FTM"
    ).split(" ").map(x=>x+"-USDT-SWAP"));
    const universe=tickers.filter(x=>live.has(x.instId)&&popularSymbols.has(x.instId)&&+x.last>0)
      .sort((a,b)=>(+b.volCcy24h||0)-(+a.volCcy24h||0));
    const requested=(String(req.query?.active||"").split(",").map(x=>x.trim().toUpperCase()).filter(x=>/^[A-Z0-9]{2,24}USDT$/.test(x)).slice(0,25));
    const tickerBySymbol=new Map(tickers.map(t=>[t.instId.replace("-USDT-SWAP","USDT"),t]));
    const included=new Set(universe.map(t=>t.instId));
    for(const symbol of requested){const inst=symbol.replace(/USDT$/,"-USDT-SWAP");const t=tickerBySymbol.get(symbol);if(live.has(inst)&&t&&+t.last>0&&!included.has(inst)){universe.push(t);included.add(inst)}}
    const batchSize=Math.max(1,Math.min(10,Number(req.query?.batchSize)||10));
    const offset=Math.max(0,Math.min(universe.length,Number(req.query?.offset)||0));
    const selected=universe.slice(offset,offset+batchSize);
    const results=[],errors=[];
    // Small bounded batches avoid serverless timeouts and OKX rate-limit bursts.
    for(let i=0;i<selected.length;i+=8){
      const batch=await Promise.all(selected.slice(i,i+8).map(async t=>{try{return await analyze(t.instId,t,oiMap,btcShock)}catch(e){errors.push({symbol:t.instId,error:e.message});return null}}));
      results.push(...batch.filter(Boolean));
    }
    results.sort((a,b)=>b.score-a.score);
    const strong=results.filter(x=>x.setupValid);
    const nextOffset=offset+selected.length;
    return res.status(200).json({
      ok:results.length>0,source:"OKX Popular 50-100 USDT Linear Perpetual",exchange:"OKX",
      scanned:selected.length,universeTotal:universe.length,batchSize,offset,nextOffset,done:nextOffset>=universe.length,activeIncluded:requested.length,analyzed:results.length,failed:errors.length,
      results,
      patternRadar:results.flatMap(x=>(x.autoPatterns||[]).map(p=>({...p,symbol:x.symbol,side:x.side,score:x.score,confluence:(x.patternConfluence||[]).some(c=>c.key===p.name+"|"+p.direction)}))),
      reversalRadar:results.flatMap(x=>(x.reversalSignals||[]).map(p=>({...p,score:x.score,price:x.price}))).sort((a,b)=>b.confidence-a.confidence),
      hunterSignals:results.filter(x=>x.almazov?.confirmed&&x.almazov.confidence>=85).map(x=>({symbol:x.symbol,side:x.almazov.side,status:"ONAYLI",confidence:x.almazov.confidence,entry:x.almazov.entry,stopLoss:x.almazov.stopLoss,tp1:x.almazov.tp1,tp2:x.almazov.tp2,tp3:x.almazov.tp3,reason:x.almazov.reason,trend4h:x.almazov.trend4h,trend1h:x.almazov.trend1h,candleTime:x.almazov.candleTime,price:x.price})),
      btcShock,filters:{dailyEma:200,volumeRatioMin:1.3,minRiskReward:1.5,cooldownBars:4,closedCandlesOnly:true,reversalTimeframes:["15M","1H","4H"],reversalMode:"CONFIRMED_15M_CHOCH_AGAINST_4H_1H",minHunterConfidence:85,universe:"POPULAR_LIVE_USDT_LINEAR_SWAPS"},
      updatedAt:new Date().toISOString(),errors:errors.slice(0,10),
      note:"Popüler coin listesindeki, OKX üzerinde aktif USDT perpetual sözleşmesi bulunan pariteler küçük partilerle taranır. Tepe/dip adayları 15M giriş, 1H yapı ve 4H bağlamıyla değerlendirilir. Skor olasılık garantisi değildir."
    });
  }catch(e){return res.status(502).json({ok:false,source:"OKX public market API",error:e.message||"OKX bağlantı hatası"});}
}