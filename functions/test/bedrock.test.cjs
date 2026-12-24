// Exercise the production callable without credentials, patient records or network access.
const test = require("node:test");
const assert = require("node:assert/strict");
delete process.env.FUNCTIONS_EMULATOR;
process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.BEDROCK_ROLE_ARN =
  "arn:aws:iam::123456789012:role/veayos-assistant-123456789012";
const { BedrockRuntimeClient } = require("@aws-sdk/client-bedrock-runtime");
const { Compute } = require("google-auth-library");
const { STSClient } = require("@aws-sdk/client-sts");
const { askAssistant } = require("../lib/functions/src/index.js");
const { reserveInference } = require("../lib/functions/src/bedrock.js");
const db = require("firebase-admin/firestore").getFirestore();
const profile = {
  name: "PRIVATE_NAME",
  history: "PRIVATE_HISTORY",
  consent: true,
  medGemmaConsent: true,
};
const activeClinic = {
  name: "Test Clinic",
  adminUid: "admin-1",
  planStatus: "active",
  validUntil: "2099-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const activeMember = { clinicId: "clinic-1", role: "practitioner" };
const snap = (value) => ({ data: () => value });
// Keep counter state across calls to test allowance exhaustion and rollover without
// committing documents.
const counters = new Map();
db.doc = (path) => ({
  path,
  get: async () =>
    path === "members/private-uid"
      ? snap(activeMember)
      : path === "clinics/clinic-1"
        ? snap(activeClinic)
        : path.startsWith("users/")
          ? snap({ profile })
          : snap(undefined),
});
db.runTransaction = async (work) =>
  work({
    get: async () => snap(),
    getAll: async (owner, ...refs) => [
      snap({ profile }),
      ...refs.map((r) => snap(counters.get(r.path))),
    ],
    set: (ref, value) => counters.set(ref.path, value),
  });
// Exercise the callable boundary with an explicit provider. A legacy request must fail
// before STS or inference is reached.
const ask = (provider = "bedrock") =>
  askAssistant.run({
    auth: { uid: "private-uid", token: { practitioner: true } },
    data: { message: "sleep", book: 0, provider },
  });
test("only fresh consent allows bounded regional inference with short-lived credentials", async () => {
  let calls = 0,
    response,
    request,
    session,
    audience;
  Compute.prototype.fetchIdToken = async (role) => {
    audience = role;
    return "mock-oidc";
  };
  STSClient.prototype.send = async (cmd) => {
    session = cmd.input;
    return {
      Credentials: {
        AccessKeyId: "key",
        SecretAccessKey: "secret",
        SessionToken: "session",
        Expiration: new Date(Date.now() + 900000),
      },
    };
  };
  BedrockRuntimeClient.prototype.send = async function (cmd) {
    calls++;
    request = cmd.input;
    await this.config.credentials();
    if (response === "error") throw Error("PRIVATE_ERROR");
    const { excerpts } = JSON.parse(
      request.messages[0].content[0].text.split("\n").at(-1),
    );
    return {
      stopReason: response === "truncated" ? "max_tokens" : "end_turn",
      output: {
        message: {
          content: [
            {
              text: response ?? JSON.stringify({ sourceIds: [excerpts[0].id] }),
            },
          ],
        },
      },
    };
  };
  await assert.rejects(ask(), { code: "failed-precondition" });
  profile.bedrockConsent = true;
  await assert.rejects(ask("medgemma"), { code: "failed-precondition" });
  assert.equal(calls, 0);
  const result = await ask();
  assert.ok(result.sources[0].quotes?.length);
  assert.equal(request.modelId, "google.gemma-3-12b-it");
  assert.equal(request.inferenceConfig.maxTokens, 96);
  assert.doesNotMatch(JSON.stringify(request), /PRIVATE|private-uid/);
  assert.equal(session.RoleArn, process.env.BEDROCK_ROLE_ARN);
  assert.equal(session.WebIdentityToken, "mock-oidc");
  assert.equal(session.DurationSeconds, 900);
  assert.equal(audience, session.RoleArn);
  for (response of [
    '{"sourceIds":["fake"]}',
    "truncated",
    "injected claim",
    "error",
  ]) {
    const answer = await ask();
    assert.match(answer.text, /No verifiable|Showing references only/);
    assert.doesNotMatch(answer.text, /PRIVATE|injected/);
  }
  assert.equal(calls, 5);
  const day = new Date().toISOString().slice(0, 10);
  const globalKey = "inferenceLimits/bedrock",
    clinicKey = "clinics/clinic-1/limits/bedrock",
    userKey = "users/private-uid/limits/bedrock";
  counters.set(userKey, { day, count: 25 });
  assert.match((await ask()).text, /daily allowance/);
  counters.set(userKey, { day, count: 1 });
  counters.set(clinicKey, { day, count: 100 });
  assert.match((await ask()).text, /daily allowance/);
  counters.set(clinicKey, { day, count: 1 });
  counters.set(globalKey, { day, count: 500 });
  assert.match((await ask()).text, /daily allowance/);
  assert.equal(calls, 5);
  assert.equal(counters.get(userKey).count, 1);
  assert.equal(counters.get(clinicKey).count, 1);
  counters.set(globalKey, { day: "2000-01-01", count: 500 });
  profile.bedrockConsent = false;
  assert.equal(await reserveInference(db, "private-uid", "clinic-1"), false);
  profile.bedrockConsent = true;
  assert.equal(await reserveInference(db, "private-uid", "clinic-1"), true);
  assert.equal(counters.get(globalKey).count, 1);
  assert.equal(counters.get(clinicKey).count, 2);
});
