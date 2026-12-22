// Live local benchmark. Only public development queries and published texts enter
// Ollama. A lexical match measures topic visibility, never semantic correctness.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { library } from "../shared/library.ts";
import {
  askMedGemma,
  defaultModel,
  groundedRequest,
} from "../functions/lib/functions/src/grounding.js";

const load = async (name) =>
  JSON.parse(
    name === "catalog"
      ? readFileSync("shared/catalog.json")
      : gunzipSync(readFileSync("public/library/" + name + ".bin")),
  );
const search = library(load);
const benchmark = JSON.parse(readFileSync("public/retrieval.json")).multiTopic;
// Record the installed model digest so repeated runs can distinguish changed weights from
// changed search inputs.
const tags = await fetch("http://127.0.0.1:11434/api/tags", {
  signal: AbortSignal.timeout(5000),
});
const model = (await tags.json()).models.find((m) => m.name === defaultModel);
assert.ok(model, "Run npm run model:pull before the live benchmark.");
const rows = [];
const inputs = createHash("sha256");
for (const { query } of benchmark.rows) {
  const terms = query.split(" ").filter((t) => t !== "and");
  const patterns = terms.map((term) => new RegExp(benchmark.patterns[term]));
  const topics = (text) =>
    patterns
      .map((re, i) =>
        re.test(text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""))
          ? terms[i]
          : null,
      )
      .filter(Boolean);
  const context = await search(query);
  const { body, excerpts } = groundedRequest(query, context);
  // Hash the exact ordered requests. The offline test reconstructs this digest without
  // contacting Ollama.
  inputs.update(JSON.stringify(body));
  const start = performance.now();
  const answer = await askMedGemma(query, context);
  const durationMs = Math.round(performance.now() - start);
  const cited = answer.sources.filter((s) => s.quotes?.length);
  // Require a literal substring of the original source and an excerpt supplied to the
  // model before counting topic matches.
  const quotes = cited.flatMap((s) =>
    s.quotes.map((quote) => {
      assert.ok(
        s.text.includes(quote) && answer.text.includes("[" + s.id + "]"),
      );
      assert.ok(
        excerpts.some(
          (e) =>
            e.id === s.id && (e.text === quote || e.quotes?.includes(quote)),
        ),
      );
      return quote;
    }),
  );
  const shown = topics(quotes.join(" "));
  const candidates = excerpts.map((e) => ({
    id: e.id,
    topics: topics((e.quotes ?? [e.text]).join(" ")),
  }));
  rows.push({
    query,
    terms,
    candidates,
    selected: cited.map((s) => s.id),
    shown,
    quoteCount: quotes.length,
    durationMs,
  });
  console.log(query, shown.length + "/" + terms.length, durationMs + "ms");
}
// Keep abstentions in the denominator. Give the original ranker the same
// number of results as the model, with at least one result on abstention.
const ratio = (fn) =>
  rows.reduce((t, row) => t + Number(fn(row)), 0) / rows.length;
const baseline = (r) =>
  new Set(
    r.candidates
      .slice(0, Math.max(1, r.selected.length))
      .flatMap((c) => c.topics),
  ).size;
const times = rows.map((r) => r.durationMs).sort((a, b) => a - b);
const middle = Math.floor(times.length / 2);
const summary = {
  queries: rows.length,
  returned: rows.filter((r) => r.selected.length).length,
  quotes: rows.reduce((sum, r) => sum + r.quoteCount, 0),
  baselineComplete: ratio((r) => baseline(r) === r.terms.length),
  selectedComplete: ratio((r) => r.shown.length === r.terms.length),
  baselineMeanRecall: ratio((r) => baseline(r) / r.terms.length),
  selectedMeanRecall: ratio((r) => r.shown.length / r.terms.length),
  improved: rows.filter((r) => r.shown.length > baseline(r)).length,
  worsened: rows.filter((r) => r.shown.length < baseline(r)).length,
  medianMs:
    times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2,
  p95Ms: times[Math.ceil(0.95 * times.length) - 1],
};
console.log(summary);
const report = {
  scope:
    "Live local MedGemma selection on frozen development queries. Measures surface forms in displayed quotations. Baseline takes the same number of top retrieved excerpts (minimum one). No independent human ratings or clinical claims.",
  model: defaultModel,
  digest: model.digest,
  requestSha256: inputs.digest("hex"),
  summary,
  rows,
};
writeFileSync("public/medgemma.json", JSON.stringify(report, null, 2) + "\n");
