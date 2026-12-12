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
    const upstream=await fetch(url,{headers:{Accept:"application/json"}});
    const body=await upstream.text();
    if(!upstream.ok)return res.status(502).json({ok:false,error:"OKX HTTP "+upstream.status});
    let json;try{json=JSON.parse(body)}catch{return res.status(502).json({ok:false,error:"OKX geçersiz yanıt döndürdü"});}
    if(json.code!=="0")return res.status(502).json({ok:false,error:"OKX "+json.code+": "+json.msg});
    const data=(json.data||[]).slice().reverse().filter(row=>row[8]==="1");
    return res.status(200).json({ok:true,exchange:"OKX",symbol,bar,data,updatedAt:new Date().toISOString()});
  }catch(e){return res.status(502).json({ok:false,error:e.message||"OKX bağlantı hatası"});}
}