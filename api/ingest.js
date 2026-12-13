// Secure QuantPilot result ingestion endpoint.
// Required Vercel env vars:
//   QP_INGEST_SECRET  - long random secret sent as Authorization: Bearer ...
//   GITHUB_TOKEN      - fine-grained token with Contents: Read and write on this repo
// Optional:
//   GITHUB_REPOSITORY - defaults to CarInstall/grafik-analiz
//   QP_RESULTS_PATH   - defaults to data/quantpilot-backtests.json
const crypto = require("crypto");
const REPO = process.env.GITHUB_REPOSITORY || "CarInstall/grafik-analiz";
const PATH = process.env.QP_RESULTS_PATH || "data/quantpilot-backtests.json";
const API = "https://api.github.com";

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function validNumber(v) { return typeof v === "number" && Number.isFinite(v); }
function validateResult(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return "Her sonuç bir JSON nesnesi olmalı.";
  if (typeof r.backtest_id !== "string" || !r.backtest_id.trim() || r.backtest_id.length > 160) return "backtest_id zorunlu.";
  if (typeof r.symbol !== "string" || !r.symbol.trim() || r.symbol.length > 80) return "symbol zorunlu.";
  if (!["long", "short", "LONG", "SHORT"].includes(r.direction)) return "direction long veya short olmalı.";
  if (!r.period || typeof r.period !== "object" || typeof r.period.from !== "string" || typeof r.period.to !== "string" || !Number.isFinite(Date.parse(r.period.from)) || !Number.isFinite(Date.parse(r.period.to))) return "period.from ve period.to geçerli tarih olmalı.";
  if (!r.strategy_parameters || typeof r.strategy_parameters !== "object" || Array.isArray(r.strategy_parameters)) return "strategy_parameters nesnesi zorunlu.";
  for (const k of ["initial_balance","final_balance","net_return","max_drawdown","profit_factor","sharpe_ratio","win_rate","trade_count","commission","funding","slippage"]) {
    if (!validNumber(r[k])) return k + " sonlu bir sayı olmalı.";
  }
  if (r.initial_balance <= 0 || r.final_balance < 0 || r.trade_count < 0 || !Number.isInteger(r.trade_count)) return "Bakiye ve işlem sayısı aralığı geçersiz.";
  if (r.win_rate < 0 || r.win_rate > 1) return "win_rate 0 ile 1 arasında oran olmalı.";
  if (r.net_return < -1 || r.net_return > 1000 || r.max_drawdown < -1 || r.max_drawdown > 0) return "net_return veya max_drawdown oran aralığı geçersiz.";
  return null;
}
async function githubRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Authorization": "Bearer " + process.env.GITHUB_TOKEN,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const e = new Error("GitHub API " + response.status + ": " + (body.message || "istek başarısız"));
    e.status = response.status;
    throw e;
  }
  return body;
}
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    const configured = {
      QP_INGEST_SECRET: Boolean(process.env.QP_INGEST_SECRET),
      GITHUB_TOKEN: Boolean(process.env.GITHUB_TOKEN)
    };
    const ready = configured.QP_INGEST_SECRET && configured.GITHUB_TOKEN;
    res.setHeader("Allow", "GET, POST");
    return res.status(200).json({
      ok: true,
      endpoint: "QuantPilot backtest aktarım servisi",
      status: ready ? "ready_for_post" : "configuration_missing",
      configured,
      required_method: "POST",
      message: ready
        ? "Sunucu hazır. Backtest JSON dosyası bu adrese POST olarak gönderilmelidir; tarayıcıda GET ile veri aktarılmaz."
        : "Vercel Production ortamında eksik değişkenleri ekleyip yeniden dağıtın."
    });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "GET durum kontrolü, POST veri aktarımı içindir." });
  }
  const secret = process.env.QP_INGEST_SECRET;
  if (!secret || !process.env.GITHUB_TOKEN) {
    return res.status(503).json({ ok: false, error: "Sunucu yapılandırması eksik: QP_INGEST_SECRET ve GITHUB_TOKEN gerekli." });
  }
  const auth = req.headers.authorization || "";
  const supplied = auth.startsWith("Bearer ") ? auth.slice(7) : (req.headers["x-qp-ingest-secret"] || "");
  if (!safeEqual(supplied, secret)) return res.status(401).json({ ok: false, error: "Yetkisiz aktarım." });
  try {
    const payload = req.body && typeof req.body === "object" ? req.body : null;
    const incoming = Array.isArray(payload) ? payload : (Array.isArray(payload && payload.results) ? payload.results : [payload]);
    if (!incoming || !incoming.length || incoming.length > 100) return res.status(400).json({ ok: false, error: "1–100 arası backtest sonucu gönderin." });
    if (Buffer.byteLength(JSON.stringify(payload)) > 1024 * 1024) return res.status(413).json({ ok: false, error: "İstek 1 MB sınırını aşıyor." });
    for (let i = 0; i < incoming.length; i++) {
      const problem = validateResult(incoming[i]);
      if (problem) return res.status(400).json({ ok: false, index: i, error: problem });
    }
    const fileUrl = API + "/repos/" + REPO + "/contents/" + PATH.split("/").map(encodeURIComponent).join("/");
    let existing = { schema_version: 1, source: "QuantPilot MCP", results: [] };
    let sha;
    try {
      const file = await githubRequest(fileUrl);
      sha = file.sha;
      existing = JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    if (!Array.isArray(existing.results)) existing.results = [];
    const byId = new Map(existing.results.filter(x => x && x.backtest_id).map(x => [x.backtest_id, x]));
    let inserted = 0, updated = 0;
    for (const r of incoming) {
      const normalized = { ...r, direction: String(r.direction).toLowerCase() };
      if (byId.has(r.backtest_id)) updated++; else inserted++;
      byId.set(r.backtest_id, normalized);
    }
    const merged = {
      ...existing,
      schema_version: 1,
      source: "QuantPilot MCP",
      updated_at: new Date().toISOString(),
      results: Array.from(byId.values())
    };
    const put = await githubRequest(fileUrl, {
      method: "PUT",
      body: JSON.stringify({
        message: "Ingest QuantPilot backtest results",
        content: Buffer.from(JSON.stringify(merged, null, 2)).toString("base64"),
        ...(sha ? { sha } : {})
      })
    });
    return res.status(200).json({
      ok: true, inserted, updated, total: merged.results.length,
      commit: put.commit && put.commit.sha,
      message: "Backtest sonuçları backtest_id ile tekilleştirilerek kaydedildi."
    });
  } catch (e) {
    const status = e.status === 409 || e.status === 422 ? 409 : 502;
    return res.status(status).json({ ok: false, error: e.message || "Aktarım sırasında hata." });
  }
};
