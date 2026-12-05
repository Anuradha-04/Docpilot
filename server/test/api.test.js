import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dir = await mkdtemp(path.join(os.tmpdir(), "docpilot-"));
process.env.DB_PATH = path.join(dir, "db.json");

const { buildSeed } = await import("../src/seedData.js");
const { createApp } = await import("../src/app.js");

let server;
let base;

before(async () => {
  await writeFile(process.env.DB_PATH, JSON.stringify(buildSeed()));
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function call(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function login(email) {
  const r = await call("POST", "/api/auth/login", {
    body: { email, password: "test1234" },
  });
  assert.equal(r.status, 200);
  return r.body.token;
}

test("login works with the right password", async () => {
  const r = await call("POST", "/api/auth/login", {
    body: { email: "asha@test.com", password: "test1234" },
  });
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal(r.body.user.passwordHash, undefined);
});

test("login fails with a wrong password", async () => {
  const r = await call("POST", "/api/auth/login", {
    body: { email: "asha@test.com", password: "nope123" },
  });
  assert.equal(r.status, 401);
});

test("file list shows only my files", async () => {
  const token = await login("asha@test.com");
  const r = await call("GET", "/api/files", { token });
  assert.equal(r.status, 200);
  assert.ok(r.body.items.every((f) => f.ownerId === "u_asha"));
});

test("running a tool uses one credit", async () => {
  const token = await login("asha@test.com");
  const before = (await call("GET", "/api/me", { token })).body.user.credits;
  const r = await call("POST", "/api/tools/run", {
    token,
    body: { tool: "compress", fileId: "f_1001" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.credits, before - 1);
});
test("zero-credit users cannot run a tool", async () => {
  const token = await login("ravi@test.com");

  const r = await call("POST", "/api/tools/run", {
    token,
    body: { tool: "compress", fileId: "f_1003" },
  });

  assert.equal(r.status, 402);
  assert.equal(r.body.error, "NO_CREDITS");

  const me = await call("GET", "/api/me", { token });
  assert.equal(me.body.user.credits, 0);
});
test("expired subscription cannot run tools without credits", async () => {
  const token = await login("neha@test.com");

  const r = await call("POST", "/api/tools/run", {
    token,
    body: { tool: "compress", fileId: "f_1004" },
  });

  assert.equal(r.status, 402);
  assert.equal(r.body.error, "NO_CREDITS");

  const me = await call("GET", "/api/me", { token });
  assert.equal(me.body.user.planActive, false);
  assert.equal(me.body.user.credits, 0);
});

test("duplicate payment webhook does not grant credits twice", async () => {
  const token = await login("asha@test.com");
  const creditsBefore = (await call("GET", "/api/me", { token })).body.user
    .credits;

  // Create a payment order for 10 credits
  const orderResponse = await call("POST", "/api/payments/create-order", {
    token,
    body: { pack: "pack10" },
  });

  assert.equal(orderResponse.status, 201);
  const orderId = orderResponse.body.order.id;

  const payload = JSON.stringify({
    type: "payment.captured",
    data: {
      orderId,
      paymentId: "payment_test_001",
    },
  });

  const crypto = await import("node:crypto");
  const signature = crypto
    .createHmac("sha256", "whsec_test_123")
    .update(payload)
    .digest("hex");

  const sendWebhook = async () => {
    const response = await fetch(base + "/api/payments/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-signature": signature,
      },
      body: payload,
    });

    return {
      status: response.status,
      body: await response.json(),
    };
  };

  const first = await sendWebhook();
  const second = await sendWebhook();

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);

  const me = await call("GET", "/api/me", { token });
  assert.equal(me.body.user.credits, creditsBefore + 10);
});
test("history page 1 returns the newest jobs", async () => {
  const token = await login("asha@test.com");

  const r = await call("GET", "/api/jobs?page=1&limit=10", {
    token,
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 10);
  assert.equal(r.body.items[1].id, "j_seed14");
  assert.equal(r.body.items[9].id, "j_seed06");
  assert.equal(r.body.total, 15);
});
