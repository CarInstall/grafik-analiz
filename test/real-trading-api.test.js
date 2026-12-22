const test = require("node:test");
const assert = require("node:assert/strict");

const handler = require("../api/real-trading-execute");

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    }
  };
}

test("GET isteği reddedilir", async () => {
  const res = mockResponse();
  await handler({ method: "GET", headers: {} }, res);

  assert.equal(res.statusCode, 405);
  assert.equal(res.body.error, "POST_REQUIRED");
});

test("Yanlış token reddedilir", async () => {
  const previous = process.env.REAL_TRADING_API_SECRET;
  process.env.REAL_TRADING_API_SECRET = "test-secret";

  try {
    const res = mockResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer wrong-secret" },
      body: {}
    }, res);

    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, "UNAUTHORIZED");
  } finally {
    if (previous === undefined) delete process.env.REAL_TRADING_API_SECRET;
    else process.env.REAL_TRADING_API_SECRET = previous;
  }
});

test("Canlı işlem kapalıyken emir reddedilir", async () => {
  const previousSecret = process.env.REAL_TRADING_API_SECRET;
  const previousLive = process.env.LIVE_TRADING;
  const previousExecution = process.env.REAL_TRADING_EXECUTION_ENABLED;

  process.env.REAL_TRADING_API_SECRET = "test-secret";
  delete process.env.LIVE_TRADING;
  delete process.env.REAL_TRADING_EXECUTION_ENABLED;

  try {
    const res = mockResponse();
    await handler({
      method: "POST",
      headers: { authorization: "Bearer test-secret" },
      body: {}
    }, res);

    assert.equal(res.statusCode, 423);
    assert.equal(res.body.error, "LIVE_EXECUTION_DISABLED");
  } finally {
    if (previousSecret === undefined) delete process.env.REAL_TRADING_API_SECRET;
    else process.env.REAL_TRADING_API_SECRET = previousSecret;

    if (previousLive === undefined) delete process.env.LIVE_TRADING;
    else process.env.LIVE_TRADING = previousLive;

    if (previousExecution === undefined) delete process.env.REAL_TRADING_EXECUTION_ENABLED;
    else process.env.REAL_TRADING_EXECUTION_ENABLED = previousExecution;
  }
});
