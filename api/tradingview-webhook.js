export default async function handler(req,res){
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  if(req.method!=="POST")return res.status(405).json({ok:false,error:"POST required"});
  const secret=String(process.env.TV_WEBHOOK_SECRET||"").trim();
  if(!secret)return res.status(503).json({ok:false,error:"TV_WEBHOOK_SECRET is not configured"});
  const supplied=String(req.headers["x-tv-secret"]||req.query?.key||"").trim();
  if(supplied.length!==secret.length||!cryptoSafeEqual(supplied,secret))return res.status(401).json({ok:false,error:"Unauthorized",diagnostic:{savedSecretLength:secret.length,receivedSecretLength:supplied.length,headerReceived:Boolean(req.headers["x-tv-secret"])}});
  const token=process.env.TELEGRAM_BOT_TOKEN,chat=process.env.TELEGRAM_CHAT_ID;
  if(!token||!chat)return res.status(503).json({ok:false,error:"Telegram secrets are not configured"});
  try{
    let p=req.body;
    if(typeof p==="string")p=JSON.parse(p);
    if(!p||typeof p!=="object")return res.status(400).json({ok:false,error:"Invalid JSON"});
    const symbol=String(p.symbol||"").toUpperCase().replace(/^BINANCE:/,"").replace(/\\.P$/,"");
    const side=String(p.side||"").toUpperCase();
    const price=Number(p.price),entry=Number(p.entry||price),stop=Number(p.stop),tp1=Number(p.tp1),tp2=Number(p.tp2),tp3=Number(p.tp3);
    if(!/^[A-Z0-9]{2,30}USDT$/.test(symbol)||!["LONG","SHORT"].includes(side)||![price,entry,stop,tp1,tp2,tp3].every(Number.isFinite)||![price,entry,stop,tp1,tp2,tp3].every(x=>x>0))return res.status(400).json({ok:false,error:"Invalid signal fields"});
    const tf=String(p.timeframe||"15");
    const pattern=String(p.pattern||"Dönüş teyidi").slice(0,100);
    const score=Math.max(0,Math.min(100,Number(p.score)||0));
    const escape=s=>String(s).replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));
    const textMsg=[
      (side==="LONG"?"🟢":"🔴")+" <b>"+escape(symbol)+" · "+side+"</b>",
      "📍 Giriş: <code>"+entry+"</code>",
      "🛑 Stop: <code>"+stop+"</code>",
      "🎯 TP1: <code>"+tp1+"</code> · TP2: <code>"+tp2+"</code> · TP3: <code>"+tp3+"</code>",
      "📊 Fiyat: <code>"+price+"</code>",
      "⏱ Zaman: "+escape(tf)+" · "+escape(pattern),
      "Güven skoru: "+score+"/100",
      "<i>TradingView mum kapanışı sinyali · Otomatik emir gönderilmez.</i>"
    ].join("\n");
    const r=await fetch("https://api.telegram.org/bot"+token+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chat,text:textMsg,parse_mode:"HTML",disable_web_page_preview:true}),signal:AbortSignal.timeout(8000)});
    const j=await r.json();
    if(!r.ok||!j.ok)return res.status(502).json({ok:false,error:"Telegram delivery failed",telegramStatus:r.status,telegramErrorCode:j.error_code||null,telegramDescription:String(j.description||"Unknown Telegram API error").slice(0,300)});
    return res.status(200).json({ok:true,delivered:true,symbol,side});
  }catch(e){return res.status(400).json({ok:false,error:e.message||"Bad request"});}
}
function cryptoSafeEqual(a,b){let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
