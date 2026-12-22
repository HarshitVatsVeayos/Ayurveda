// Run from the repository root. Never consume a user question or account record.
// The default mode only inspects real production requests and source coverage.
const { join } = require("node:path");
const fromFunctions = require("node:module").createRequire(
  join(__dirname, "../functions/package.json"),
);
const corpus = join(__dirname, "../functions/lib/library");
const assert = require("node:assert/strict");
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const { library } = fromFunctions("./lib/shared/library.js");
const { prepareBedrock, readBedrock, modelId, region } = fromFunctions(
  "./lib/functions/src/bedrock.js",
);
const benchmark = require("../public/retrieval.json").multiTopic;

// Check the packaged catalog against the reference ranking before any live request. This
// prevents scoring a different set of candidates by accident.
async function prepareCases() {
  const search = library(async (name) =>
    JSON.parse(
      name === "catalog"
        ? readFileSync(join(corpus, "catalog.json"))
        : gunzipSync(readFileSync(join(corpus, name + ".bin"))),
    ),
  );
  const cases = [];
  assert.equal(benchmark.rows.length, 20);
  for (const { query, ids } of benchmark.rows) {
    const context = await search(query);
    assert.deepEqual(
      context.map((s) => s.id),
      ids,
      "Refresh the library benchmark before scoring",
    );
    const prepared = prepareBedrock(query, context);
    assert.ok(prepared, "No eligible Bedrock prompt for " + query);
    const { excerpts, command } = prepared;
    const terms = query.split(" ").filter((t) => t !== "and");
    const matches = (quotes) => {
      const normalized = quotes
        .join(" ")
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase();
      return terms.filter((t) =>
        new RegExp(benchmark.patterns[t]).test(normalized),
      );
    };
    const bytes = Buffer.byteLength(command.input.messages[0].content[0].text);
    cases.push({ query, context, excerpts, command, terms, matches, bytes });
  }
  return cases;
}

// Count output only when the production verifier accepted the citation.
// The original top result is always available, including on model abstention.
function score(c, result) {
  const answer = readBedrock(result, c.context, c.excerpts);
  const cited = answer.sources.filter((s) => s.quotes?.length);
  const quotes = cited.flatMap((s) =>
    s.quotes.map((q) => {
      assert.ok(
        s.text.includes(q) &&
          c.excerpts.find((e) => e.id === s.id)?.quotes.includes(q),
      );
      return q;
    }),
  );
  const baseline = c.matches(
    c.excerpts.slice(0, Math.max(1, cited.length)).flatMap((e) => e.quotes),
  );
  return {
    query: c.query,
    terms: c.terms,
    baseline,
    selected: cited.map((s) => s.id),
    shown: c.matches(quotes),
    quoteCount: quotes.length,
  };
}

// Keep unsuccessful selections in both coverage denominators. Sort durations separately
// so the saved results retain the original query order.
function summarize(rows) {
  const returned = rows.filter((r) => r.selected.length).length;
  const complete = rows.filter((r) => r.shown.length === r.terms.length).length;
  const paired = rows.map((r) => r.shown.length - r.baseline.length);
  const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    queries: rows.length,
    returned,
    abstained: rows.length - returned,
    fullCoverage: complete / rows.length,
    meanRecall:
      rows.reduce((n, r) => n + r.shown.length / r.terms.length, 0) /
      rows.length,
    baselineFullCoverage:
      rows.filter((r) => r.baseline.length === r.terms.length).length /
      rows.length,
    improved: paired.filter((x) => x > 0).length,
    worsened: paired.filter((x) => x < 0).length,
    p50Ms: sorted[Math.ceil(rows.length * 0.5) - 1],
    p95Ms: sorted[Math.ceil(rows.length * 0.95) - 1],
    inputTokens: rows.reduce((n, r) => n + r.inputTokens, 0),
    outputTokens: rows.reduce((n, r) => n + r.outputTokens, 0),
  };
}

async function main(args) {
  if (
    args.length &&
    !(args.length === 2 && args[0] === "--live" && /^[\w.-]+$/.test(args[1]))
  )
    throw Error("Expected no options or --live STAGING_PROFILE");
  const cases = await prepareCases();
  const hash = createHash("sha256");
  for (const c of cases) hash.update(JSON.stringify(c.command.input));
  const preflight = {
    modelId,
    region,
    promptDigest: hash.digest("hex"),
    prompts: cases.length,
    maxPromptBytes: Math.max(...cases.map((c) => c.bytes)),
    sumPromptBytes: cases.reduce((n, c) => n + c.bytes, 0),
    maxTotalOutputTokens: cases.reduce(
      (n, c) => n + c.command.input.inferenceConfig.maxTokens,
      0,
    ),
    topExcerptComplete: cases.filter(
      (c) => c.matches(c.excerpts[0].quotes).length === c.terms.length,
    ).length,
  };
  console.log(preflight);
  if (!args.length) {
    console.log("Offline preflight only. No model calls or Bedrock scores.");
    return;
  }
  // A separate staging identity makes at most one request per fixed query.
  // Fail fast on infrastructure errors. Never score a partial run as complete.
  const { BedrockRuntimeClient } = fromFunctions(
    "@aws-sdk/client-bedrock-runtime",
  );
  const client = new BedrockRuntimeClient({
    profile: args[1],
    region,
    maxAttempts: 1,
  });
  const rows = [];
  try {
    for (const c of cases) {
      const start = performance.now();
      const result = await client.send(c.command, {
        abortSignal: AbortSignal.timeout(15000),
      });
      const ms = Math.round(performance.now() - start);
      const { inputTokens, outputTokens } = result.usage;
      assert.ok(
        Number.isSafeInteger(inputTokens) && Number.isSafeInteger(outputTokens),
      );
      rows.push({
        ...score(c, result),
        ms,
        inputTokens,
        outputTokens,
        stopReason: result.stopReason,
      });
    }
  } finally {
    client.destroy();
  }
  const summary = summarize(rows);
  mkdirSync("ml/output", { recursive: true });
  const path = "ml/output/bedrock-" + Date.now() + ".json";
  // Write a complete report to a fresh private file. No prompt text or raw response body
  // is needed for these aggregate metrics.
  writeFileSync(
    path,
    JSON.stringify({ ...preflight, summary, rows }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  console.log(summary, path);
}
module.exports = { prepareCases, score, summarize };
if (require.main === module)
  main(process.argv.slice(2)).catch((e) => {
    console.error("Evaluation stopped.", e.name);
    process.exitCode = 1;
  });
