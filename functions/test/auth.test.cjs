const test = require("node:test");
const assert = require("node:assert/strict");
// Run handlers directly to check early authorization failures without using real records.
process.env.GCLOUD_PROJECT = "demo-prakriti";
const endpoints = require("../lib/functions/src/index.js");
for (const name of [
  "saveProfile",
  "saveMenu",
  "saveDraft",
  "submitAssessment",
  "addCheckIn",
  "askAssistant",
  "listReferences",
  "listPatients",
  "reviewAssessment",
  "manageKnowledge",
  "exportData",
  "deleteAccount",
  "createClinic",
  "getClinicOverview",
  "createClinicOrder",
  "verifyClinicPayment",
  "manageClinicMember",
  "withdrawConsent",
  "createPatientInvite",
  "acceptPatientInvite",
  "revokePatientInvite",
]) {
  test(`${name} rejects unauthenticated requests before data access`, async () => {
    await assert.rejects(
      endpoints[name].run({ data: {} }),
      (e) => e.code === "unauthenticated",
    );
  });
}
// An authenticated session alone grants neither practitioner nor knowledge publishing
// privileges.
for (const name of [
  "askAssistant",
  "listPatients",
  "reviewAssessment",
  "manageKnowledge",
  "createPatientInvite",
  "revokePatientInvite",
]) {
  test(`${name} rejects an ordinary user`, async () => {
    await assert.rejects(
      endpoints[name].run({
        data: {},
        auth: { uid: "sample-user", token: {} },
      }),
      (e) => e.code === "permission-denied",
    );
  });
}
