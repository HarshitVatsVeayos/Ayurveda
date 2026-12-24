// Unit tests verifying structured logger calls emit safe event metadata without leaking
// secrets, health data, or user prompts.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");

process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.FUNCTIONS_EMULATOR = "true";

test("structured error and quota logs redact secrets, keys, and health data", async () => {
  const logger = require("firebase-functions/logger");
  const recorded = [];
  logger.warn = (msg, meta) => recorded.push({ level: "warn", msg, meta });
  logger.error = (msg, meta) => recorded.push({ level: "error", msg, meta });

  const { razorpayWebhook } = require("../lib/functions/src/index.js");
  const { reserveInference } = require("../lib/functions/src/bedrock.js");

  process.env.RAZORPAY_KEY_ID = "rzp_test_logcheck";
  process.env.RAZORPAY_KEY_SECRET = "super_secret_key_value";
  process.env.RAZORPAY_WEBHOOK_SECRET = "super_secret_webhook_value";

  // 1. Webhook invalid signature + invalid amount logs structured warning with no secrets.
  let statusCode = 200;
  const res = {
    status: (c) => {
      statusCode = c;
      return res;
    },
    json: () => {},
    end: () => {},
  };
  const badSigBody = Buffer.from(
    JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_1", order_id: "order_1", amount: 100, currency: "USD" } } },
    }),
    "utf8",
  );
  await razorpayWebhook(
    { method: "POST", rawBody: badSigBody, get: () => "deadbeef" },
    res,
  );
  assert.equal(statusCode, 401);

  const validSig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(badSigBody)
    .digest("hex");
  await razorpayWebhook(
    { method: "POST", rawBody: badSigBody, get: () => validSig },
    res,
  );
  assert.equal(statusCode, 400);

  // 2. Quota block logs only scope names, never UID or patient health text.
  const day = new Date().toISOString().slice(0, 10);
  const db = require("firebase-admin/firestore").getFirestore();
  const docs = new Map([
    [
      "users/secret-pat-uid",
      {
        profile: {
          name: "SENSITIVE_NAME",
          history: "SENSITIVE_HISTORY",
          consent: true,
          bedrockConsent: true,
        },
      },
    ],
    ["users/secret-pat-uid/limits/bedrock", { day, count: 25 }],
    ["clinics/c-log/limits/bedrock", { day, count: 1 }],
    ["inferenceLimits/bedrock", { day, count: 1 }],
  ]);
  db.doc = (path) => ({ path });
  db.runTransaction = async (work) =>
    work({
      getAll: async (...refs) =>
        refs.map((r) => ({ data: () => docs.get(r.path) })),
      set: () => {},
    });
  assert.equal(await reserveInference(db, "secret-pat-uid", "c-log"), false);

  const serialized = JSON.stringify(recorded);
  assert.ok(recorded.some((e) => e.msg === "razorpay_webhook_signature_invalid"));
  assert.ok(recorded.some((e) => e.msg === "razorpay_webhook_invalid_amount_or_currency"));
  assert.ok(
    recorded.some(
      (e) =>
        e.msg === "bedrock_quota_blocked" &&
        Array.isArray(e.meta?.scopes) &&
        e.meta.scopes.includes("user"),
    ),
  );
  assert.doesNotMatch(
    serialized,
    /super_secret|rzp_test_logcheck|SENSITIVE|secret-pat-uid/,
  );
});
