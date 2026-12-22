// Use the same scoring path as the browser. The evaluator sends only anonymous
// count triples over stdin. Neither reference labels nor participant IDs enter JS.
import { readFileSync } from "node:fs";
import { assessBpi, bpiQuestions, sensitivity } from "../shared/bpi.ts";
import model from "../shared/bpi-model.ts";

const rows = JSON.parse(readFileSync(0, "utf8"));
const decisions = rows.map((counts) => {
  if (
    !Array.isArray(counts) ||
    counts.length !== 3 ||
    !counts.every((n) => Number.isInteger(n) && n >= 0) ||
    counts.reduce((a, b) => a + b, 0) !== bpiQuestions.length
  )
    throw Error("Invalid count combination");
  // Construct an equivalent answer vector from counts alone. No study IDs or individual
  // response patterns need to cross the process boundary.
  const [v, p] = counts;
  const answers = Object.fromEntries(
    bpiQuestions.map(({ id }, i) => [id, i < v ? 0 : i < v + p ? 1 : 2]),
  );
  return { label: assessBpi(answers).pattern, ...sensitivity(answers) };
});
process.stdout.write(
  JSON.stringify({
    version: model.version,
    classes: model.classes,
    items: model.items,
    decisions,
  }),
);
