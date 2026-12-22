// Prevent stale aggregate reports or omitted abstentions from inflating comparisons.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (file: string) =>
  JSON.parse(readFileSync("public/" + file + ".json", "utf8"));
test("both grouped comparisons account for every record and reproduce baseline metrics", () => {
  const original = read("evaluation");
  const comparison = read("comparison");
  assert.deepEqual(comparison.classes, original.classes);
  assert.equal(
    comparison.unseen_counts.baseline.macro_f1,
    original.unseen_counts.macro_f1,
  );
  for (const run of [
    comparison.unseen_counts,
    comparison.unseen_sorted_counts,
  ]) {
    for (const result of [run.baseline, run.challenger]) {
      let total = 0,
        withheld = 0,
        correct = 0;
      result.confusion.forEach((row: number[], i: number) => {
        assert.equal(row.length, original.classes.length + 1);
        const support = row.reduce((a, b) => a + b, 0);
        assert.equal(
          support,
          original.unseen_counts.report[original.classes[i]].support,
        );
        total += support;
        withheld += row.at(-1)!;
        correct += row[i];
      });
      assert.equal(total, original.complete);
      assert.equal(withheld, result.abstentions);
      assert.equal(correct / total, result.accuracy_including_abstentions);
    }
  }
});

// Tie the published metrics to the exact artifact before interpreting any reported
// agreement.
test("deployed policy report accounts for withheld cases and matches the shipped artifact", async () => {
  const { createHash } = await import("node:crypto");
  const { default: model } = await import("../shared/bpi-model.ts");
  const report = read("evaluation");
  assert.equal(report.version, model.version);
  assert.equal(
    report.model_sha256,
    createHash("sha256")
      .update(readFileSync("shared/bpi-model.ts"))
      .digest("hex"),
  );
  const policy = report.held_out.app_policy;
  assert.deepEqual(policy.columns, [...report.classes, "Withheld"]);
  let correct = 0,
    withheld = 0;
  policy.confusion.forEach((row: number[], i: number) => {
    assert.equal(row.length, policy.columns.length);
    assert.equal(
      row.reduce((a, b) => a + b),
      report.held_out.report[report.classes[i]].support,
    );
    correct += row[i];
    withheld += row.at(-1)!;
  });
  assert.equal(withheld, policy.abstained);
  assert.equal(correct / report.test, policy.agreement_all);
  assert.equal(correct / policy.accepted, policy.accuracy_on_accepted);
  const [low, high] = policy.agreement_all_cluster_ci95;
  assert.ok(low <= policy.agreement_all && policy.agreement_all <= high);
});

// A training frequency table from a different split could silently misstate the evidence
// shown for a patient's result.
test("training support and unseen audit match the frozen classifier", async () => {
  const { default: support } = await import("../shared/bpi-support.ts");
  const { default: model } = await import("../shared/bpi-model.ts");
  const report = read("evaluation");
  assert.equal(support.model_sha256, report.model_sha256);
  assert.equal(support.version, model.version);
  assert.deepEqual(Object.keys(support.groups).sort(), [...model.seen].sort());
  const groups = Object.values(support.groups);
  assert.equal(
    groups.reduce((n, [records]) => n + records, 0),
    report.train,
  );
  assert.equal(
    groups.filter(([n]) => n === 1).length,
    report.training_evidence.singletons,
  );
  assert.equal(
    groups.filter(([, k]) => k > 1).length,
    report.training_evidence.conflicting,
  );
  const trial = report.unseen_fallback;
  for (const field of Object.keys(trial.overall)) {
    assert.equal(
      report.classes.reduce(
        (n: number, name: string) => n + trial.per_label[name][field],
        0,
      ),
      trial.overall[field],
    );
  }
  assert.equal(trial.overall.records, report.complete);
  assert.equal(
    trial.overall.matched + trial.overall.different + trial.overall.withheld,
    report.complete,
  );
  assert.equal(
    trial.original_holdout_unseen.records,
    report.test - report.held_out.app_policy.seen_score_triples,
  );
});
