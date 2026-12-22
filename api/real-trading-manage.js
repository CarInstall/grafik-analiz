"use strict";
const crypto=require("crypto");
const {manageTrade}=require("../real-trading/position-manager");
function safeEqual(a,b){const x=Buffer.from(String(a||"")),y=Buffer.from(String(b||""));return x.length===y.length&&crypto.timingSafeEqual(x,y);}
module.exports=async function handler(req,res){
 res.setHeader("Cache-Control","no-store");
 if(req.method!=="POST"){res.setHeader("Allow","POST");return res.status(405).json({ok:false,error:"POST_REQUIRED"});}
 const secret=process.env.REAL_TRADING_API_SECRET,auth=req.headers.authorization||"",supplied=auth.startsWith("Bearer ")?auth.slice(7):"";
 if(!secret||!safeEqual(supplied,secret))return res.status(401).json({ok:false,error:"UNAUTHORIZED"});
 try{return res.status(200).json(await manageTrade(req.body?.trade));}
 catch(error){return res.status(409).json({ok:false,error:String(error.code||error.message||"POSITION_MANAGEMENT_FAILED"),manualReconciliationRequired:true});}
};
