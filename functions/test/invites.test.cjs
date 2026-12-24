// Unit tests for Patient-Practitioner invite code generation, acceptance, revocation,
// active-clinic enforcement, and saveProfile protection against unilateral linking.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.FUNCTIONS_EMULATOR = "true";

test("patient invite lifecycle, security checks, and consent audit logging", async () => {
  const {
    saveProfile,
    createPatientInvite,
    acceptPatientInvite,
    revokePatientInvite,
    listPatients,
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

  // Seed clinic (initially inactive), practitioner, and second practitioner.
  store.set("clinics/c1", {
    name: "Clinic One",
    adminUid: "prac-1",
    planStatus: "inactive",
    validUntil: "",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  store.set("members/prac-1", { clinicId: "c1", role: "clinic_admin" });
  store.set("clinics/c2", {
    name: "Clinic Two",
    adminUid: "prac-2",
    planStatus: "active",
    validUntil: "2099-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  store.set("members/prac-2", { clinicId: "c2", role: "clinic_admin" });

  // Inactive clinic practitioner cannot create a patient invite.
  await assert.rejects(
    createPatientInvite.run({
      auth: { uid: "prac-1", token: { practitioner: true } },
      data: {},
    }),
    (e) => e.code === "failed-precondition",
  );

  // Activate clinic 1 and create an invite.
  store.set("clinics/c1", {
    ...store.get("clinics/c1"),
    planStatus: "active",
    validUntil: "2099-01-01T00:00:00.000Z",
  });
  const inv1 = await createPatientInvite.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: {},
  });
  assert.match(inv1.code, /^[A-Z0-9]{10}$/);

  // Patient without saved profile + storage consent cannot accept invite.
  await assert.rejects(
    acceptPatientInvite.run({
      auth: { uid: "pat-1" },
      data: { code: inv1.code.toLowerCase() },
    }),
    (e) => e.code === "failed-precondition",
  );

  // Save patient profile with consent, then accept invite.
  await saveProfile.run({
    auth: { uid: "pat-1" },
    data: {
      name: "Patient One",
      age: 30,
      diet: "Vegetarian",
      allergies: "",
      history: "",
      practitionerId: "",
      consent: true,
      medGemmaConsent: false,
      bedrockConsent: false,
    },
  });

  // Unilateral practitionerId write in saveProfile must fail.
  await assert.rejects(
    saveProfile.run({
      auth: { uid: "pat-1" },
      data: {
        name: "Patient One",
        age: 30,
        diet: "Vegetarian",
        allergies: "",
        history: "",
        practitionerId: "prac-2",
        consent: true,
        medGemmaConsent: false,
        bedrockConsent: false,
      },
    }),
    (e) => e.code === "permission-denied",
  );

  // Practitioner cannot accept their own invite.
  await assert.rejects(
    acceptPatientInvite.run({
      auth: { uid: "prac-1", token: { practitioner: true } },
      data: { code: inv1.code },
    }),
    (e) => e.code === "invalid-argument",
  );

  // Accept invite (case-insensitive trimmed code works).
  const accepted = await acceptPatientInvite.run({
    auth: { uid: "pat-1" },
    data: { code: `  ${inv1.code.toLowerCase()} ` },
  });
  assert.deepEqual(accepted, { ok: true, practitionerId: "prac-1" });
  assert.equal(store.get("users/pat-1").profile.practitionerId, "prac-1");
  assert.equal(store.get(`patientInvites/${inv1.code}`).status, "accepted");

  const consentEvents = [...store.entries()]
    .filter(([k]) => k.startsWith("users/pat-1/consents/"))
    .map(([, v]) => [v.purpose, v.action]);
  assert.deepEqual(consentEvents, [
    ["storage", "granted"],
    ["practitioner_sharing", "granted"],
  ]);

  // Single-use: reusing accepted invite fails.
  await assert.rejects(
    acceptPatientInvite.run({
      auth: { uid: "pat-1" },
      data: { code: inv1.code },
    }),
    (e) => e.code === "failed-precondition",
  );

  // Practitioner lists patient now.
  const listed = await listPatients.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: {},
  });
  assert.equal(listed.length, 1);

  // Saving unrelated profile fields preserves linked practitionerId.
  await saveProfile.run({
    auth: { uid: "pat-1" },
    data: {
      name: "Patient One Renamed",
      age: 30,
      diet: "Vegan",
      allergies: "",
      history: "",
      practitionerId: "prac-1",
      consent: true,
      medGemmaConsent: false,
      bedrockConsent: false,
    },
  });
  assert.equal(store.get("users/pat-1").profile.practitionerId, "prac-1");

  // Revocation: another practitioner cannot revoke prac-1's invite; prac-1 can revoke it.
  const inv2 = await createPatientInvite.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: {},
  });
  await assert.rejects(
    revokePatientInvite.run({
      auth: { uid: "prac-2", token: { practitioner: true } },
      data: { code: inv2.code },
    }),
    (e) => e.code === "permission-denied",
  );
  await revokePatientInvite.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: { code: inv2.code },
  });
  await assert.rejects(
    acceptPatientInvite.run({
      auth: { uid: "pat-1" },
      data: { code: inv2.code },
    }),
    (e) => e.code === "failed-precondition",
  );

  // Invite from a practitioner whose clinic expires cannot be accepted.
  const inv3 = await createPatientInvite.run({
    auth: { uid: "prac-1", token: { practitioner: true } },
    data: {},
  });
  store.set("clinics/c1", {
    ...store.get("clinics/c1"),
    validUntil: "2020-01-01T00:00:00.000Z",
  });
  await assert.rejects(
    acceptPatientInvite.run({
      auth: { uid: "pat-1" },
      data: { code: inv3.code },
    }),
    (e) => e.code === "failed-precondition",
  );

  // Patient can clear practitionerId directly via saveProfile without needing an invite.
  await saveProfile.run({
    auth: { uid: "pat-1" },
    data: {
      name: "Patient One Renamed",
      age: 30,
      diet: "Vegan",
      allergies: "",
      history: "",
      practitionerId: "",
      consent: true,
      medGemmaConsent: false,
      bedrockConsent: false,
    },
  });
  assert.equal(store.get("users/pat-1").profile.practitionerId, "");
});
