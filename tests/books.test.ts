import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { library } from "../shared/library.ts";

// Read the same compressed assets as the browser so a missing or stale book fails before
// deployment.
const load = (n: string) =>
  JSON.parse(
    n === "catalog"
      ? readFileSync("shared/catalog.json", "utf8")
      : gunzipSync(readFileSync("public/library/" + n + ".bin")).toString(),
  );
const search = library(async (n) => load(n));
test("all indexed books resolve to nonempty passages at pinned source lines", async () => {
  const catalog = load("catalog"),
    index = load("index");
  assert.ok(catalog.books.length >= 15);
  const books = catalog.books.map((_: unknown, i: number) => load(String(i)));
  for (const [book, offset] of index.docs) {
    const [chapter, file, line, text] = books[book][offset];
    assert.ok(chapter && file.endsWith(".conllu") && line > 0 && text.trim());
  }
  for (let i = 0; i < books.length; i++) {
    const word = Object.keys(index.postings).find(
      (t) =>
        t.length > 5 &&
        index.postings[t].some(
          (id: number, k: number) => k % 2 === 0 && index.docs[id][0] === i,
        ),
    );
    const hits = await search(word!, i);
    assert.ok(hits.length > 0, catalog.books[i].title);
    for (const hit of hits)
      assert.ok(
        decodeURIComponent(hit.url).includes(
          "/" + catalog.books[i].title + "/",
        ),
      );
  }
});
// A small controlled index makes repeated synonyms compete with a genuine two-topic
// passage.
test("distinct topics take priority over repeated synonyms and preserve filtering", async () => {
  assert.deepEqual(await search("xyzzyzzq"), []);
  const docs = [
    [0, 0, 6],
    [0, 1, 6],
    [1, 0, 6],
  ];
  const postings = {
    nidra: [0, 3, 1, 1, 2, 2],
    svapna: [0, 3],
    vyayama: [1, 1, 2, 2],
  };
  const lookup = library(async (name) => {
    if (name === "index") return { docs, postings, mean: 6 };
    if (name === "catalog")
      return { commit: "test", books: [{ title: "A" }, { title: "B" }] };
    return [
      ["chapter one", "one", 1, "sleep only"],
      ["chapter two", "two", 2, "sleep exercise"],
    ];
  });
  const results = await lookup("sleep and exercise", 0);
  assert.deepEqual(
    results.map((p) => p.id),
    ["dcs1", "dcs0"],
  );
  assert.equal((await lookup("sleep sleep and exercise", 0))[0].id, "dcs1");
});

test("Sanskrit scripts retrieve the same ranked passages, including conjuncts and marked vowels", async () => {
  for (const [devanagari, roman] of [
    ["निद्रा", "nidrā"],
    ["अग्नि", "agni"],
    ["घृत", "ghṛta"],
    ["प्रकृति", "prakṛti"],
    ["वात पित्त कफ", "vāta pitta kapha"],
    ["व्यायाम", "vyāyāma"],
    ["क्षीर", "kṣīra"],
    ["पञ्चकर्म", "panchakarma"],
  ]) {
    const hits = await search(devanagari);
    assert.ok(hits.length, devanagari);
    assert.deepEqual(hits, await search(roman));
  }
});
test("the preferred sense of agni is linked to a sentence in its original passage", async () => {
  const hits = await search("digestion");
  const annotated = hits[0].evidence![0];
  assert.equal(annotated.sense, 58732);
  assert.equal(annotated.gloss, "digestion");
  assert.ok(hits[0].text.includes(annotated.sentence));
  assert.ok(annotated.line >= Number(hits[0].url.split("#L")[1]));
  // With a restricted book the app must never borrow evidence from another book.
  const restricted = await search("sleep", 0);
  assert.ok(restricted.length);
  for (const result of restricted)
    assert.ok(result.title.startsWith("Carakasaṃhitā"));
});

test("a related sense is local to the tagged sentence and book", async () => {
  const [first] = await search("ghee", 8);
  const gloss = first.evidence![0];
  assert.equal(gloss.related, true);
  assert.equal(gloss.lemma, "ājya");
  assert.equal(gloss.gloss, "ghee");
  assert.ok(first.text.includes(gloss.sentence));
  // A bare Sanskrit term should not broaden into all occurrences of ghee.
  const hits = await search("आज्य");
  assert.ok(hits.length && hits[0].evidence?.length);
  for (const hit of hits) {
    for (const item of hit.evidence ?? []) {
      assert.equal(item.lemma, "ājya");
      assert.ok(!item.related);
    }
  }
});

test("a different usage of a related word is never promoted without its annotation", async () => {
  const index = {
    docs: [
      [0, 0, 1],
      [0, 1, 1],
      [1, 0, 1],
    ],
    mean: 1,
    postings: { ajya: [0, 1, 1, 1, 2, 1] },
    preferences: { ghee: [1] },
    glosses: { 1: "ghee" },
    annotations: {
      1: [
        [0, 1, 0, 4, "ājya", 1],
        [2, 2, 0, 4, "ājya", 1],
      ],
    },
  };
  const search = library(async (name) =>
    name === "index"
      ? index
      : name === "catalog"
        ? { books: [{ title: "A" }, { title: "B" }] }
        : [
            ["one", "one", 1, "ājya"],
            ["two", "two", 2, "ājya"],
          ],
  );
  assert.deepEqual(
    (await search("ghee", 0)).map((p) => p.id),
    ["dcs0"],
  );
  assert.equal((await search("ājya", 0)).length, 2);
});

test("published book coverage matches a fresh search across the entire catalog", async () => {
  const { auditSenses } = await import("../scripts/audit-senses.mjs");
  const report = JSON.parse(readFileSync("public/retrieval.json", "utf8"));
  const actual = await auditSenses(
    load("index"),
    load("catalog").books,
    search,
    load,
  );
  assert.deepEqual(actual, report.bookCoverage);
  assert.ok(actual.totals.available >= 488);
  assert.equal(actual.totals.surfaced, actual.totals.available);
  assert.equal(actual.totals.filled, actual.totals.slots);
});
