// Keep the legacy questionnaire and safety checks stable across instrument changes.
import test from "node:test";
import assert from "node:assert/strict";
import {
  assess,
  questions,
  mealPlan,
  emptyProfile,
  retrieve,
} from "../shared/domain.ts";
import { predictForest, type Forest } from "../shared/forest.ts";
// Uniform responses expose any mismatch between display order and the legacy scoring
// indices.
const all = (answer: number) =>
  Object.fromEntries(questions.map((q) => [q.id, answer]));
test("complete single-dosha responses yield transparent proportions", () => {
  for (const [index, dosha] of ["Vata", "Pitta", "Kapha"].entries()) {
    const result = assess(all(index));
    assert.equal(result.dominant, dosha);
    assert.equal(result.scores[dosha as keyof typeof result.scores], 100);
    assert.equal(result.needsReview, false);
    assert.match(result.method, /unvalidated/);
  }
});
test("close scores abstain instead of forcing a dominant result", () => {
  const answers = Object.fromEntries(questions.map((q, i) => [q.id, i % 3]));
  const result = assess(answers);
  assert.equal(result.dominant, null);
  assert.equal(result.needsReview, true);
});
test("missing, fractional, negative and out-of-range answers are rejected", () => {
  assert.throws(() => assess({}));
  for (const value of [-1, 0.5, 3, NaN])
    assert.throws(() => assess({ ...all(0), frame: value }));
});
test("restricted profiles do not receive unscreened meal plans", () => {
  assert.equal(mealPlan({ ...emptyProfile, allergies: "carrot" }).length, 0);
  assert.equal(mealPlan({ ...emptyProfile, history: "renal diet" }).length, 0);
  assert.equal(mealPlan({ ...emptyProfile, age: 16 }).length, 0);
  assert.deepEqual(mealPlan(emptyProfile), []);
  assert.deepEqual(
    mealPlan({ ...emptyProfile, menu: { Friday: "My lunch", Monday: "  " } }),
    [{ day: "Friday", text: "My lunch" }],
  );
});
test("retrieval includes methodology for score questions", () => {
  assert.equal(retrieve("questionnaire proportions scores")[0].id, "app");
});
// The tree export can contain either counts or proportions. Both must yield the same
// class distribution after normalization.
test("forest uses class order and normalizes both count and probability leaves", () => {
  const model: Forest = {
    version: "test",
    features: questions.map((q) => q.id),
    classes: ["Kapha", "Pitta", "Vata"],
    trees: [
      {
        left: [1, -1, -1],
        right: [2, -1, -1],
        feature: [0, -2, -2],
        threshold: [0.5, -2, -2],
        value: [
          [1, 1, 1],
          [0, 0, 10],
          [0, 8, 2],
        ],
      },
    ],
  };
  assert.equal(predictForest(model, all(0)).predicted, "Vata");
  assert.equal(predictForest(model, all(1)).probabilities.Pitta, 0.8);
  assert.throws(() => predictForest({ ...model, features: [] }, all(0)));
});
