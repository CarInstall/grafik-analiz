"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {manageTrade,roundStopPrice}=require("../real-trading/position-manager");

const base={tradeId:"ETHUSDT:12345",symbol:"ETHUSDT",direction:"LONG",averagePrice:100,executedQty:1,levels:{stop:98.5,tp1:102,tp2:102.5,tp3:103},protectiveOrderIds:[101,102,103,104],tpAlgoIds:[102,103,104],stopAlgoId:101,stopStage:0};
function mockApi(overrides={}){
 const orders=new Map([
  [101,{algoId:101,algoType:"CONDITIONAL",symbol:"ETHUSDT",side:"SELL",positionSide:"BOTH",workingType:"MARK_PRICE",orderType:"STOP_MARKET",algoStatus:"NEW",triggerPrice:"98.5",closePosition:true}],
  [102,{algoId:102,algoStatus:"TRIGGERED",actualOrderId:"2002"}],
  [103,{algoId:103,algoStatus:"NEW"}],
  [104,{algoId:104,algoStatus:"NEW"}]
 ]);
 const api={
  getPositions:async()=>[{symbol:"ETHUSDT",positionSide:"BOTH",positionAmt:"1"}],
  getAlgoOrder:async id=>orders.get(Number(id))||{algoId:Number(id),algoStatus:"CANCELED"},
  getOrder:async()=>({status:"FILLED",executedQty:"0.4"}),
  getMarkPrice:async()=>({markPrice:"105"}),
  getExchangeInfo:async()=>({symbols:[{symbol:"ETHUSDT",filters:[{filterType:"PRICE_FILTER",tickSize:"0.1"}]}]}),
  getOpenAlgoOrders:async()=>Array.from(orders.values()).filter(x=>x.algoStatus==="NEW"),
  createAlgoOrder:async p=>{const o={algoId:201,clientAlgoId:p.clientAlgoId,algoType:p.algoType,symbol:p.symbol,side:p.side,positionSide:p.positionSide,workingType:p.workingType,orderType:p.type,algoStatus:"NEW",triggerPrice:p.triggerPrice,closePosition:true};orders.set(201,o);return o;},
  cancelAlgoOrder:async id=>{const o=orders.get(Number(id));if(o)o.algoStatus="CANCELED";return{o};},
  ...overrides
 };
 return{api,orders};
}
test("TP1 dolunca önce yeni stop doğrulanır sonra eski stop iptal edilir",async()=>{
 const {api,orders}=mockApi();
 const r=await manageTrade(base,api);
 assert.equal(r.ok,true);assert.equal(r.trade.stopStage,1);assert.equal(r.trade.stopAlgoId,201);
 assert.equal(orders.get(201).triggerPrice,"100");
 assert.equal(orders.get(101).algoStatus,"CANCELED");
});
test("SHORT stop fiyatı tick'e aşağı yuvarlanır",()=>{
 assert.equal(roundStopPrice(100.04,0.1,"SHORT"),100);
});
test("Pozisyon yönü uyuşmazsa yönetim durur",async()=>{
 const {api}=mockApi({getPositions:async()=>[{symbol:"ETHUSDT",positionSide:"BOTH",positionAmt:"-1"}]});
 await assert.rejects(manageTrade(base,api),/POSITION_DIRECTION_MISMATCH/);
});
test("Yeni stop doğrulanamazsa eski stop iptal edilmez",async()=>{
 const {api,orders}=mockApi({getAlgoOrder:async id=>Number(id)===201?{algoId:201,algoStatus:"NEW",symbol:"ETHUSDT"}:Number(id)===102?{algoId:102,algoStatus:"TRIGGERED",actualOrderId:"2002"}:Number(id)===101?{algoId:101,algoStatus:"NEW",triggerPrice:"98.5"}:{algoId:Number(id),algoStatus:"NEW"}});
 await assert.rejects(manageTrade(base,api),/REPLACEMENT_STOP_NOT_VERIFIED/);
 assert.equal(orders.get(101).algoStatus,"NEW");
});
test("Fiyat hedef stop seviyesini geçmişse eski stop korunur",async()=>{
 const {api,orders}=mockApi({getMarkPrice:async()=>({markPrice:"99"})});
 const r=await manageTrade(base,api);
 assert.ok(r.warnings.includes("STOP_TARGET_ALREADY_CROSSED"));
 assert.equal(r.trade.stopAlgoId,101);
 assert.equal(orders.get(101).algoStatus,"NEW");
});
