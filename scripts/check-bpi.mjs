// Compare the shipped decision path with sklearn for every possible input.
// Python passes only aggregate counts and expected labels through stdin.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { assessBpi, bpiQuestions } from "../shared/bpi.ts";
const cases = JSON.parse(readFileSync(0, "utf8"));
assert.equal(cases.length, 253);
// Expand each triple into one canonical response vector. The BPI classifier depends on
// the counts, so permutations need no extra test cases.
for (const [[v, p, k], expected] of cases) {
  const responses = Object.fromEntries(
    bpiQuestions.map(({ id }, i) => [id, i < v ? 0 : i < v + p ? 1 : 2]),
  );
  assert.equal(assessBpi(responses).pattern, expected, [v, p, k].join(","));
}
console.log(
  "Verified 253 sklearn and TypeScript decisions, including abstentions.",
);
