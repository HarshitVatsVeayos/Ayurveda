// Use real Firebase client calls, auth tokens and rules against disposable local services.
// Refuse to initialize the Admin SDK until every endpoint is known to be local.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { initializeApp, deleteApp } from "firebase/app";
import {
  getAuth,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
} from "firebase/auth";
import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  terminate,
} from "firebase/firestore";
import {
  getFunctions,
  connectFunctionsEmulator,
  httpsCallable,
} from "firebase/functions";
import { bpiQuestions, assessBpi } from "../shared/bpi.ts";
import { menuIdeas } from "../shared/menu.ts";
import { emptyProfile } from "../shared/domain.ts";
const projectId = "demo-veayos-test";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:18080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:19099");
const require = createRequire(
  new URL("../functions/package.json", import.meta.url),
);
const admin = require("firebase-admin/app");
const { getAuth: adminAuth } = require("firebase-admin/auth");
const { getFirestore: adminDb } = require("firebase-admin/firestore");
const privileged = admin.initializeApp({ projectId });
const clients = [];
// Use separate Firebase app instances so signing in as a reviewer cannot silently replace
// the patient session.
async function client(role) {
  const app = initializeApp(
    { apiKey: "offline-test", projectId, appId: "demo" },
    role,
  );
  const auth = getAuth(app),
    db = getFirestore(app),
    functions = getFunctions(app, "asia-south1");
  connectAuthEmulator(auth, "http://127.0.0.1:19099", {
    disableWarnings: true,
  });
  connectFirestoreEmulator(db, "127.0.0.1", 18080);
  connectFunctionsEmulator(functions, "127.0.0.1", 15001);
  clients.push({ app, db });
  const { user } = await createUserWithEmailAndPassword(
    auth,
    role + "@example.test",
    crypto.randomUUID(),
  );
  return {
    user,
    db,
    call: async (name, data = {}) =>
      (await httpsCallable(functions, name, { timeout: 185000 })(data)).data,
  };
}
try {
  // Exercise normal browser permissions through callable clients. Reserve Admin SDK
  // operations for fixtures and independent state checks.
  const owner = await client("owner"),
    reviewer = await client("reviewer");
  const id = owner.user.uid,
    path = "users/" + id;
  const profile = {
    ...emptyProfile,
    name: "QA",
    age: 32,
    consent: true,
    practitionerId: "",
  };
  await owner.call("saveProfile", profile);
  assert.deepEqual((await getDoc(doc(owner.db, path))).data().profile, profile);
  // Direct unilateral practitionerId assignment must be rejected; sharing requires an invite code.
  await assert.rejects(
    owner.call("saveProfile", { ...profile, practitionerId: reviewer.user.uid }),
    { code: "functions/permission-denied" },
  );
  await assert.rejects(getDoc(doc(reviewer.db, path)), {
    code: "permission-denied",
  });
  await assert.rejects(setDoc(doc(owner.db, path), { name: "Direct write" }), {
    code: "permission-denied",
  });
  await assert.rejects(reviewer.call("listPatients"), {
    code: "functions/permission-denied",
  });
  console.log("Authenticated profile and Firestore isolation passed");
  // Race the last project-wide reservation in real Firestore transactions.
  // No AWS client is created and no prompt is sent in this check.
  const { reserveInference } = require("./lib/functions/src/bedrock.js");
  const backend = adminDb(privileged);
  // Seed an active clinic and linked practitioner for the reviewer account.
  await backend.doc("clinics/demo-clinic").set({
    name: "Demo Clinic",
    adminUid: reviewer.user.uid,
    planStatus: "active",
    validUntil: new Date(Date.now() + 365 * 86400000).toISOString(),
    createdAt: new Date().toISOString(),
  });
  await backend.doc("members/" + reviewer.user.uid).set({
    clinicId: "demo-clinic",
    role: "clinic_admin",
  });
  for (const restrictedPath of [
    "clinics/demo-clinic",
    "members/" + reviewer.user.uid,
    "payments/order_test1",
  ]) {
    await assert.rejects(getDoc(doc(owner.db, restrictedPath)), {
      code: "permission-denied",
    });
    await assert.rejects(
      setDoc(doc(owner.db, restrictedPath), { forged: true }),
      { code: "permission-denied" },
    );
  }
  const daily = backend.doc("inferenceLimits/bedrock");
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(await reserveInference(backend, id), false);
  await owner.call("saveProfile", { ...profile, bedrockConsent: true });
  await daily.set({ day, count: 499 });
  const attempts = await Promise.all([
    reserveInference(backend, id),
    reserveInference(backend, id),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal((await daily.get()).data().count, 500);
  assert.equal(
    (await backend.doc(path + "/limits/bedrock").get()).data().count,
    1,
  );
  await assert.rejects(setDoc(doc(owner.db, daily.path), { day, count: 0 }), {
    code: "permission-denied",
  });
  await assert.rejects(getDoc(doc(owner.db, daily.path)), {
    code: "permission-denied",
  });
  await owner.call("saveProfile", profile);
  await daily.delete();
  assert.equal(await reserveInference(backend, id), false);
  console.log(
    "Bedrock concurrent quota, client isolation and revocation passed",
  );
  // This explicit mode sends only research questions and public passages.
  // Never enable it implicitly when Ollama happens to be running.
  if (process.argv.includes("--live-medgemma")) {
    await adminAuth(privileged).setCustomUserClaims(reviewer.user.uid, {
      practitioner: true,
    });
    await reviewer.user.getIdToken(true);
    const reviewerProfile = {
      ...emptyProfile,
      name: "Reviewer",
      age: 40,
      consent: true,
    };
    await reviewer.call("saveProfile", reviewerProfile);
    await assert.rejects(owner.call("askAssistant", { message: "sleep", book: 0 }), {
      code: "functions/permission-denied",
    });
    const ask = (message) => reviewer.call("askAssistant", { message, book: 0 });
    await assert.rejects(ask("sleep"), {
      code: "functions/failed-precondition",
    });
    await reviewer.call("saveProfile", { ...reviewerProfile, medGemmaConsent: true });
    assert.deepEqual((await ask("zzzzqqqq")).sources, []);
    // Report transport and evidence provenance separately from semantic
    // accuracy. The fixed questions contain no patient information.
    const observations = [];
    for (const topic of ["sleep", "exercise", "milk and honey"]) {
      const start = performance.now();
      const response = await ask(
        "What does the text mention about " +
          topic +
          "? Give one short historical observation.",
      );
      const durationMs = Math.round(performance.now() - start);
      assert.ok(response.sources.length > 0, "No matches for " + topic);
      const quoted = response.sources.filter((s) => s.quotes?.length);
      observations.push({
        topic,
        durationMs,
        quotedSources: quoted.length,
        returnedSources: response.sources.length,
      });
      if (!quoted.length) continue;
      for (const source of response.sources) {
        assert.ok(source.title.startsWith("Carakasaṃhitā"));
        assert.ok(
          response.text.includes("[" + source.id + "]"),
          "Generation withheld for " + topic,
        );
        assert.ok(
          source.quotes?.length > 0 &&
            source.quotes.every((q) => source.text.includes(q)),
        );
      }
      // Only these predefined public prompts are used. Show their answers
      // and exact excerpts together for manual review of the interpretation.
      console.log("Verified source quotes for " + topic, response.text);
      for (const source of response.sources)
        console.log(source.id, source.quotes);
    }
    console.table(observations);
    await reviewer.call("saveProfile", reviewerProfile);
    await assert.rejects(ask("sleep"), {
      code: "functions/failed-precondition",
    });
    assert.equal(
      observations.filter((row) => row.quotedSources > 0).length,
      observations.length,
      "Some probes had no verified generation. Check ollama list, server availability and the returned evidence.",
    );
  }
  // 7/7/7 exercises a balanced label and the distinction between dominant and pattern.
  const answers = Object.fromEntries(bpiQuestions.map((q, i) => [q.id, i % 3]));
  const draft = { [bpiQuestions[0].id]: 0 };
  await owner.call("saveDraft", draft);
  await assert.rejects(owner.call("submitAssessment", draft), {
    code: "functions/invalid-argument",
  });
  const draftRef = doc(owner.db, path + "/state/draft");
  assert.deepEqual((await getDoc(draftRef)).data().answers, draft);
  const a = await owner.call("submitAssessment", answers);
  assert.equal(a.pattern, assessBpi(answers).pattern);
  assert.equal(a.pattern, "Sama");
  assert.equal((await getDoc(draftRef)).exists(), false);
  await owner.call("addCheckIn", {
    sleep: 3,
    energy: 4,
    digestion: 2,
    note: "QA",
  });
  console.log(
    "Draft recovery, model parity, atomic submission and check-in passed",
  );
  await adminAuth(privileged).setCustomUserClaims(reviewer.user.uid, {
    practitioner: true,
    admin: true,
  });
  await reviewer.user.getIdToken(true);
  const firstInvite = await reviewer.call("createPatientInvite");
  await assert.rejects(getDoc(doc(owner.db, "patientInvites/" + firstInvite.code)), {
    code: "permission-denied",
  });
  await owner.call("acceptPatientInvite", { code: firstInvite.code });
  const linkedProfile = { ...profile, practitionerId: reviewer.user.uid };
  const patients = await reviewer.call("listPatients");
  assert.equal(patients.length, 1);
  assert.equal(patients[0].assessments[0].id, a.id);
  const pagedPatients = await reviewer.call("listPatients", {
    paginated: true,
    pageSize: 1,
  });
  assert.equal(pagedPatients.patients.length, 1);
  assert.equal(pagedPatients.nextCursor, null);
  const review = {
    patientId: id,
    assessmentId: a.id,
    note: "QA review",
    status: "Reviewed",
    correctedLabel: "Vata-Pitta",
  };
  // Save a valid draft first. Later changes must win over stale clients.
  const firstMenu = {
    Monday: menuIdeas(profile).Monday,
    Tuesday: "Manual entry",
  };
  await owner.call("saveMenu", { menu: firstMenu, original: {} });
  await assert.rejects(
    owner.call("saveMenu", { menu: { Friday: "old tab" }, original: {} }),
    { code: "functions/aborted" },
  );
  await assert.rejects(
    owner.call("saveMenu", {
      menu: firstMenu,
      original: firstMenu,
      practitionerId: "regrant",
    }),
    { code: "functions/invalid-argument" },
  );
  await owner.call("saveProfile", {
    ...linkedProfile,
    allergies: "example",
    menu: { Tuesday: "old profile" },
  });
  assert.deepEqual(
    (await getDoc(doc(owner.db, path))).data().profile.menu,
    firstMenu,
  );
  await assert.rejects(
    owner.call("saveMenu", { menu: firstMenu, original: firstMenu }),
    { code: "functions/failed-precondition" },
  );
  await owner.call("saveProfile", linkedProfile);
  await reviewer.call("reviewAssessment", {
    ...review,
    dietPlan: "Review meals together",
  });
  await assert.rejects(
    owner.call("saveMenu", { menu: firstMenu, original: firstMenu }),
    { code: "functions/failed-precondition" },
  );
  await owner.call("saveProfile", { ...profile, practitionerId: "" });
  await owner.call("saveMenu", {
    menu: { Tuesday: "Manual entry" },
    original: firstMenu,
  });
  const currentProfile = (await getDoc(doc(owner.db, path))).data().profile;
  assert.equal(currentProfile.practitionerId, "");
  assert.equal(currentProfile.medGemmaConsent, false);
  assert.deepEqual(currentProfile.menu, { Tuesday: "Manual entry" });
  console.log("Menu restrictions, stale edits and sharing revocation passed");
  await assert.rejects(reviewer.call("reviewAssessment", review), {
    code: "functions/permission-denied",
  });
  assert.deepEqual(await reviewer.call("listPatients"), []);
  const data = await owner.call("exportData");
  assert.equal(data.checkins.length, 1);
  assert.equal(data.audit.length, 1);
  assert.equal(data.assessments[0].pattern, a.pattern);
  assert.equal(
    data.assessments[0].review.correctedLabel,
    review.correctedLabel,
  );
  assert.ok(Array.isArray(data.consents) && data.consents.length >= 2);
  // Owner can read consents directly, but cannot create or edit them.
  const consentDocs = await getDocs(collection(owner.db, path + "/consents"));
  assert.equal(consentDocs.size, data.consents.length);
  await assert.rejects(
    setDoc(doc(owner.db, path + "/consents/forged"), {
      purpose: "storage",
      action: "granted",
    }),
    { code: "permission-denied" },
  );
  // Re-link practitioner via invite, withdraw storage consent, verify immediate practitioner & AI block, while export still succeeds.
  const relinkInvite = await reviewer.call("createPatientInvite");
  await owner.call("acceptPatientInvite", { code: relinkInvite.code });
  await owner.call("saveProfile", {
    ...linkedProfile,
    medGemmaConsent: true,
  });
  assert.equal((await reviewer.call("listPatients")).length, 1);
  await owner.call("withdrawConsent", { purpose: "storage" });
  assert.equal((await reviewer.call("listPatients")).length, 0);
  await assert.rejects(reviewer.call("reviewAssessment", review), {
    code: "functions/permission-denied",
  });
  await assert.rejects(
    owner.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/permission-denied" },
  );
  const exportedAfterWithdraw = await owner.call("exportData");
  assert.equal(exportedAfterWithdraw.profile.consent, false);
  assert.equal(exportedAfterWithdraw.profile.practitionerId, "");
  assert.ok(
    exportedAfterWithdraw.consents.some(
      (c) =>
        c.purpose === "storage" &&
        c.action === "withdrawn" &&
        typeof c.recordedAt === "string" &&
        c.noticeVersion === "dpdpa-storage-v1",
    ),
  );
  assert.ok(
    exportedAfterWithdraw.consents.some(
      (c) =>
        c.purpose === "practitioner_sharing" &&
        c.action === "withdrawn" &&
        c.noticeVersion === "dpdpa-sharing-v1",
    ),
  );
  const item = {
    id: "qa",
    title: "QA reference",
    url: "https://example.test/",
    text: "Test reference for the local emulator only.",
    approved: true,
  };
  await reviewer.call("manageKnowledge", item);
  assert.deepEqual(
    (await adminDb(privileged).doc("knowledge/qa").get()).data(),
    item,
  );
  console.log(
    "Practitioner sharing, revocation, review history, export and publishing passed",
  );
  // Only accounts created in this isolated demo run are deleted.
  const clinicAdmin = await client("clinicadmin"),
    clinicStaff = await client("clinicstaff");
  await adminAuth(privileged).setCustomUserClaims(clinicAdmin.user.uid, {
    admin: true,
  });
  await clinicAdmin.user.getIdToken(true);
  const createdClinic = await clinicAdmin.call("createClinic", {
    name: "Emulator Clinic",
  });
  assert.equal(createdClinic.planStatus, "inactive");
  await clinicAdmin.user.getIdToken(true);
  const adminRecord = await adminAuth(privileged).getUser(clinicAdmin.user.uid);
  assert.equal(adminRecord.customClaims.admin, true);
  assert.equal(adminRecord.customClaims.practitioner, true);
  await assert.rejects(clinicAdmin.call("listPatients"), {
    code: "functions/failed-precondition",
  });
  await clinicAdmin.call("manageClinicMember", {
    action: "add",
    uid: clinicStaff.user.uid,
  });
  const overview = await clinicAdmin.call("getClinicOverview");
  assert.equal(overview.role, "clinic_admin");
  assert.equal(overview.members.length, 2);
  for (const m of overview.members) {
    assert.deepEqual(Object.keys(m).sort(), ["role", "uid"]);
  }
  await clinicAdmin.call("manageClinicMember", {
    action: "remove",
    uid: clinicStaff.user.uid,
  });
  const removedStaff = await adminAuth(privileged).getUser(clinicStaff.user.uid);
  assert.equal(removedStaff.customClaims.practitioner, false);
  console.log("Clinic creation, member claims, overview and plan gate passed");

  // Two-clinic scenario: verify Clinic A and Clinic B isolation, role lock, unpaid/expired
  // plan gates, tampered payment rejection, practitioner AI checks, consent withdrawal, and deletion rules.
  const adminA = await client("admina"),
    pracA = await client("praca"),
    patientA = await client("patienta"),
    adminB = await client("adminb"),
    pracB = await client("pracb"),
    patientB = await client("patientb");

  // Ordinary users cannot self-escalate to admin or practitioner, nor forge clinic docs.
  await assert.rejects(
    patientA.call("manageClinicMember", {
      action: "add",
      uid: pracA.user.uid,
    }),
    { code: "functions/permission-denied" },
  );
  await assert.rejects(patientA.call("createClinicOrder"), {
    code: "functions/permission-denied",
  });
  await assert.rejects(patientA.call("listPatients"), {
    code: "functions/permission-denied",
  });
  await assert.rejects(
    patientA.call("manageKnowledge", {
      id: "forged",
      title: "Forged",
      url: "https://example.test/",
      text: "Forged reference must be rejected.",
      approved: true,
    }),
    { code: "functions/permission-denied" },
  );
  await assert.rejects(
    setDoc(doc(patientA.db, "members/" + patientA.user.uid), {
      clinicId: "fake",
      role: "clinic_admin",
    }),
    { code: "permission-denied" },
  );

  const clinicA = await adminA.call("createClinic", { name: "Clinic A" });
  const clinicB = await adminB.call("createClinic", { name: "Clinic B" });
  await adminA.call("manageClinicMember", {
    action: "add",
    uid: pracA.user.uid,
  });
  await adminB.call("manageClinicMember", {
    action: "add",
    uid: pracB.user.uid,
  });
  await Promise.all([
    adminA.user.getIdToken(true),
    pracA.user.getIdToken(true),
    adminB.user.getIdToken(true),
    pracB.user.getIdToken(true),
  ]);
  // A practitioner cannot promote themselves to clinic_admin or touch another clinic's members.
  await assert.rejects(
    pracB.call("manageClinicMember", {
      action: "add",
      uid: patientB.user.uid,
    }),
    { code: "functions/permission-denied" },
  );
  await assert.rejects(
    adminA.call("manageClinicMember", {
      action: "remove",
      uid: pracB.user.uid,
    }),
    { code: "functions/not-found" },
  );

  await patientA.call("saveProfile", {
    ...emptyProfile,
    name: "Patient A",
    age: 31,
    consent: true,
    medGemmaConsent: true,
  });
  await patientB.call("saveProfile", {
    ...emptyProfile,
    name: "Patient B",
    age: 34,
    consent: true,
    medGemmaConsent: true,
  });
  // Unilateral practitioner linking via saveProfile is rejected.
  await assert.rejects(
    patientA.call("saveProfile", {
      ...emptyProfile,
      name: "Patient A",
      age: 31,
      consent: true,
      practitionerId: pracA.user.uid,
    }),
    { code: "functions/permission-denied" },
  );
  const assessA = await patientA.call("submitAssessment", answers);
  const assessB = await patientB.call("submitAssessment", answers);

  await pracA.call("saveProfile", {
    ...emptyProfile,
    name: "Practitioner A",
    age: 35,
    consent: true,
    medGemmaConsent: true,
  });
  await pracB.call("saveProfile", {
    ...emptyProfile,
    name: "Practitioner B",
    age: 36,
    consent: true,
    medGemmaConsent: true,
  });
  // Unpaid clinic is blocked for practitioners (including invites); patients get permission-denied.
  await assert.rejects(pracA.call("listPatients"), {
    code: "functions/failed-precondition",
  });
  await assert.rejects(pracA.call("createPatientInvite"), {
    code: "functions/failed-precondition",
  });
  await assert.rejects(
    pracA.call("reviewAssessment", {
      patientId: patientA.user.uid,
      assessmentId: assessA.id,
      note: "Unpaid",
      status: "Reviewed",
    }),
    { code: "functions/failed-precondition" },
  );
  await assert.rejects(
    pracA.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/failed-precondition" },
  );
  await assert.rejects(
    patientA.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/permission-denied" },
  );

  // Verify server-side enforcement against invalid signatures on both paths; clinics/{id}
  // and payments/{orderId} must stay unchanged after forged verification attempts.
  await backend.doc("payments/order_tamperA").set({
    clinicId: clinicA.clinicId,
    amountPaise: 599900,
    currency: "INR",
    status: "created",
    paymentId: null,
    createdAt: new Date().toISOString(),
  });
  await assert.rejects(
    adminA.call("verifyClinicPayment", {
      orderId: "order_tamperA",
      paymentId: "pay_tamperA",
      signature: "ab".repeat(32),
    }),
    (e) =>
      e.code === "functions/permission-denied" ||
      e.code === "functions/failed-precondition",
  );
  await assert.rejects(
    adminB.call("verifyClinicPayment", {
      orderId: "order_tamperA",
      paymentId: "pay_tamperA",
      signature: "ab".repeat(32),
    }),
    { code: "functions/permission-denied" },
  );
  const webhookRes = await fetch(
    "http://127.0.0.1:15001/demo-veayos-test/asia-south1/razorpayWebhook",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": "cd".repeat(32),
      },
      body: JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: "pay_tamperA",
              order_id: "order_tamperA",
              amount: 599900,
              currency: "INR",
            },
          },
        },
      }),
    },
  );
  assert.ok(webhookRes.status === 401 || webhookRes.status === 500);
  assert.equal(
    (await backend.doc("clinics/" + clinicA.clinicId).get()).data().planStatus,
    "inactive",
  );
  assert.equal(
    (await backend.doc("payments/order_tamperA").get()).data().status,
    "created",
  );

  // Expired clinic plan is blocked too.
  await backend.doc("clinics/" + clinicA.clinicId).update({
    planStatus: "active",
    validUntil: new Date(Date.now() - 86400000).toISOString(),
  });
  await assert.rejects(pracA.call("listPatients"), {
    code: "functions/failed-precondition",
  });
  await assert.rejects(
    pracA.call("reviewAssessment", {
      patientId: patientA.user.uid,
      assessmentId: assessA.id,
      note: "Expired",
      status: "Reviewed",
    }),
    { code: "functions/failed-precondition" },
  );
  await assert.rejects(
    pracA.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/failed-precondition" },
  );
  await assert.rejects(
    patientA.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/permission-denied" },
  );

  // Activate both clinics, invite each patient via single-use code, and verify cross-clinic isolation.
  const futureExpiry = new Date(Date.now() + 365 * 86400000).toISOString();
  await backend.doc("clinics/" + clinicA.clinicId).update({
    planStatus: "active",
    validUntil: futureExpiry,
  });
  await backend.doc("clinics/" + clinicB.clinicId).update({
    planStatus: "active",
    validUntil: futureExpiry,
  });
  const invA = await pracA.call("createPatientInvite");
  const invB = await pracB.call("createPatientInvite");
  await patientA.call("acceptPatientInvite", { code: invA.code });
  await patientB.call("acceptPatientInvite", { code: invB.code });
  const listA = await pracA.call("listPatients");
  const listB = await pracB.call("listPatients");
  assert.deepEqual(
    listA.map((p) => p.uid),
    [patientA.user.uid],
  );
  assert.deepEqual(
    listB.map((p) => p.uid),
    [patientB.user.uid],
  );
  await assert.rejects(
    pracA.call("reviewAssessment", {
      patientId: patientB.user.uid,
      assessmentId: assessB.id,
      note: "Cross-clinic attempt",
      status: "Reviewed",
    }),
    { code: "functions/permission-denied" },
  );
  await assert.rejects(
    pracB.call("reviewAssessment", {
      patientId: patientA.user.uid,
      assessmentId: assessA.id,
      note: "Cross-clinic attempt",
      status: "Reviewed",
    }),
    { code: "functions/permission-denied" },
  );
  await pracA.call("reviewAssessment", {
    patientId: patientA.user.uid,
    assessmentId: assessA.id,
    note: "Clinic A review",
    status: "Reviewed",
  });

  // Practitioner AI checks: active clinic with AI consent allowed (even without practitionerId);
  // without AI consent denied; removed practitioner immediately denied; patient always denied.
  assert.deepEqual(
    (await pracA.call("askAssistant", { message: "zzzzqqqq", book: 0 })).sources,
    [],
  );
  await pracA.call("withdrawConsent", { purpose: "medgemma" });
  await assert.rejects(
    pracA.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/failed-precondition" },
  );
  await adminB.call("manageClinicMember", {
    action: "remove",
    uid: pracB.user.uid,
  });
  await assert.rejects(
    pracB.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/permission-denied" },
  );

  // Withdrawn storage consent immediately blocks Clinic A practitioner access and clears practitionerId.
  await patientA.call("withdrawConsent", { purpose: "storage" });
  const patientAProfile = (
    await backend.doc("users/" + patientA.user.uid).get()
  ).data().profile;
  assert.equal(patientAProfile.consent, false);
  assert.equal(patientAProfile.practitionerId, "");
  assert.deepEqual(await pracA.call("listPatients"), []);
  await assert.rejects(
    pracA.call("reviewAssessment", {
      patientId: patientA.user.uid,
      assessmentId: assessA.id,
      note: "After withdrawal",
      status: "Reviewed",
    }),
    { code: "functions/permission-denied" },
  );
  await assert.rejects(
    patientA.call("askAssistant", { message: "sleep", book: 0 }),
    { code: "functions/permission-denied" },
  );

  // Finding 4: active clinic_admin cannot delete account; practitioner delete removes members/{uid}.
  await assert.rejects(adminA.call("deleteAccount"), {
    code: "functions/failed-precondition",
  });
  await pracA.call("deleteAccount");
  assert.equal(
    (await backend.doc("members/" + pracA.user.uid).get()).exists,
    false,
  );
  console.log(
    "Two-clinic isolation, role lock, unpaid/expired blocks, tampered payment and consent withdrawal passed",
  );

  await owner.call("deleteAccount");
  await assert.rejects(adminAuth(privileged).getUser(id), {
    code: "auth/user-not-found",
  });
  assert.equal((await adminDb(privileged).doc(path).get()).exists, false);
  assert.equal(
    (await adminDb(privileged).doc(path).listCollections()).length,
    0,
  );
  console.log("Account and nested record deletion passed");
} finally {
  for (const { app, db } of clients) {
    await terminate(db);
    await deleteApp(app);
  }
  await admin.deleteApp(privileged);
}
