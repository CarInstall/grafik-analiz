"use strict";
const http = require("node:http");
const { URL } = require("node:url");
const PORT = Number(process.env.PORT || 8788);
const TOKEN = process.env.PROXY_TOKEN || "";
const HOST = "fapi.binance.com";
const MAX_BODY = 1024 * 1024;
const ALLOWED_PREFIXES = ["/fapi/v1/", "/fapi/v2/"];
if (TOKEN.length < 32) { console.error("PROXY_TOKEN must be at least 32 characters"); process.exit(1); }
function send(res, status, body, type = "application/json") {
  res.writeHead(status, {"content-type":type,"cache-control":"no-store","x-content-type-options":"nosniff"});
  res.end(body);
}
const server = http.createServer(async (req,res) => {
  if (req.method === "GET" && req.url === "/health") return send(res,200,JSON.stringify({ok:true,service:"binance-static-egress-proxy"}));
  if (req.method !== "POST" || req.url !== "/proxy") return send(res,404,JSON.stringify({ok:false,error:"not_found"}));
  if (req.headers.authorization !== "Bearer " + TOKEN) return send(res,401,JSON.stringify({ok:false,error:"unauthorized"}));
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > MAX_BODY) return send(res,413,JSON.stringify({ok:false,error:"payload_too_large"})); }
  let input; try { input = JSON.parse(raw); } catch { return send(res,400,JSON.stringify({ok:false,error:"invalid_json"})); }
  const method = String(input.method || "GET").toUpperCase();
  const path = String(input.path || "");
  if (!["GET","POST","DELETE"].includes(method) || !path.startsWith("/") || path.includes("://") || path.includes("\\") || !ALLOWED_PREFIXES.some(p => path.startsWith(p))) return send(res,400,JSON.stringify({ok:false,error:"path_or_method_not_allowed"}));
  const target = new URL(path,"https://" + HOST);
  if (target.hostname !== HOST) return send(res,400,JSON.stringify({ok:false,error:"host_not_allowed"}));
  const headers = {"accept":"application/json"};
  if (typeof input.apiKey === "string" && input.apiKey.length <= 256) headers["X-MBX-APIKEY"] = input.apiKey;
  if (typeof input.contentType === "string") headers["content-type"] = input.contentType;
  try {
    const upstream = await fetch(target,{method,headers,body:["GET","HEAD"].includes(method)?undefined:(typeof input.body==="string"?input.body:undefined),signal:AbortSignal.timeout(15000)});
    return send(res,upstream.status,await upstream.text(),upstream.headers.get("content-type")||"application/json");
  } catch(error) { return send(res,502,JSON.stringify({ok:false,error:"upstream_failed",message:error.message})); }
});
server.listen(PORT,"0.0.0.0",()=>console.log("Binance egress proxy listening on "+PORT));
