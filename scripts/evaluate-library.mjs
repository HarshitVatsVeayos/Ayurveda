// Lexical smoke benchmark only. A surface match is not expert relevance.
import { auditSenses } from "./audit-senses.mjs";
import { library } from "../shared/library.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
const load = async (name) =>
  JSON.parse(
    name === "catalog"
      ? readFileSync("shared/catalog.json", "utf8")
      : gunzipSync(readFileSync("public/library/" + name + ".bin")).toString(),
  );
const search = library(load);
// These regular expressions are development checks for topic visibility in retrieved
// text. They cannot judge the medical meaning of a passage.
const probes = {
  sleep: /nidr|svapn/,
  exercise: /vyayam/,
  digestion: /agni|pacan|agn[eiy]/,
  thirst: /trs/,
  milk: /ksir|dugdh/,
  rice: /sali/,
  honey: /madhu/,
  ghee: /ghrt/,
  fever: /jvar/,
  turmeric: /haridr/,
  diet: /ahar|anna/,
  ginger: /sunth|ardrak/,
  skin: /tva[cgk]/,
  water: /jala|udak/,
  hair: /kes/,
  memory: /smrt/,
  wind: /vat/,
  taste: /ras/,
};
const rows = [];
for (const [query, re] of Object.entries(probes)) {
  const passages = await search(query);
  const hits = passages.map((p) =>
    Number(
      re.test(p.text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()),
    ),
  );
  const first = hits.indexOf(1);
  rows.push({
    query,
    pattern: re.source,
    ids: passages.map((p) => p.id),
    hits,
    hit1: hits[0] || 0,
    hit4: Number(first >= 0),
    rr: first < 0 ? 0 : 1 / (first + 1),
    precision4: hits.reduce((a, b) => a + b, 0) / 4,
  });
}
const mean = (k) => rows.reduce((sum, row) => sum + row[k], 0) / rows.length;
// Keep negative queries separate from the positive ranking averages so an empty result is
// observable.
const negatives = {};
for (const q of [
  "javascript compiler",
  "lunar spacecraft",
  "cryptocurrency",
  "wifi router",
  "quantum computing",
])
  negatives[q] = (await search(q)).length;
const summary = {
  hit1: mean("hit1"),
  hit4: mean("hit4"),
  mrr4: mean("rr"),
  precision4: mean("precision4"),
  negatives,
};
const report = {
  scope:
    "Hand-selected English keywords and Sanskrit substring matches. No human relevance ratings or MedGemma evaluation.",
  summary,
  rows,
};
console.log(summary);

// Freeze multi-topic questions independently of the ranker. Score only visible
// text, never the index's query aliases, BM25 scores or hidden lemma counts.
const terms = {
  ...probes,
  vata: /vat[aieo]/,
  pitta: /pitt/,
  kapha: /kaph|slesm/,
  oil: /tail/,
  strength: /bal[aieo]/,
  winter: /hemant/,
  summer: /grism/,
  sweet: /madhur/,
  bitter: /tikt/,
  salt: /lavan/,
};
const queries = [
  "vata and pitta",
  "vata pitta kapha",
  "pitta and kapha",
  "sleep and exercise",
  "exercise and strength",
  "honey and milk",
  "honey and ghee",
  "milk and rice",
  "diet and digestion",
  "thirst and fever",
  "water and thirst",
  "fever and digestion",
  "skin and oil",
  "hair and oil",
  "sweet and bitter taste",
  "salt and taste",
  "ginger and digestion",
  "winter and summer",
  "sleep and memory",
  "ghee milk honey",
];
const normalize = (text) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const books = JSON.parse(readFileSync("shared/catalog.json", "utf8")).books;
const corpus = books.flatMap((_, i) =>
  JSON.parse(
    gunzipSync(readFileSync("public/library/" + i + ".bin")).toString(),
  ).map(([, file, , text]) => [i + "/" + file, normalize(text)]),
);
// Discount lower positions and give a larger gain to passages containing both topics.
// Normalize against the best available chapter ordering.
const dcg = (grades) =>
  grades.reduce((total, g, i) => total + (2 ** g - 1) / Math.log2(i + 2), 0);
const multiple = [];
for (const query of queries) {
  const keys = query.split(" ").filter((w) => w !== "and");
  const grade = (text) => keys.filter((k) => terms[k].test(text)).length;
  // Match the app's one-result-per-chapter constraint in the ideal ordering.
  const chapters = new Map();
  for (const [file, text] of corpus)
    chapters.set(file, Math.max(grade(text), chapters.get(file) || 0));
  const ideal = [...chapters.values()].sort((a, b) => b - a).slice(0, 4);
  const found = await search(query);
  const grades = found.map((p) => grade(normalize(p.text)));
  const first = grades.indexOf(keys.length);
  multiple.push({
    query,
    grades,
    ideal,
    ids: found.map((p) => p.id),
    ndcg4: dcg(grades) / dcg(ideal),
    completeAt1: Number(first === 0),
    completeAt4: Number(first >= 0),
    rr4: first < 0 ? 0 : 1 / (first + 1),
  });
}
const meanMulti = (k) =>
  multiple.reduce((s, row) => s + row[k], 0) / multiple.length;
const multiSummary = Object.fromEntries(
  ["ndcg4", "completeAt1", "completeAt4", "rr4"].map((k) => [k, meanMulti(k)]),
);
console.log(multiSummary);

report.multiTopic = {
  scope:
    "Surface-form proxy for concept coverage, comparing four distinct chapters with the best available chapters. No human ratings.",
  patterns: Object.fromEntries(
    Object.entries(terms).map(([k, v]) => [k, v.source]),
  ),
  summary: multiSummary,
  rows: multiple,
};
// Evaluate the trade-off against the original ranker with identical input
// queries. An untagged result is unknown, never a confirmed semantic error.
const index = await load("index");
const lexical = library(async (name) =>
  name === "index"
    ? { ...index, preferences: undefined, annotations: undefined }
    : load(name),
);
const audit = [];
for (const query of Object.keys(probes)) {
  const marked = new Set(
    index.preferences[query].flatMap((id) =>
      (index.annotations[id] ?? []).map(([doc]) => "dcs" + doc),
    ),
  );
  const count = (rows) => rows.filter((p) => marked.has(p.id)).length;
  const before = await lexical(query),
    after = await search(query);
  audit.push({
    query,
    baseline: count(before),
    ranked: count(after),
    displayed: after.filter((p) => p.evidence?.length).length,
  });
}
const totals = Object.fromEntries(
  ["baseline", "ranked", "displayed"].map((k) => [
    k,
    audit.reduce((a, row) => a + row[k], 0),
  ]),
);
report.annotations = {
  scope:
    "Number of retrieved passages with a target DCS WordSem ID. These annotations also inform ranking. Missing annotations are unknown. Display requires matching the lemma as well.",
  total: 4 * audit.length,
  ...totals,
  rows: audit,
};
console.log(report.annotations);
report.bookCoverage = await auditSenses(index, books, search, load);
console.log(report.bookCoverage.totals);
writeFileSync("public/retrieval.json", JSON.stringify(report, null, 2));
