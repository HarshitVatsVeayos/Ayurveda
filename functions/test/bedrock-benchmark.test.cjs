// Deterministic answer fixtures exercise the real provider response parser.
// No fixture results may be published as model performance.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  prepareCases,
  score,
  summarize,
} = require("../../scripts/evaluate-bedrock.cjs");
test("Bedrock benchmark keeps declined, foreign and truncated selections in the denominator", async () => {
  const cases = await prepareCases();
  // Inject three different unsuccessful responses while retaining the real prompt and
  // source set for every case.
  const rows = cases.map((c, i) => {
    assert.ok(c.bytes <= 16384);
    assert.equal(c.command.input.modelId, "google.gemma-3-12b-it");
    assert.equal(c.command.input.inferenceConfig.maxTokens, 96);
    const sourceIds = i === 1 ? [] : i === 2 ? ["missing"] : [c.excerpts[0].id];
    const result = {
      stopReason: i === 3 ? "max_tokens" : "end_turn",
      output: {
        message: { content: [{ text: JSON.stringify({ sourceIds }) }] },
      },
    };
    return {
      ...score(c, result),
      ms: i + 1,
      inputTokens: 100,
      outputTokens: 10,
    };
  });
  assert.deepEqual(summarize(rows), {
    queries: 20,
    returned: 17,
    abstained: 3,
    fullCoverage: 0.85,
    meanRecall: 0.85,
    baselineFullCoverage: 1,
    improved: 0,
    worsened: 3,
    p50Ms: 10,
    p95Ms: 19,
    inputTokens: 2000,
    outputTokens: 200,
  });
  for (const row of rows.slice(1, 4)) assert.equal(row.quoteCount, 0);
});
