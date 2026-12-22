import { DOSHAS, type Dosha, type Answers, questions } from "./domain.ts";
export type Forest = {
  version: string;
  features: string[];
  classes: Dosha[];
  trees: {
    left: number[];
    right: number[];
    feature: number[];
    threshold: number[];
    value: number[][];
  }[];
};
// Legacy inference depends on sklearn feature and class ordering, not display order.
export function predictForest(model: Forest, answers: Answers) {
  if (
    model.features.join() !== questions.map((q) => q.id).join() ||
    model.classes.length !== 3 ||
    !DOSHAS.every((d) => model.classes.includes(d)) ||
    !model.trees.length
  )
    throw new Error("Incompatible model artifact");
  const x = model.features.map((f) => answers[f]);
  if (x.some((v) => ![0, 1, 2].includes(v)))
    throw new Error("Incomplete model input");
  const sums = [0, 0, 0];
  for (const t of model.trees) {
    // A left child of -1 marks a leaf. Bound traversal by the number of nodes so a cyclic
    // export cannot hang the function.
    let n = 0,
      steps = 0;
    while (t.left[n] !== -1) {
      if (++steps > t.left.length) throw new Error("Invalid tree");
      n = x[t.feature[n]] <= t.threshold[n] ? t.left[n] : t.right[n];
    }
    // Normalize each leaf before averaging to give trees equal weight regardless of their
    // training sample counts.
    const total = t.value[n].reduce((a, b) => a + b, 0);
    t.value[n].forEach((v, i) => (sums[i] += v / total / model.trees.length));
  }
  const probabilities = Object.fromEntries(
    model.classes.map((d, i) => [d, sums[i]]),
  ) as Record<Dosha, number>;
  return {
    probabilities,
    predicted: model.classes[sums.indexOf(Math.max(...sums))],
    version: model.version,
  };
}
