const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");

process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.FUNCTIONS_EMULATOR = "true";

const {
  REQUIRED_RAZORPAY_KEY_PREFIX,
  CLINIC_PLAN_AMOUNT_PAISE,
  CLINIC_PLAN_CURRENCY,
  assertAllowedRazorpayKey,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  extendValidUntil,
  isClinicPlanActive,
} = require("../lib/functions/src/clinic-helpers.js");

test("pure helpers enforce test key prefix, HMAC signatures, and 365-day extensions", () => {
  assert.equal(REQUIRED_RAZORPAY_KEY_PREFIX, "rzp_test_");
  assert.doesNotThrow(() => assertAllowedRazorpayKey("rzp_test_demo123"));
  assert.throws(() => assertAllowedRazorpayKey("rzp_live_prod123"));
  assert.throws(() => assertAllowedRazorpayKey(""));

  const keySecret = "unit_key_secret";
  const orderId = "order_123";
  const paymentId = "pay_456";
  const validSig = createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  assert.equal(
    verifyRazorpayPaymentSignature(orderId, paymentId, validSig, keySecret),
    true,
  );
  assert.equal(
    verifyRazorpayPaymentSignature(orderId, paymentId, "00".repeat(32), keySecret),
    false,
  );
  assert.equal(
    verifyRazorpayPaymentSignature(orderId, paymentId, "not-hex", keySecret),
    false,
  );

  const rawBody = Buffer.from('{"event":"payment.captured"}', "utf8");
  const webhookSecret = "unit_webhook_secret";
  const validWebhookSig = createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  assert.equal(
    verifyRazorpayWebhookSignature(rawBody, validWebhookSig, webhookSecret),
    true,
  );
  assert.equal(
    verifyRazorpayWebhookSignature(
      Buffer.from('{"event":"tampered"}', "utf8"),
      validWebhookSig,
      webhookSecret,
    ),
    false,
  );

  const nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const firstExpiry = extendValidUntil("inactive", "", nowMs);
  assert.equal(
    firstExpiry,
    new Date(nowMs + 365 * 86_400_000).toISOString(),
  );
  const renewedExpiry = extendValidUntil("active", firstExpiry, nowMs + 86_400_000);
  assert.equal(
    renewedExpiry,
    new Date(Date.parse(firstExpiry) + 365 * 86_400_000).toISOString(),
  );
  const expiredRenewal = extendValidUntil(
    "active",
    new Date(nowMs - 1000).toISOString(),
    nowMs,
  );
  assert.equal(
    expiredRenewal,
    new Date(nowMs + 365 * 86_400_000).toISOString(),
  );

  assert.equal(isClinicPlanActive({ planStatus: "active", validUntil: firstExpiry }, nowMs), true);
  assert.equal(isClinicPlanActive({ planStatus: "inactive", validUntil: firstExpiry }, nowMs), false);
  assert.equal(isClinicPlanActive({ planStatus: "active", validUntil: new Date(nowMs - 1).toISOString() }, nowMs), false);
});

test("clinic callables, Razorpay checkout/webhook idempotency, member cap and plan gates", async () => {
  const keySecret = "unit_key_secret";
  const webhookSecret = "unit_webhook_secret";
  process.env.RAZORPAY_KEY_ID = "rzp_test_unit";
  process.env.RAZORPAY_KEY_SECRET = keySecret;
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

  const store = new Map();
  const authUsers = new Map([
    ["admin-1", { uid: "admin-1", email: "admin@example.test", customClaims: { admin: true } }],
    ["prac-1", { uid: "prac-1", email: "prac1@example.test", customClaims: { customTag: "keep" } }],
  ]);
  for (let i = 2; i <= 11; i++) {
    authUsers.set(`prac-${i}`, {
      uid: `prac-${i}`,
      email: `p${i}@example.test`,
      customClaims: {},
    });
  }
  authUsers.set("patient-1", { uid: "patient-1", email: "patient@example.test", customClaims: {} });

  const {
    createClinic,
    getClinicOverview,
    createClinicOrder,
    verifyClinicPayment,
    manageClinicMember,
    razorpayWebhook,
    listPatients,
    askAssistant,
  } = require("../lib/functions/src/index.js");

  const firebaseAuth = require("firebase-admin/auth");
  const mockAuth = {
    getUser: async (u) => {
      if (!authUsers.has(u)) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      return { ...authUsers.get(u) };
    },
    setCustomUserClaims: async (u, claims) => {
      authUsers.get(u).customClaims = claims;
    },
  };
  firebaseAuth.getAuth = () => mockAuth;

  const db = require("firebase-admin/firestore").getFirestore();
  let autoId = 0;
  let simulateDbFailure = false;
  const makeSnap = (path) => ({
    id: path.split("/").at(-1),
    exists: store.has(path),
    data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined),
  });
  const queryCollection = (col, filters = []) => ({
    where: (field, op, value) => queryCollection(col, [...filters, { field, op, value }]),
    orderBy: () => queryCollection(col, filters),
    limit: () => queryCollection(col, filters),
    get: async () => {
      const docs = [];
      for (const [path, data] of store.entries()) {
        if (!path.startsWith(col + "/")) continue;
        if (path.slice(col.length + 1).includes("/")) continue;
        if (filters.every((f) => f.op === "==" && data[f.field] === f.value)) {
          docs.push({
            id: path.split("/").at(-1),
            data: () => structuredClone(data),
            ref: db.doc(path),
          });
        }
      }
      return { docs, size: docs.length };
    },
  });
  db.doc = (path) => ({
    path,
    get: async () => makeSnap(path),
    create: async (val) => {
      if (store.has(path)) throw Error("already exists");
      store.set(path, structuredClone(val));
    },
    set: async (val) => store.set(path, structuredClone(val)),
  });
  db.collection = (col) => ({
    ...queryCollection(col),
    doc: () => {
      const id = `${col}_${++autoId}`;
      return { id, path: `${col}/${id}` };
    },
  });
  db.runTransaction = async (work) => {
    if (simulateDbFailure) throw Error("Transient Firestore error");
    return work({
      get: async (target) => (target.get ? target.get() : makeSnap(target.path)),
      create: (ref, val) => store.set(ref.path, structuredClone(val)),
      set: (ref, val) => store.set(ref.path, structuredClone(val)),
      update: (ref, patch) =>
        store.set(ref.path, { ...(store.get(ref.path) ?? {}), ...structuredClone(patch) }),
      delete: (ref) => store.delete(ref.path),
    });
  };

  // 1. Create clinic sets practitioner claim merged with existing admin claim
  const clinic = await createClinic.run({
    auth: { uid: "admin-1" },
    data: { name: "  Veayos Wellness Clinic  " },
  });
  assert.equal(clinic.name, "Veayos Wellness Clinic");
  assert.equal(clinic.planStatus, "inactive");
  assert.deepEqual(authUsers.get("admin-1").customClaims, {
    admin: true,
    practitioner: true,
  });

  // 2. Inactive clinic blocks listPatients even for clinic_admin with practitioner claim
  await assert.rejects(
    listPatients.run({ auth: { uid: "admin-1", token: { practitioner: true } }, data: {} }),
    (e) => e.code === "failed-precondition",
  );

  // 3. Reject non-test Razorpay key
  process.env.RAZORPAY_KEY_ID = "rzp_live_forbidden";
  await assert.rejects(
    createClinicOrder.run({ auth: { uid: "admin-1" }, data: {} }),
    (e) => e.code === "failed-precondition",
  );
  process.env.RAZORPAY_KEY_ID = "rzp_test_unit";

  // 4. Create Razorpay order
  let orderCounter = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.razorpay.com/v1/orders");
    const body = JSON.parse(init.body);
    assert.equal(body.amount, CLINIC_PLAN_AMOUNT_PAISE);
    assert.equal(body.currency, CLINIC_PLAN_CURRENCY);
    return Response.json({ id: `order_test${++orderCounter}` });
  };
  const order1 = await createClinicOrder.run({ auth: { uid: "admin-1" }, data: {} });
  assert.equal(order1.orderId, "order_test1");
  assert.equal(order1.amountPaise, 599900);
  assert.equal(order1.keyId, "rzp_test_unit");

  // 5. Reject bad payment signature, then verify valid signature
  await assert.rejects(
    verifyClinicPayment.run({
      auth: { uid: "admin-1" },
      data: { orderId: "order_test1", paymentId: "pay_test1", signature: "ab".repeat(32) },
    }),
    (e) => e.code === "permission-denied",
  );
  const sig1 = createHmac("sha256", keySecret)
    .update("order_test1|pay_test1")
    .digest("hex");
  const verified1 = await verifyClinicPayment.run({
    auth: { uid: "admin-1" },
    data: { orderId: "order_test1", paymentId: "pay_test1", signature: sig1 },
  });
  assert.equal(verified1.planStatus, "active");
  assert.equal(verified1.alreadyPaid, false);

  // 6. Idempotent re-verification does not extend validUntil twice
  const verifiedAgain = await verifyClinicPayment.run({
    auth: { uid: "admin-1" },
    data: { orderId: "order_test1", paymentId: "pay_test1", signature: sig1 },
  });
  assert.equal(verifiedAgain.alreadyPaid, true);
  assert.equal(verifiedAgain.validUntil, verified1.validUntil);

  // 7. Webhook: bad sig -> 401, unknown order -> 200, already-paid -> 200, temporary failure -> 500, new capture extends 365d
  const callWebhook = async (method, rawStr, sigOverride) => {
    const rawBody = Buffer.from(rawStr, "utf8");
    const sig =
      sigOverride ??
      createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
    let statusCode = 200;
    let jsonBody;
    const res = {
      status: (code) => {
        statusCode = code;
        return res;
      },
      json: (obj) => {
        jsonBody = obj;
      },
      end: () => {},
    };
    await razorpayWebhook(
      { method, rawBody, get: (h) => (h.toLowerCase() === "x-razorpay-signature" ? sig : undefined) },
      res,
    );
    return { statusCode, jsonBody };
  };

  assert.equal((await callWebhook("GET", "{}")).statusCode, 405);
  assert.equal((await callWebhook("POST", "{}", "deadbeef")).statusCode, 401);
  assert.equal(
    (
      await callWebhook(
        "POST",
        JSON.stringify({
          event: "payment.captured",
          payload: { payment: { entity: { id: "pay_x", order_id: "order_unknown", amount: 599900, currency: "INR" } } },
        }),
      )
    ).statusCode,
    200,
  );
  const dupWebhook = await callWebhook(
    "POST",
    JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_test1", order_id: "order_test1", amount: 599900, currency: "INR" } } },
    }),
  );
  assert.equal(dupWebhook.statusCode, 200);
  assert.equal(store.get(`clinics/${clinic.clinicId}`).validUntil, verified1.validUntil);

  // Create second order and test temporary failure (500) then renewal via webhook (+365 days on existing validUntil)
  const order2 = await createClinicOrder.run({ auth: { uid: "admin-1" }, data: {} });
  const capture2 = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_test2", order_id: order2.orderId, amount: 599900, currency: "INR" } } },
  });
  simulateDbFailure = true;
  assert.equal((await callWebhook("POST", capture2)).statusCode, 500);
  simulateDbFailure = false;
  assert.equal((await callWebhook("POST", capture2)).statusCode, 200);
  const extendedMs = Date.parse(store.get(`clinics/${clinic.clinicId}`).validUntil);
  assert.equal(
    extendedMs - Date.parse(verified1.validUntil),
    365 * 86_400_000,
  );

  // 8. Practitioner cap is 10 (admin does not count toward cap); claim merges & overview hides emails
  for (let i = 1; i <= 10; i++) {
    await manageClinicMember.run({
      auth: { uid: "admin-1" },
      data: { action: "add", uid: `prac-${i}` },
    });
  }
  assert.deepEqual(authUsers.get("prac-1").customClaims, {
    customTag: "keep",
    practitioner: true,
  });
  await assert.rejects(
    manageClinicMember.run({
      auth: { uid: "admin-1" },
      data: { action: "add", uid: "prac-11" },
    }),
    (e) => e.code === "failed-precondition",
  );

  const overview = await getClinicOverview.run({ auth: { uid: "admin-1" }, data: {} });
  assert.equal(overview.members.length, 11);
  assert.equal(overview.payments.length, 2);
  for (const m of overview.members) {
    assert.deepEqual(Object.keys(m).sort(), ["role", "uid"]);
    assert.equal(m.email, undefined);
  }

  // 9. askAssistant requires patient's linked practitioner to belong to active clinic
  store.set("users/patient-1", {
    profile: { name: "Pat", consent: true, medGemmaConsent: true, practitionerId: "" },
  });
  await assert.rejects(
    askAssistant.run({ auth: { uid: "patient-1" }, data: { message: "sleep", book: 0 } }),
    (e) => e.code === "failed-precondition",
  );
  // Removing prac-1 blocks patient-1 immediately
  await manageClinicMember.run({
    auth: { uid: "admin-1" },
    data: { action: "remove", uid: "prac-1" },
  });
  assert.equal(authUsers.get("prac-1").customClaims.practitioner, false);
  store.set("users/patient-1", {
    profile: { name: "Pat", consent: true, medGemmaConsent: true, practitionerId: "prac-1" },
  });
  await assert.rejects(
    askAssistant.run({ auth: { uid: "patient-1" }, data: { message: "sleep", book: 0 } }),
    (e) => e.code === "failed-precondition",
  );
});
