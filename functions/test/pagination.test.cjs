// Unit tests for cursor pagination across listPatients, getClinicOverview payments, and exportData.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.FUNCTIONS_EMULATOR = "true";

test("listPatients, getClinicOverview payments, and exportData support cursor pagination", async () => {
  const {
    listPatients,
    getClinicOverview,
    exportData,
  } = require("../lib/functions/src/index.js");

  const store = new Map();
  const db = require("firebase-admin/firestore").getFirestore();

  const makeSnap = (path) => ({
    id: path.split("/").at(-1),
    exists: store.has(path),
    data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined),
  });

  const runQuery = (col, filters = [], orderField = null, afterId = null, max = null) => ({
    doc: (id) => db.doc(`${col}/${id}`),
    where: (field, op, value) =>
      runQuery(col, [...filters, { field, op, value }], orderField, afterId, max),
    orderBy: (field) => runQuery(col, filters, field, afterId, max),
    startAfter: (snap) => runQuery(col, filters, orderField, snap.id, max),
    limit: (n) => runQuery(col, filters, orderField, afterId, n),
    get: async () => {
      let docs = [];
      for (const [path, data] of store.entries()) {
        if (!path.startsWith(col + "/")) continue;
        if (path.slice(col.length + 1).includes("/")) continue;
        const ok = filters.every((f) => {
          const val = f.field.split(".").reduce((o, k) => o?.[k], data);
          return f.op === "==" && val === f.value;
        });
        if (ok) {
          docs.push({
            id: path.split("/").at(-1),
            data: () => structuredClone(data),
            ref: db.doc(path),
          });
        }
      }
      if (orderField === "__name__") {
        docs.sort((a, b) => a.id.localeCompare(b.id));
      }
      if (afterId) {
        const idx = docs.findIndex((d) => d.id === afterId);
        docs = idx >= 0 ? docs.slice(idx + 1) : docs;
      }
      if (typeof max === "number") docs = docs.slice(0, max);
      return { docs, size: docs.length };
    },
  });

  db.doc = (path) => ({
    path,
    get: async () => makeSnap(path),
    collection: (sub) => db.collection(`${path}/${sub}`),
  });
  db.collection = (col) => runQuery(col);
  db.runTransaction = async (work) =>
    work({
      get: async (target) => (target.get ? target.get() : makeSnap(target.path)),
      set: (ref, val) => store.set(ref.path, structuredClone(val)),
    });

  store.set("clinics/c1", {
    name: "Clinic",
    adminUid: "prac-1",
    planStatus: "active",
    validUntil: "2099-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  store.set("members/prac-1", { clinicId: "c1", role: "clinic_admin" });

  // Seed 3 linked patients + checkins + 3 payments.
  for (const pid of ["pat-a", "pat-b", "pat-c"]) {
    store.set(`users/${pid}`, {
      profile: { name: pid, consent: true, practitionerId: "prac-1" },
    });
    store.set(`users/${pid}/assessments/a1`, { id: "a1", createdAt: "2026-01-01T00:00:00.000Z" });
  }
  for (const cid of ["chk-1", "chk-2", "chk-3"]) {
    store.set(`users/pat-a/checkins/${cid}`, { id: cid, sleep: 4, energy: 4, digestion: 4 });
  }
  store.set("payments/order_1", {
    clinicId: "c1",
    amountPaise: 599900,
    currency: "INR",
    status: "paid",
    paymentId: "pay_1",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  store.set("payments/order_2", {
    clinicId: "c1",
    amountPaise: 599900,
    currency: "INR",
    status: "paid",
    paymentId: "pay_2",
    createdAt: "2026-01-02T00:00:00.000Z",
  });
  store.set("payments/order_3", {
    clinicId: "c1",
    amountPaise: 599900,
    currency: "INR",
    status: "paid",
    paymentId: "pay_3",
    createdAt: "2026-01-03T00:00:00.000Z",
  });

  // 1. Paginated listPatients
  const pPage1 = await listPatients.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: { paginated: true, pageSize: 2 },
  });
  assert.deepEqual(
    pPage1.patients.map((p) => p.uid),
    ["pat-a", "pat-b"],
  );
  assert.equal(pPage1.nextCursor, "pat-b");

  const pPage2 = await listPatients.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: { paginated: true, pageSize: 2, cursor: pPage1.nextCursor },
  });
  assert.deepEqual(
    pPage2.patients.map((p) => p.uid),
    ["pat-c"],
  );
  assert.equal(pPage2.nextCursor, null);

  // 2. Paginated getClinicOverview payments
  const payPage1 = await getClinicOverview.run({
    auth: { uid: "prac-1" },
    data: { paymentsLimit: 2 },
  });
  assert.deepEqual(
    payPage1.payments.map((p) => p.orderId),
    ["order_3", "order_2"],
  );
  assert.equal(payPage1.paymentsNextCursor, "order_2");

  const payPage2 = await getClinicOverview.run({
    auth: { uid: "prac-1" },
    data: { paymentsLimit: 2, paymentsCursor: payPage1.paymentsNextCursor },
  });
  assert.deepEqual(
    payPage2.payments.map((p) => p.orderId),
    ["order_1"],
  );
  assert.equal(payPage2.paymentsNextCursor, null);

  // 3. Paginated exportData subcollection
  const exp1 = await exportData.run({
    auth: { uid: "pat-a" },
    data: { collection: "checkins", pageSize: 2 },
  });
  assert.deepEqual(
    exp1.items.map((x) => x.id),
    ["chk-1", "chk-2"],
  );
  assert.equal(exp1.nextCursor, "chk-2");

  const exp2 = await exportData.run({
    auth: { uid: "pat-a" },
    data: { collection: "checkins", pageSize: 2, cursor: exp1.nextCursor },
  });
  assert.deepEqual(
    exp2.items.map((x) => x.id),
    ["chk-3"],
  );
  assert.equal(exp2.nextCursor, null);
});
