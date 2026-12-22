// The optional forest must agree with its Python predictions before deployment.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { predictForest } from "../shared/forest.ts";
// The smoke test sets PARITY_DIR to a disposable export. A developer can also run against
// the current local training output.
const dir = process.env.PARITY_DIR || "ml/output";
const available =
  existsSync(dir + "/model.json") && existsSync(dir + "/parity.json");
test(
  "exported sklearn predictions match TypeScript inference",
  { skip: !available },
  () => {
    const model = JSON.parse(readFileSync(dir + "/model.json", "utf8"));
    const fixtures = JSON.parse(readFileSync(dir + "/parity.json", "utf8"));
    for (const f of fixtures) {
      const actual = predictForest(model, f.answers);
      for (const [dosha, p] of Object.entries(f.probabilities))
        assert.ok(
          Math.abs(
            actual.probabilities[dosha as keyof typeof actual.probabilities] -
              (p as number),
          ) < 1e-9,
        );
    }
  },
);
