// Replay the exact prompts locally, without querying Ollama. This detects a
// stale report after changes to the model request, index, or passage ranker.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { gunzipSync } = require("node:zlib");
const { library } = require("../lib/shared/library.js");
const {
  groundedRequest,
  defaultModel,
} = require("../lib/functions/src/grounding.js");
const report = require("../../public/medgemma.json");
const prior = require("../../public/medgemma-single.json");
const benchmark = require("../../public/retrieval.json").multiTopic;

// Recompute coverage from selected source IDs and the packaged excerpts. This
// distinguishes stale benchmark data from a model regression.
test("live benchmark uses the bundled corpus and counts abstentions", async () => {
  const search = library(async (name) =>
    JSON.parse(
      name === "catalog"
        ? readFileSync("lib/library/catalog.json")
        : gunzipSync(readFileSync("lib/library/" + name + ".bin")),
    ),
  );
  const hash = createHash("sha256");
  assert.equal(report.model, defaultModel);
  assert.equal(report.digest, prior.digest);
  assert.equal(report.rows.length, benchmark.rows.length);
  for (const { query } of benchmark.rows) {
    const { body, excerpts } = groundedRequest(query, await search(query));
    hash.update(JSON.stringify(body));
    const row = report.rows.find((r) => r.query === query);
    assert.deepEqual(
      row.candidates.map((c) => c.id),
      excerpts.map((e) => e.id),
    );
    const cited = row.selected.flatMap(
      (id) => excerpts.find((e) => e.id === id).quotes,
    );
    assert.equal(cited.length, row.quoteCount);
    const shown = cited
      .join(" ")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase();
    assert.deepEqual(
      row.shown,
      row.terms.filter((t) => new RegExp(benchmark.patterns[t]).test(shown)),
    );
  }
  assert.equal(report.requestSha256, hash.digest("hex"));
  for (const { rows, summary } of [report, prior]) {
    assert.deepEqual(
      rows.map((r) => r.query),
      benchmark.rows.map((r) => r.query),
    );
    assert.equal(
      summary.returned,
      rows.filter((r) => r.selected.length).length,
    );
    assert.equal(
      summary.quotes,
      rows.reduce((n, r) => n + r.quoteCount, 0),
    );
    assert.equal(
      summary.selectedComplete,
      rows.filter((r) => r.shown.length === r.terms.length).length /
        rows.length,
    );
    assert.equal(
      summary.selectedMeanRecall,
      rows.reduce((s, r) => s + r.shown.length / r.terms.length, 0) /
        rows.length,
    );
  }
});
