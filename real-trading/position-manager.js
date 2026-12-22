"use strict";
const crypto=require("crypto");
const client=require("./binance-client");
const TERMINAL=new Set(["CANCELED","CANCELLED","EXPIRED","FINISHED"]);
const validId=v=>Number.isInteger(Number(v))&&Number(v)>0;

function validateTrade(t){
 if(!t||!/^[A-Z0-9]{3,30}$/.test(t.symbol||""))throw new Error("INVALID_TRADE");
 if(!["LONG","SHORT"].includes(t.direction))throw new Error("INVALID_DIRECTION");
 if(!Number.isFinite(Number(t.averagePrice))||Number(t.averagePrice)<=0)throw new Error("INVALID_ENTRY_PRICE");
 if(!t.levels||!["stop","tp1","tp2","tp3"].every(k=>Number.isFinite(Number(t.levels[k]))&&Number(t.levels[k])>0))throw new Error("INVALID_TRADE_LEVELS");
 if(!Array.isArray(t.protectiveOrderIds)||t.protectiveOrderIds.length!==4||t.protectiveOrderIds.some(id=>!validId(id)))throw new Error("INVALID_PROTECTIVE_ORDER_IDS");
 if(new Set(t.protectiveOrderIds.map(Number)).size!==4)throw new Error("DUPLICATE_PROTECTIVE_ORDER_IDS");
}
function getStopUpdate(t,o){
 if(!["LONG","SHORT"].includes(t.direction))throw new Error("INVALID_DIRECTION");
 const entry=Number(t.averagePrice),tp1=Number(t.levels?.tp1),current=Number(o.stop?.triggerPrice),stage=Number(t.stopStage||0);
 if(![entry,tp1,current].every(v=>Number.isFinite(v)&&v>0))throw new Error("INVALID_STOP_PRICES");
 const f=o.takeProfits.map(x=>x.filled===true),desired=f[1]?2:f[0]?1:0;
 if(desired<=stage)return{update:false,stage,reason:"NO_NEW_TP_STAGE"};
 const target=desired===1?entry:tp1,protective=t.direction==="LONG"?current>=target:current<=target;
 if(protective)return{update:false,stage:desired,targetStop:target,reason:"EXISTING_STOP_ALREADY_MORE_PROTECTIVE"};
 return{update:true,stage:desired,oldStop:current,targetStop:target,reason:desired===1?"TP1_FILLED":"TP2_FILLED"};
}
async function inspectTrade(t,api=client){
 validateTrade(t);
 const positions=await api.getPositions();
 if(!Array.isArray(positions))throw new Error("BINANCE_POSITIONS_RESPONSE_INVALID");
 const p=positions.find(x=>x.symbol===t.symbol&&(!x.positionSide||x.positionSide==="BOTH"));
 const amount=Number(p?.positionAmt||0);
 if(!Number.isFinite(amount))throw new Error("POSITION_AMOUNT_INVALID");
 if(amount===0)return{ok:true,symbol:t.symbol,positionAmt:0,positionOpen:false,takeProfits:[],observedAt:new Date().toISOString()};
 if((t.direction==="LONG"&&amount<0)||(t.direction==="SHORT"&&amount>0))throw new Error("POSITION_DIRECTION_MISMATCH");
 const tpIds=Array.isArray(t.tpAlgoIds)?t.tpAlgoIds:t.protectiveOrderIds.slice(1);
 if(tpIds.length!==3||tpIds.some(id=>!validId(id)))throw new Error("INVALID_TP_ORDER_IDS");
 const stopId=Number(t.stopAlgoId||t.protectiveOrderIds[0]);
 if(!validId(stopId))throw new Error("INVALID_STOP_ORDER_ID");
 const [stop,tps]=await Promise.all([api.getAlgoOrder(stopId),Promise.all(tpIds.map(id=>api.getAlgoOrder(Number(id))))]);
 const takeProfits=[];
 for(let i=0;i<3;i++){
  const a=tps[i];let order=null,filled=false;
  if(["TRIGGERED","FINISHED"].includes(a.algoStatus)&&a.actualOrderId){
   order=await api.getOrder(t.symbol,Number(a.actualOrderId));
   filled=order.status==="FILLED"&&Number(order.executedQty)>0;
  }
  takeProfits.push({tp:i+1,algoId:Number(a.algoId),algoStatus:a.algoStatus,actualOrderId:a.actualOrderId||null,orderStatus:order?.status||null,executedQty:Number(order?.executedQty||0),filled});
 }
 if(!["NEW","CANCELED","CANCELLED","EXPIRED"].includes(stop.algoStatus))throw new Error("PROTECTIVE_STOP_NOT_ACTIVE:"+String(stop.algoStatus));
 return{ok:true,symbol:t.symbol,positionAmt:amount,positionOpen:true,stop:{algoId:Number(stop.algoId),status:stop.algoStatus,triggerPrice:Number(stop.triggerPrice)},takeProfits,observedAt:new Date().toISOString()};
}
function roundStopPrice(price,tick,direction){
 if(!Number.isFinite(tick)||tick<=0)throw new Error("INVALID_PRICE_TICK_SIZE");
 const units=price/tick,n=direction==="LONG"?Math.ceil(units-1e-10):Math.floor(units+1e-10),d=Math.max(0,(String(tick).split(".")[1]||"").length);
 return Number((n*tick).toFixed(d));
}
function stopClientAlgoId(t,stage){
 const seed=String(t.tradeId||[t.symbol,t.direction,t.candleTime||t.averagePrice].join(":"));
 return"PM"+crypto.createHash("sha256").update(seed).digest("hex").slice(0,22)+"S"+stage;
}
function verifyStopOrder(o,t,price,side){
 return Boolean(o&&validId(o.algoId)&&o.algoType==="CONDITIONAL"&&o.symbol===t.symbol&&o.side===side&&o.positionSide==="BOTH"&&o.workingType==="MARK_PRICE"&&["STOP_MARKET","STOP"].includes(o.orderType)&&o.algoStatus==="NEW"&&String(o.closePosition)==="true"&&Math.abs(Number(o.triggerPrice)-price)<1e-10);
}
async function cancelAndVerify(id,api,symbol){
 if(!validId(id))throw new Error("INVALID_CANCEL_ALGO_ID");
 let a=await api.getAlgoOrder(Number(id));
 if(a.algoStatus==="NEW"){await api.cancelAlgoOrder(Number(id));a=await api.getAlgoOrder(Number(id));}
 if(["TRIGGERED","FINISHED"].includes(a.algoStatus)&&a.actualOrderId&&symbol){
  const childId=Number(a.actualOrderId);
  let child=await api.getOrder(symbol,childId);
  if(["NEW","PARTIALLY_FILLED"].includes(child.status)){
   await api.cancelOrder(symbol,childId);
   child=await api.getOrder(symbol,childId);
  }
  return ["FILLED","CANCELED","CANCELLED","EXPIRED","REJECTED"].includes(child.status);
 }
 return TERMINAL.has(a.algoStatus);
}
async function closeTradeCleanup(t,api){
 const openBefore=await api.getOpenAlgoOrders(t.symbol);
 if(!Array.isArray(openBefore))throw new Error("OPEN_ALGO_ORDERS_RESPONSE_INVALID");
 const managerIds=new Set([1,2].map(stage=>stopClientAlgoId(t,stage)));
 const ids=new Set([...t.protectiveOrderIds.map(Number),...(t.pendingStopCancelIds||[]).map(Number),Number(t.stopAlgoId||t.protectiveOrderIds[0]),...openBefore.filter(o=>managerIds.has(o.clientAlgoId)).map(o=>Number(o.algoId))].filter(validId)),unresolved=[];
 for(const id of ids){try{if(!(await cancelAndVerify(id,api,t.symbol)))unresolved.push(id);}catch{unresolved.push(id);}}
 if(unresolved.length)throw new Error("CLOSED_POSITION_PROTECTIVE_CLEANUP_UNVERIFIED:"+unresolved.join(","));
 const open=await api.getOpenAlgoOrders(t.symbol);
 if(!Array.isArray(open))throw new Error("OPEN_ALGO_ORDERS_RESPONSE_INVALID");
 if(open.some(o=>ids.has(Number(o.algoId))||managerIds.has(o.clientAlgoId)))throw new Error("CLOSED_POSITION_PROTECTIVE_ORDERS_REMAIN");
 return{closed:true,symbol:t.symbol,protectiveOrdersCancelled:true};
}
async function manageTrade(t,api=client){
 validateTrade(t);
 const observation=await inspectTrade(t,api);
 if(!observation.positionOpen)return{ok:true,...await closeTradeCleanup(t,api),trade:null};
 const updated={...t,tpAlgoIds:Array.isArray(t.tpAlgoIds)?t.tpAlgoIds.slice():t.protectiveOrderIds.slice(1),pendingStopCancelIds:Array.isArray(t.pendingStopCancelIds)?t.pendingStopCancelIds.slice():[]},warnings=[],pending=[];
 for(const id of updated.pendingStopCancelIds){try{if(!(await cancelAndVerify(id,api,updated.symbol)))pending.push(id);}catch{pending.push(id);}}
 updated.pendingStopCancelIds=pending;
 const decision=getStopUpdate(updated,observation);
 if(observation.stop.status!=="NEW"&&!decision.update)throw new Error("PROTECTIVE_STOP_NOT_ACTIVE:"+String(observation.stop.status));
 if(observation.takeProfits[2]?.filled)throw new Error("TP3_FILLED_POSITION_REMAINS");
 if(decision.update){
  const side=updated.direction==="LONG"?"SELL":"BUY",mark=await api.getMarkPrice(updated.symbol),markPrice=Number(mark?.markPrice);
  if(!Number.isFinite(markPrice)||markPrice<=0)throw new Error("MARK_PRICE_UNAVAILABLE");
  const info=await api.getExchangeInfo(),symbol=info?.symbols?.find(x=>x.symbol===updated.symbol),tick=Number(symbol?.filters?.find(x=>x.filterType==="PRICE_FILTER")?.tickSize),target=roundStopPrice(decision.targetStop,tick,updated.direction);
  if((updated.direction==="LONG"&&target>=markPrice)||(updated.direction==="SHORT"&&target<=markPrice))warnings.push("STOP_TARGET_ALREADY_CROSSED");
  else{
   const clientAlgoId=stopClientAlgoId(updated,decision.stage),open=await api.getOpenAlgoOrders(updated.symbol);
   if(!Array.isArray(open))throw new Error("OPEN_ALGO_ORDERS_RESPONSE_INVALID");
   let replacement=open.find(x=>x.clientAlgoId===clientAlgoId);
   if(!replacement){
    try{replacement=await api.createAlgoOrder({algoType:"CONDITIONAL",symbol:updated.symbol,side,type:"STOP_MARKET",triggerPrice:String(target),closePosition:"true",positionSide:"BOTH",workingType:"MARK_PRICE",clientAlgoId});}
    catch(createError){
     const found=await api.getOpenAlgoOrders(updated.symbol);
     if(!Array.isArray(found))throw new Error("STOP_CREATE_RESULT_UNKNOWN");
     replacement=found.find(x=>x.clientAlgoId===clientAlgoId);
     if(!replacement)throw new Error("STOP_CREATE_RESULT_UNKNOWN:"+createError.message);
    }
   }
   const newId=Number(replacement?.algoId);
   if(!validId(newId))throw new Error("REPLACEMENT_STOP_ID_INVALID");
   const verified=await api.getAlgoOrder(newId);
   if(!verifyStopOrder(verified,updated,target,side))throw new Error("REPLACEMENT_STOP_NOT_VERIFIED");
   const oldId=Number(updated.stopAlgoId||updated.protectiveOrderIds[0]);
   updated.stopAlgoId=newId;updated.protectiveOrderIds=[newId,...updated.tpAlgoIds.map(Number)];updated.stopStage=decision.stage;updated.stopPrice=target;
   if(oldId!==newId){try{if(!(await cancelAndVerify(oldId,api,updated.symbol))){updated.pendingStopCancelIds.push(oldId);warnings.push("OLD_STOP_CANCEL_NOT_VERIFIED");}}catch{updated.pendingStopCancelIds.push(oldId);warnings.push("OLD_STOP_CANCEL_NOT_VERIFIED");}}
  }
 }else if(decision.stage>Number(updated.stopStage||0))updated.stopStage=decision.stage;
 return{ok:true,closed:false,trade:updated,observation,warnings};
}
module.exports={inspectTrade,getStopUpdate,manageTrade,roundStopPrice,verifyStopOrder};
