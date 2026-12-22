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
  doc,
  getDoc,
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
    practitionerId: reviewer.user.uid,
  };
  await owner.call("saveProfile", profile);
  assert.deepEqual((await getDoc(doc(owner.db, path))).data().profile, profile);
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
  await daily.set({ day, count: 99 });
  const attempts = await Promise.all([
    reserveInference(backend, id),
    reserveInference(backend, id),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal((await daily.get()).data().count, 100);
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
    const ask = (message) => owner.call("askAssistant", { message, book: 0 });
    await assert.rejects(ask("sleep"), {
      code: "functions/failed-precondition",
    });
    await owner.call("saveProfile", { ...profile, medGemmaConsent: true });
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
    await owner.call("saveProfile", profile);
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
  const patients = await reviewer.call("listPatients");
  assert.equal(patients.length, 1);
  assert.equal(patients[0].assessments[0].id, a.id);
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
    ...profile,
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
  await owner.call("saveProfile", profile);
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
