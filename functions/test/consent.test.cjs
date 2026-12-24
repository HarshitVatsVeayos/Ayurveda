// Unit tests for DPDPA consent history logging, one-click storage/sharing/AI consent
// withdrawal, immediate practitioner/AI blocking, and post-withdrawal data export.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.FUNCTIONS_EMULATOR = "true";

test("saveProfile and withdrawConsent log immutable events and storage withdrawal blocks sharing and AI", async () => {
  const {
    saveProfile,
    withdrawConsent,
    createPatientInvite,
    acceptPatientInvite,
    listPatients,
    reviewAssessment,
    askAssistant,
    exportData,
  } = require("../lib/functions/src/index.js");

  const store = new Map();
  let seq = 0;
  const db = require("firebase-admin/firestore").getFirestore();

  const makeSnap = (path) => ({
    id: path.split("/").at(-1),
    exists: store.has(path),
    data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined),
  });

  const queryCollection = (col, filters = []) => ({
    where: (field, op, value) =>
      queryCollection(col, [...filters, { field, op, value }]),
    orderBy: () => queryCollection(col, filters),
    limit: () => queryCollection(col, filters),
    get: async () => {
      const docs = [];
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
    collection: (sub) => db.collection(`${path}/${sub}`),
  });
  db.collection = (col) => ({
    ...queryCollection(col),
    doc: () => {
      const id = `evt_${++seq}`;
      return { id, path: `${col}/${id}` };
    },
  });
  db.runTransaction = async (work) =>
    work({
      get: async (target) => (target.get ? target.get() : makeSnap(target.path)),
      create: (ref, val) => store.set(ref.path, structuredClone(val)),
      set: (ref, val, opts) => {
        const prev = opts?.merge ? (store.get(ref.path) ?? {}) : {};
        store.set(ref.path, { ...prev, ...structuredClone(val) });
      },
      update: (ref, patch) => {
        const current = structuredClone(store.get(ref.path) ?? {});
        for (const [k, v] of Object.entries(patch)) {
          if (k.startsWith("profile.")) {
            current.profile = current.profile ?? {};
            current.profile[k.slice(8)] = v;
          } else {
            current[k] = v;
          }
        }
        store.set(ref.path, current);
      },
    });

  store.set("clinics/c1", {
    name: "Clinic",
    adminUid: "prac-1",
    planStatus: "active",
    validUntil: "2099-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  store.set("members/prac-1", { clinicId: "c1", role: "clinic_admin" });
  store.set("users/u1/assessments/a1", { id: "a1", createdAt: "2026-01-02T00:00:00.000Z" });

  await saveProfile.run({
    auth: { uid: "u1" },
    data: {
      name: "Test",
      age: 30,
      diet: "Vegetarian",
      allergies: "",
      history: "",
      practitionerId: "",
      consent: true,
      medGemmaConsent: true,
      bedrockConsent: false,
    },
  });

  // Unilateral practitioner linking via saveProfile is rejected; must use an invite code.
  await assert.rejects(
    saveProfile.run({
      auth: { uid: "u1" },
      data: {
        name: "Test",
        age: 30,
        diet: "Vegetarian",
        allergies: "",
        history: "",
        practitionerId: "prac-1",
        consent: true,
        medGemmaConsent: true,
        bedrockConsent: false,
      },
    }),
    (e) => e.code === "permission-denied",
  );

  const inv = await createPatientInvite.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: {},
  });
  await acceptPatientInvite.run({
    auth: { uid: "u1" },
    data: { code: inv.code },
  });

  // Unrelated saveProfile emits no duplicate consent entries while preserving practitionerId.
  await saveProfile.run({
    auth: { uid: "u1" },
    data: {
      name: "Test Updated",
      age: 30,
      diet: "Vegan",
      allergies: "",
      history: "",
      practitionerId: "prac-1",
      consent: true,
      medGemmaConsent: true,
      bedrockConsent: false,
    },
  });

  const granted = [...store.entries()]
    .filter(([k]) => k.startsWith("users/u1/consents/"))
    .map(([, v]) => v);
  assert.equal(granted.length, 3);
  assert.deepEqual(
    granted.map((e) => [e.purpose, e.action]),
    [
      ["storage", "granted"],
      ["medgemma", "granted"],
      ["practitioner_sharing", "granted"],
    ],
  );
  for (const e of granted) {
    assert.ok(typeof e.noticeVersion === "string" && e.noticeVersion.length > 0);
    assert.ok(e.recordedAt !== undefined);
  }

  // Withdraw storage consent in one click.
  await withdrawConsent.run({
    auth: { uid: "u1" },
    data: { purpose: "storage" },
  });
  // Idempotent second call creates no duplicate withdrawal record.
  await withdrawConsent.run({
    auth: { uid: "u1" },
    data: { purpose: "storage" },
  });

  const allConsents = [...store.entries()]
    .filter(([k]) => k.startsWith("users/u1/consents/"))
    .map(([, v]) => v);
  assert.equal(allConsents.length, 5);
  assert.deepEqual(
    allConsents.slice(3).map((e) => [e.purpose, e.action]),
    [
      ["storage", "withdrawn"],
      ["practitioner_sharing", "withdrawn"],
    ],
  );

  // Practitioner access and AI use are immediately blocked.
  const patients = await listPatients.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: {},
  });
  assert.equal(patients.length, 0);

  await assert.rejects(
    reviewAssessment.run({
      auth: { uid: "prac-1", token: { practitioner: true } },
      data: {
        patientId: "u1",
        assessmentId: "a1",
        note: "Test",
        status: "Reviewed",
      },
    }),
    (e) => e.code === "permission-denied",
  );

  await assert.rejects(
    askAssistant.run({
      auth: { uid: "u1", token: {} },
      data: { message: "sleep" },
    }),
    (e) => e.code === "permission-denied",
  );

  // Practitioner whose own storage consent is withdrawn is also blocked from askAssistant.
  await saveProfile.run({
    auth: { uid: "prac-1" },
    data: {
      name: "Practitioner",
      age: 35,
      diet: "Vegetarian",
      allergies: "",
      history: "",
      practitionerId: "",
      consent: true,
      medGemmaConsent: true,
      bedrockConsent: false,
    },
  });
  await withdrawConsent.run({
    auth: { uid: "prac-1" },
    data: { purpose: "storage" },
  });
  await assert.rejects(
    askAssistant.run({
      auth: { uid: "prac-1", token: { practitioner: true } },
      data: { message: "sleep" },
    }),
    (e) => e.code === "failed-precondition",
  );

  // Data export still works after storage consent withdrawal and clears practitionerId.
  const exported = await exportData.run({ auth: { uid: "u1" }, data: {} });
  assert.equal(exported.profile.consent, false);
  assert.equal(exported.profile.practitionerId, "");
  assert.equal(exported.consents.length, 5);
});
