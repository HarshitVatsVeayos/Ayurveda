import test from "node:test";
import assert from "node:assert/strict";
import { assessBpi, bpiQuestions, questionsFor } from "../shared/bpi.ts";
import model from "../shared/bpi-model.ts";
import { questions } from "../shared/domain.ts";

// Exercise every possible aggregate, including unsupported inputs that the raw tree would classify.
// Every possible set of 21 responses reduces to one of these triples. Include the
// unsupported extremes in this check.
test("all 253 possible BPI count triples have valid outputs or abstain", () => {
  const labels = new Set();
  for (let v = 0; v <= 21; v++)
    for (let p = 0; p <= 21 - v; p++) {
      const a = Object.fromEntries(
        bpiQuestions.map(({ id }, i) => [id, i < v ? 0 : i < v + p ? 1 : 2]),
      );
      const result = assessBpi(a);
      assert.ok(
        Math.abs(
          Object.values(result.scores).reduce((x, y) => x + y, 0) - 100,
        ) < 0.2,
      );
      if (!model.seen.includes([v, p, 21 - v - p].join(",")))
        assert.equal(result.pattern, null);
      if (result.pattern) labels.add(result.pattern);
      else assert.equal(result.needsReview, true);
    }
  assert.deepEqual(labels, new Set(model.classes));
});
test("draft routing retains the original instrument and rejects cross-version responses", () => {
  const old = Object.fromEntries(questions.map((q) => [q.id, 1]));
  assert.equal(questionsFor(old), questions);
  assert.throws(() => assessBpi(old));
  const answers = Object.fromEntries(bpiQuestions.map((q) => [q.id, 1]));
  assert.throws(() => assessBpi({ ...answers, bpi_sleep: 3 }));
  assert.equal(questionsFor(answers), bpiQuestions);
});

// Independent brute force checks the weighted count shortcut against actual edits.
// Use brute-force answer edits as an independent check of the faster count-based
// sensitivity calculation.
test("sensitivity matches all 42 individual edits for each supported count triple", async () => {
  const { sensitivity, explainSensitivity } = await import("../shared/bpi.ts");
  for (const key of model.seen) {
    const [v, p] = key.split(",").map(Number);
    const answers = Object.fromEntries(
      bpiQuestions.map(({ id }, i) => [id, i < v ? 0 : i < v + p ? 1 : 2]),
    );
    const record = assessBpi(answers);
    assert.equal(explainSensitivity({ ...record, version: "older" }), null);
    const measured = sensitivity(answers);
    let same = 0,
      different = 0,
      abstain = 0;
    for (const { id } of bpiQuestions)
      for (const option of [0, 1, 2]) {
        if (option === answers[id]) continue;
        const label = assessBpi({ ...answers, [id]: option }).pattern;
        if (!label) abstain++;
        else if (label === record.pattern) same++;
        else different++;
      }
    assert.deepEqual(
      [measured.unchanged, measured.changed, measured.withheld],
      [same, different, abstain],
    );
  }
});

test("draft resumption finds gaps and the correct final page for either instrument", async () => {
  const { resumeStep } = await import("../shared/bpi.ts");
  assert.equal(resumeStep({}), 0);
  for (const items of [questions, bpiQuestions]) {
    const complete = Object.fromEntries(items.map((q) => [q.id, 0]));
    assert.equal(resumeStep(complete), Math.floor((items.length - 1) / 5));
    delete complete[items[7].id];
    assert.equal(resumeStep(complete), 1);
  }
});

test("training evidence distinguishes conflicting, singleton and unseen scores", async () => {
  const { trainingEvidence } = await import("../shared/bpi.ts");
  const record = (v: number, p: number) =>
    assessBpi(
      Object.fromEntries(
        bpiQuestions.map(({ id }, i) => [id, i < v ? 0 : i < v + p ? 1 : 2]),
      ),
    );
  const mixed = trainingEvidence(record(8, 7))!;
  assert.equal(mixed.records, 15);
  assert.equal(mixed.distinctLabels, 2);
  assert.ok(mixed.limited);
  assert.match(mixed.text, /different published labels/);
  assert.match(trainingEvidence(record(11, 10))!.text, /Only one/);
  assert.equal(trainingEvidence(record(21, 0))!.records, 0);
  assert.equal(trainingEvidence(record(13, 4))!.limited, false);
  assert.equal(trainingEvidence({ ...record(13, 4), version: "legacy" }), null);
});
