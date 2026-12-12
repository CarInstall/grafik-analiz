let klinesQueue=Promise.resolve();
const klinesCache=new Map();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fetchOkxCandles(url){
 const key=url,old=klinesCache.get(key);if(old&&Date.now()-old.time<8000)return old.json;
 const task=klinesQueue.then(async()=>{
  const cached=klinesCache.get(key);if(cached&&Date.now()-cached.time<8000)return cached.json;
  let last;
  for(let attempt=0;attempt<5;attempt++){
   if(attempt)await wait(700*Math.pow(2,attempt-1)+Math.floor(Math.random()*250));else await wait(180);
   const r=await fetch(url,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(15000)});
   const body=await r.text();
   if(r.status===429||r.status===418){last=new Error("OKX HTTP "+r.status+" — tekrar deneniyor");continue;}
   if(!r.ok)throw new Error("OKX HTTP "+r.status);
   let json;try{json=JSON.parse(body)}catch{throw new Error("OKX geçersiz yanıt döndürdü");}
   if(json.code!=="0")throw new Error("OKX "+json.code+": "+json.msg);
   klinesCache.set(key,{time:Date.now(),json});return json;
  }
  throw last||new Error("OKX mum verisi alınamadı");
 });
 klinesQueue=task.catch(()=>{});return task;
}
export default async function handler(req,res){
  res.setHeader("Access-Control-Allow-Origin","*");
  res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers","Content-Type");
  res.setHeader("Cache-Control","no-store");
  if(req.method==="OPTIONS")return res.status(204).end();
  if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
  const symbol=String(req.query?.symbol||"").toUpperCase();
  const bar=String(req.query?.bar||"15m");
  const allowedBars=new Set(["1m","5m","15m","30m","1H","2H","4H","6H","12H","1D","1W"]);
  if(!/^[A-Z0-9]{2,24}-USDT-SWAP$/.test(symbol))return res.status(400).json({ok:false,error:"Geçersiz OKX USDT perpetual paritesi"});
  if(!allowedBars.has(bar))return res.status(400).json({ok:false,error:"Desteklenmeyen zaman dilimi"});
  try{
    const url="https://www.okx.com/api/v5/market/candles?instId="+encodeURIComponent(symbol)+"&bar="+encodeURIComponent(bar)+"&limit=120";
    const json=await fetchOkxCandles(url);
    const data=(json.data||[]).slice().reverse().filter(row=>row[8]==="1");
    return res.status(200).json({ok:true,exchange:"OKX",symbol,bar,data,updatedAt:new Date().toISOString()});
  }catch(e){return res.status(502).json({ok:false,error:e.message||"OKX bağlantı hatası"});}
}