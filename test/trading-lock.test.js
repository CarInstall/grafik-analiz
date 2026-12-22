import test from "node:test";
import assert from "node:assert/strict";
import { TradingLock } from "../trading-lock.mjs";

function createLock(secret = "test-lock-secret") {
  const data = new Map();
  let transactionQueue = Promise.resolve();

  const storage = {
    async get(key) {
      return data.get(key);
    },
    async put(key, value) {
      data.set(key, value);
    },
    async delete(key) {
      return data.delete(key);
    },
    transaction(callback) {
      const run = transactionQueue.then(() => callback({
        get: async key => data.get(key),
        put: async (key, value) => data.set(key, value),
        delete: async key => data.delete(key)
      }));
      transactionQueue = run.catch(() => {});
      return run;
    }
  };

  const lock = new TradingLock({ storage }, {
    REAL_TRADING_LOCK_TOKEN: secret
  });

  async function call(body, options = {}) {
    const method = options.method || "POST";
    const request = new Request("https://test.local/trading-lock", {
      method,
      headers: {
        Authorization: options.auth || `Bearer ${secret}`,
        "Content-Type": "application/json"
      },
      ...(["GET", "HEAD"].includes(method)
        ? {}
        : { body: options.rawBody ?? JSON.stringify(body) })
    });

    const response = await lock.fetch(request);
    return {
      status: response.status,
      data: await response.json()
    };
  }

  return { call, data };
}

test("POST dışındaki istekleri reddeder", async () => {
  const { call } = createLock();
  const result = await call({}, { method: "GET" });
  assert.equal(result.status, 405);
});

test("Yanlış token ile erişimi reddeder", async () => {
  const { call } = createLock();
  const result = await call({ op: "status" }, { auth: "Bearer wrong" });
  assert.equal(result.status, 401);
});

test("Eksik güvenlik anahtarında erişimi kapatır", async () => {
  const { call } = createLock("");
  const result = await call({ op: "status" });
  assert.equal(result.status, 503);
});

test("Geçersiz JSON isteğini reddeder", async () => {
  const { call } = createLock();
  const result = await call({}, { rawBody: "{" });
  assert.equal(result.status, 400);
});

test("İlk sinyal için kilit oluşturur", async () => {
  const { call } = createLock();
  const result = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });
  assert.equal(result.status, 200);
  assert.equal(result.data.ok, true);
  assert.ok(result.data.token);
});

test("Aktif kilit varken ikinci sinyali engeller", async () => {
  const { call } = createLock();
  await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });
  const result = await call({ op: "acquire", signalId: "ETHUSDT:SHORT:456" });
  assert.equal(result.status, 409);
  assert.equal(result.data.error, "TRADING_LOCKED");
});

test("Tamamlanan sinyali kaydeder fakat kilidi otomatik kaldırmaz", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });
  const completed = await call({ op: "complete", token: acquired.data.token });

  assert.equal(completed.status, 200);
  assert.equal(completed.data.completed, true);

  const status = await call({ op: "status" });
  assert.equal(status.data.locked, true);
});

test("Yanlış token ile kilit tamamlanamaz veya kaldırılamaz", async () => {
  const { call } = createLock();
  await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });

  const completed = await call({ op: "complete", token: "wrong-token" });
  const released = await call({ op: "release", token: "wrong-token" });

  assert.equal(completed.status, 409);
  assert.equal(released.status, 409);
});

test("Doğru token ile kilidi kaldırır", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });

  const released = await call({ op: "release", token: acquired.data.token });
  assert.equal(released.status, 200);
  assert.equal(released.data.released, true);

  const status = await call({ op: "status" });
  assert.equal(status.data.locked, false);
});

test("Tamamlanmış sinyal tekrar alınamaz", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });

  await call({ op: "complete", token: acquired.data.token });
  await call({ op: "release", token: acquired.data.token });

  const duplicate = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error, "DUPLICATE_SIGNAL");
});

test("Boş ve aşırı uzun sinyal kimliğini reddeder", async () => {
  const { call } = createLock();

  const empty = await call({ op: "acquire", signalId: "" });
  const long = await call({ op: "acquire", signalId: "X".repeat(161) });

  assert.equal(empty.status, 400);
  assert.equal(long.status, 400);
});


test("Eşzamanlı iki sinyalden yalnızca biri kilit alabilir", async () => {
  const { call } = createLock();

  const results = await Promise.all([
    call({ op: "acquire", signalId: "BTCUSDT:LONG:100" }),
    call({ op: "acquire", signalId: "ETHUSDT:SHORT:200" })
  ]);

  assert.equal(results.filter(x => x.status === 200).length, 1);
  assert.equal(results.filter(x => x.status === 409).length, 1);

  const status = await call({ op: "status" });
  assert.equal(status.data.locked, true);
});


test("Status yanıtında gizli kilit tokenı gösterilmez", async () => {
  const { call } = createLock();
  const acquired = await call({
    op: "acquire",
    signalId: "BTCUSDT:LONG:123"
  });

  const status = await call({ op: "status" });

  assert.equal(status.data.locked, true);
  assert.equal(status.data.lock.signalId, "BTCUSDT:LONG:123");
  assert.ok(status.data.lock.acquiredAt);
  assert.equal("token" in status.data.lock, false);
  assert.notEqual(status.data.lock.token, acquired.data.token);
});


test("Belirsiz emir kilidi uzlaştırma gerektiriyor olarak işaretlenir", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });

  const marked = await call({
    op: "markUncertain",
    token: acquired.data.token,
    reason: "ENTRY_RESULT_UNKNOWN"
  });

  assert.equal(marked.status, 200);
  assert.equal(marked.data.state, "RECONCILIATION_REQUIRED");

  const status = await call({ op: "status" });
  assert.equal(status.data.locked, true);
  assert.equal(status.data.lock.state, "RECONCILIATION_REQUIRED");
  assert.equal(status.data.lock.reason, "ENTRY_RESULT_UNKNOWN");
  assert.equal("token" in status.data.lock, false);
});

test("Yanlış token belirsiz kilidi değiştiremez", async () => {
  const { call } = createLock();
  await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });

  const result = await call({
    op: "markUncertain",
    token: "wrong-token",
    reason: "ENTRY_RESULT_UNKNOWN"
  });

  assert.equal(result.status, 409);
  const status = await call({ op: "status" });
  assert.equal(status.data.lock.state, "ACTIVE");
});

test("Bilinmeyen belirsizlik nedeni reddedilir", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:123" });

  const result = await call({
    op: "markUncertain",
    token: acquired.data.token,
    reason: "UNKNOWN"
  });

  assert.equal(result.status, 400);
  const status = await call({ op: "status" });
  assert.equal(status.data.lock.state, "ACTIVE");
});

test("Acil kapatma başarısızlığı uzlaştırma kilidi oluşturur", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:EMERGENCY" });

  const marked = await call({
    op: "markUncertain",
    token: acquired.data.token,
    reason: "EMERGENCY_CLOSE_FAILED"
  });

  assert.equal(marked.status, 200);
  const status = await call({ op: "status" });
  assert.equal(status.data.lock.state, "RECONCILIATION_REQUIRED");
  assert.equal(status.data.lock.reason, "EMERGENCY_CLOSE_FAILED");
});

test("Uzlaştırma gereken kilit tamamlanamaz veya serbest bırakılamaz", async () => {
  const { call } = createLock();
  const acquired = await call({ op: "acquire", signalId: "BTCUSDT:LONG:UNCERTAIN" });

  await call({
    op: "markUncertain",
    token: acquired.data.token,
    reason: "EMERGENCY_CLOSE_FAILED"
  });

  const completed = await call({ op: "complete", token: acquired.data.token });
  const released = await call({ op: "release", token: acquired.data.token });
  const status = await call({ op: "status" });

  assert.equal(completed.status, 409);
  assert.equal(completed.data.error, "RECONCILIATION_REQUIRED");
  assert.equal(released.status, 409);
  assert.equal(released.data.error, "RECONCILIATION_REQUIRED");
  assert.equal(status.data.locked, true);
  assert.equal(status.data.lock.state, "RECONCILIATION_REQUIRED");
});
