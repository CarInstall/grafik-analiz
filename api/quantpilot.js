// QuantPilot read-only MCP bridge for Vercel Serverless Functions.
// Required Vercel environment variable: QUANTPILOT_TOKEN (server-side secret).
// No exchange credentials and no trading actions are exposed here.
const MCP_URL = process.env.QUANTPILOT_MCP_URL || "https://mcp.quantpilot.com/mcp";
const READ_ONLY_TOOLS = new Set([
  "list_backtests", "get_backtest", "get_backtest_orders",
  "compare_backtests", "list_jobs", "get_job", "get_account"
]);

function parseResponse(text, contentType) {
  if (!text) return null;
  if (contentType && contentType.includes("text/event-stream")) {
    const data = text.split(/\r?\n/).filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trim()).filter(Boolean);
    for (let i = data.length - 1; i >= 0; i--) {
      try { return JSON.parse(data[i]); } catch (_) {}
    }
    throw new Error("MCP sunucusundan okunabilir SSE yanıtı alınamadı.");
  }
  try { return JSON.parse(text); } catch (_) {
    throw new Error("MCP yanıtı JSON olarak çözümlenemedi: " + text.slice(0, 300));
  }
}

async function rpc(method, params, session) {
  const headers = {
    "content-type": "application/json",
    "accept": "application/json, text/event-stream",
    "authorization": "Bearer " + process.env.QUANTPILOT_TOKEN,
    "mcp-protocol-version": session.protocolVersion
  };
  if (session.id) headers["mcp-session-id"] = session.id;
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++session.seq, method, params })
  });
  if (response.status === 202) return null;
  if (!response.ok) {
    const body = await response.text();
    throw new Error("QuantPilot MCP HTTP " + response.status + ": " + body.slice(0, 500));
  }
  const sid = response.headers.get("mcp-session-id");
  if (sid) session.id = sid;
  const text = await response.text();
  const payload = parseResponse(text, response.headers.get("content-type") || "");
  if (payload && payload.error) throw new Error(payload.error.message || "MCP RPC hatası");
  return payload && payload.result;
}

async function connect() {
  const session = { id: null, seq: 0, protocolVersion: "2025-03-26" };
  const init = await rpc("initialize", {
    protocolVersion: session.protocolVersion,
    capabilities: {},
    clientInfo: { name: "grafik-analiz-vercel", version: "1.0.0" }
  }, session);
  if (init && init.protocolVersion) session.protocolVersion = init.protocolVersion;
  await rpc("notifications/initialized", {}, session).catch(() => null);
  return session;
}

function decodeToolResult(result) {
  if (!result) return null;
  if (result.isError) {
    const msg = (result.content || []).map(x => x.text || "").join("\n");
    throw new Error(msg || "QuantPilot araç hatası");
  }
  const text = (result.content || []).filter(x => x.type === "text").map(x => x.text).join("\n");
  if (text) {
    try { return JSON.parse(text); } catch (_) { return { text }; }
  }
  return result.structuredContent || result;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!process.env.QUANTPILOT_TOKEN) {
    return res.status(503).json({
      ok: false,
      connected: false,
      error: "QUANTPILOT_TOKEN Vercel ortam değişkeni henüz eklenmedi.",
      setup: "Vercel > Project Settings > Environment Variables"
    });
  }
  try {
    const action = req.method === "GET" ? (req.query.action || "status") : ((req.body && req.body.action) || "status");
    const session = await connect();
    const listed = await rpc("tools/list", {}, session);
    const tools = (listed && listed.tools) || [];
    const simplify = tools.map(t => ({
      name: t.name,
      description: (t.description || "").slice(0, 180),
      inputSchema: t.inputSchema || {}
    }));
    if (action === "status") {
      return res.status(200).json({ ok: true, connected: true, server: MCP_URL, tools: simplify });
    }
    const wanted = action === "backtests" ? "list_backtests" : action;
    if (!READ_ONLY_TOOLS.has(wanted)) {
      return res.status(400).json({ ok: false, error: "Bu panel yalnızca salt okunur QuantPilot araçlarını çağırabilir." });
    }
    const tool = tools.find(t => t.name === wanted || t.name.endsWith("__" + wanted) || t.name.endsWith("/" + wanted));
    if (!tool) {
      return res.status(501).json({ ok: false, connected: true, error: wanted + " aracı MCP listesinde bulunamadı.", availableTools: tools.map(t => t.name) });
    }
    const body = req.method === "POST" ? (req.body || {}) : {};
    const args = { ...(body.args || {}) };
    const schema = tool.inputSchema || {};
    const versionProp = schema.properties && schema.properties.toolset_version;
    if (versionProp && args.toolset_version == null) {
      const enumValues = versionProp.enum || [];
      if (enumValues.length) args.toolset_version = enumValues[0];
    }
    const result = await rpc("tools/call", { name: tool.name, arguments: args }, session);
    return res.status(200).json({ ok: true, connected: true, tool: tool.name, data: decodeToolResult(result) });
  } catch (error) {
    const message = String(error && error.message || error);
    const auth = /401|403|unauthoriz|oauth|token/i.test(message);
    return res.status(auth ? 401 : 502).json({
      ok: false, connected: false,
      error: message,
      hint: auth ? "Bu MCP sunucusu Claude oturumundan ayrı OAuth yetkilendirmesi isteyebilir; Claude içindeki bağlantı Vercel'e otomatik aktarılmaz." : "MCP bağlantısı veya yanıt biçimi kontrol edilmeli."
    });
  }
};
