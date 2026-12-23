// Exercise the compiled callable with the packaged corpus, replacing only HTTP and Firestore.
const test = require("node:test");
const assert = require("node:assert/strict");
process.env.GCLOUD_PROJECT = "demo-prakriti";
process.env.FUNCTIONS_EMULATOR = "true";
let medGemmaConsent = false,
  calls = 0;
globalThis.fetch = async (url, init) => {
  calls++;
  assert.equal(url, "http://127.0.0.1:11434/api/chat");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Authorization, undefined);
  // Inspect the outbound request before constructing a reply so a profile leak fails even
  // when all returned citations look valid.
  const body = JSON.parse(init.body);
  assert.equal(body.model, "medgemma1.5:4b");
  assert.equal(body.stream, false);
  assert.ok(!init.body.includes("PRIVATE_PROFILE"));
  const { question, excerpts } = JSON.parse(body.messages[1].content);
  assert.deepEqual(
    body.format.properties.sourceIds.items.enum,
    excerpts.map((s) => s.id),
  );
  assert.ok(
    excerpts.length &&
      excerpts.every(
        (s) => s.quotes.length <= 2 && s.quotes.every((q) => q.length <= 180),
      ),
  );
  if (calls === 3) {
    assert.equal(question, "digestion");
    assert.ok(
      excerpts.some((s) => s.meanings.some((m) => m.gloss === "digestion")),
    );
  } else {
    assert.equal(question, "sleep");
    assert.ok(excerpts.every((s) => s.title.startsWith("Carakasaṃhitā")));
  }
  // Simulate an upstream failure containing private diagnostic text. Only the generic
  // fallback should reach the browser.
  if (calls === 4) throw Error("PRIVATE_ENDPOINT_ERROR");
  return Response.json({
    model: body.model,
    done: true,
    done_reason: "stop",
    message: {
      content: JSON.stringify({
        sourceIds: [calls === 2 ? "dcs999999" : excerpts[0].id],
      }),
    },
  });
};
const { askAssistant } = require("../lib/functions/src/index.js");
const db = require("firebase-admin/firestore").getFirestore();
db.doc = (path) => ({
  get: async () => ({
    data: () =>
      path === "members/test"
        ? { clinicId: "clinic-1", role: "practitioner" }
        : path === "clinics/clinic-1"
          ? {
              name: "Test Clinic",
              adminUid: "admin-1",
              planStatus: "active",
              validUntil: "2099-01-01T00:00:00.000Z",
              createdAt: "2026-01-01T00:00:00.000Z",
            }
          : path.startsWith("users/")
            ? {
                profile: {
                  name: "PRIVATE_PROFILE",
                  consent: true,
                  aiConsent: true,
                  medGemmaConsent,
                },
              }
            : undefined,
  }),
});
db.runTransaction = async (work) =>
  work({ get: async () => ({ data: () => undefined }), set: () => {} });
db.collection = () => ({
  where: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
});
test("consent, retrieval, MedGemma context isolation and citation gating", async () => {
  const ask = (message) =>
    askAssistant.run({
      auth: { uid: "test", token: { practitioner: true } },
      data: { message, book: 0 },
    });
  await assert.rejects(
    askAssistant.run({ auth: { uid: "patient", token: {} }, data: { message: "sleep", book: 0 } }),
    (e) => e.code === "permission-denied",
  );
  await assert.rejects(ask("sleep"), (e) => e.code === "failed-precondition");
  medGemmaConsent = true;
  assert.equal((await ask("zzzzqqqq")).sources.length, 0);
  assert.equal(calls, 0);
  const result = await ask("sleep");
  assert.ok(
    result.text.includes("sleep") &&
      result.text.includes("[" + result.sources[0].id + "]"),
  );
  assert.ok(result.sources[0].text.includes(result.sources[0].quotes[0]));
  assert.match((await ask("sleep")).text, /No verifiable citation/);
  const annotated = await askAssistant.run({
    auth: { uid: "test", token: { practitioner: true } },
    data: { message: "digestion" },
  });
  assert.equal(annotated.sources[0].evidence[0].gloss, "digestion");
  assert.equal(calls, 3);
  const offline = await ask("sleep");
  assert.match(offline.text, /Showing references only/);
  assert.ok(offline.sources.length > 0);
  assert.ok(!JSON.stringify(offline).includes("PRIVATE_ENDPOINT_ERROR"));
  assert.equal(calls, 4);
});

test("each statement needs an exact quote from its own source", () => {
  const { verifyAnswer } = require("../lib/functions/src/grounding.js");
  const references = [
    { id: "dcs1", text: "First excerpt with enough context." },
    { id: "dcs2", text: "Second distinct passage." },
  ];
  const valid = {
    statement: "One observation.",
    sourceId: "dcs1",
    quote: "First excerpt with enough",
  };
  const encode = (...statements) => JSON.stringify({ statements });
  const answer = verifyAnswer(encode(valid), references);
  assert.equal(answer.text, "One observation. [dcs1]");
  assert.deepEqual(answer.sources[0].quotes, [valid.quote]);
  for (const invalid of [
    "invalid",
    "[]",
    encode(),
    encode({ ...valid, sourceId: "dcs2" }),
    encode({ ...valid, quote: "First" }),
    encode({ ...valid, quote: "Fabricated material." }),
    encode({ ...valid, statement: "Unsafe [fake]" }),
    encode({ ...valid, statement: "See https://example.org" }),
    encode(valid, { ...valid, sourceId: "unknown" }),
    encode({ ...valid, url: "https://example.org" }),
  ]) {
    const result = verifyAnswer(invalid, references);
    assert.match(result.text, /No verifiable citation/);
    assert.deepEqual(result.sources, references);
  }
});

test("local inference rejects incomplete or foreign outputs", async () => {
  const {
    askMedGemma,
    defaultModel,
  } = require("../lib/functions/src/grounding.js");
  const context = [
    { id: "ref", title: "source", text: "A passage with enough text." },
  ];
  const ask = () => askMedGemma("test", context);
  let payload;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "http://127.0.0.1:11434/api/chat");
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.redirect, "error");
    return Response.json(payload);
  };
  const valid = {
    model: defaultModel,
    done: true,
    done_reason: "stop",
    message: {
      content: JSON.stringify({
        sourceIds: ["ref"],
      }),
    },
  };
  for (payload of [
    {
      ...valid,
      message: {
        content: JSON.stringify({
          sourceIds: ["ref"],
          statement: "Unsupported health claim",
        }),
      },
    },
    { ...valid, done: false },
    { ...valid, model: "other" },
    { ...valid, done_reason: "length" },
    { ...valid, message: { content: "malformed" } },
  ]) {
    assert.match((await ask()).text, /No verifiable/);
  }
  payload = valid;
  assert.equal(
    (await ask()).text,
    "MedGemma selected the following reference excerpt. [ref]",
  );
});

test("separate source sentences can cover two concepts without a fabricated join", async () => {
  const {
    askMedGemma,
    groundedRequest,
    defaultModel,
  } = require("../lib/functions/src/grounding.js");
  const first = "The first heading includes kṣīra.";
  const second = "A later passage mentions madhu.";
  const context = [
    { id: "dcs1", title: "A", text: "A separate source with kṣīra." },
    {
      id: "dcs2",
      title: "B",
      text: first + " / " + "other ".repeat(42) + " / " + second,
      evidence: [
        { word: "milk", lemma: "kṣīra", gloss: "milk", sentence: first },
        { word: "honey", lemma: "madhu", gloss: "honey", sentence: second },
      ],
    },
  ];
  const query = "milk and honey";
  const { excerpts } = groundedRequest(query, context);
  assert.deepEqual(excerpts[1].quotes, [first, second]);
  assert.equal(excerpts[0].meanings.length, 0);
  assert.deepEqual(
    excerpts[1].meanings.map((m) => m.gloss),
    ["milk", "honey"],
  );
  globalThis.fetch = async () =>
    Response.json({
      model: defaultModel,
      done: true,
      done_reason: "stop",
      message: { content: JSON.stringify({ sourceIds: ["dcs2", "dcs1"] }) },
    });
  const answer = await askMedGemma(query, context);
  assert.deepEqual(
    answer.sources.map((s) => s.id),
    ["dcs2", "dcs1"],
  );
  assert.deepEqual(answer.sources[0].quotes, [first, second]);
  assert.equal(answer.text.split("[dcs2]").length, 2);
  assert.ok(answer.text.indexOf("[dcs2]") < answer.text.indexOf("[dcs1]"));
});

test("unannotated Sanskrit can use search hints without claiming a gloss", () => {
  const { groundedRequest } = require("../lib/functions/src/grounding.js");
  const { body, excerpts } = groundedRequest(
    "What does the text say about exercise?",
    [{ id: "dcs138", title: "Exercise", text: "vyāyāmādupajāyate" }],
  );
  assert.deepEqual(JSON.parse(body.messages[1].content).searchTerms, [
    { keyword: "exercise", lemmas: ["vyayama"] },
  ]);
  assert.deepEqual(excerpts[0].meanings, []);
});
