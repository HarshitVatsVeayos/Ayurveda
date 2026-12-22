// Concise English adaptations of Table 3, Holla & Bhargav (Zenodo 17607907).
// The wording differs from the published instrument. Only the response coding
// and item order are shared. These prompts have no independent clinical validation.
import model from "./bpi-model.ts";
import support from "./bpi-support.ts";
import {
  DOSHAS,
  questions as legacy,
  type Question,
  type Answers,
  type Assessment,
} from "./domain.ts";
import { prompts } from "./prompts.ts";
// Pair prompts with the model's item order. Changing IDs or option order would also
// change the meaning of previously recorded answers.
export const bpiQuestions: Question[] = prompts.map(([title, a, b, c], i) => ({
  id: "bpi_" + model.items[i],
  title,
  group: [
    "Body",
    "Appetite and habits",
    "Rest and activity",
    "Everyday patterns",
    "Taste",
  ][Math.floor(i / 5)],
  options: [a, b, c],
}));
export const isBpi = (a: Answers) =>
  Object.keys(a).some((key) => key.startsWith("bpi_"));
export const questionsFor = (a: Answers) => (isBpi(a) ? bpiQuestions : legacy);
// Both storage backends reopen the earliest unanswered page, even when a
// participant skipped an item. A finished draft opens at the submit button.
export function resumeStep(answers: Answers) {
  const list = questionsFor(answers);
  const missing = list.findIndex((q) => answers[q.id] === undefined);
  return Math.floor((missing < 0 ? list.length - 1 : missing) / 5);
}
// Reject partial drafts and unexpected key counts before converting answers into the
// three features used by the tree.
function countAnswers(answers: Answers) {
  const counts = [0, 0, 0];
  if (Object.keys(answers).length !== bpiQuestions.length)
    throw Error("Expected 21 responses");
  for (const q of bpiQuestions) {
    const choice = answers[q.id];
    if (![0, 1, 2].includes(choice)) throw Error("Incomplete BPI responses");
    counts[choice]++;
  }
  return counts;
}
// The table covers every possible triple, including unseen ones. Apply both abstention
// rules before exposing a predicted label.
function classify(counts: number[]) {
  const key = counts.join(",");
  const distribution = model.table[key as keyof typeof model.table];
  const peak = Math.max(...distribution);
  if (!model.seen.includes(key)) return { label: null, reason: "unseen" };
  if (peak < 0.8) return { label: null, reason: "weak" };
  return { label: model.classes[distribution.indexOf(peak)], reason: null };
}

// One edit has two possible alternatives for each of 21 questions. Weight
// each transition by how many answers currently have its starting value.
export function sensitivity(answers: Answers) {
  const counts = countAnswers(answers);
  const { label, reason } = classify(counts);
  let unchanged = 0,
    changed = 0,
    withheld = 0;
  for (let from = 0; from < 3; from++)
    for (let to = 0; to < 3; to++) {
      if (from === to || !counts[from]) continue;
      const next = [...counts];
      next[from]--;
      next[to]++;
      const prediction = classify(next).label;
      if (prediction === null) withheld += counts[from];
      else if (prediction === label) unchanged += counts[from];
      else changed += counts[from];
    }
  return { unchanged, changed, withheld, reason };
}

// Count exact training inputs separately from pooled tree leaves. A matching
// triple does not imply identical answers, a diagnosis or a probability.
export function trainingEvidence(record: Assessment) {
  if (
    record.version !== model.version ||
    record.version !== support.version ||
    !isBpi(record.answers)
  )
    return null;
  const counts = countAnswers(record.answers);
  const key = counts.join(",");
  const [n, k] = support.groups[key as keyof typeof support.groups] ?? [0, 0];
  const totals = DOSHAS.map((name, i) => name + " " + counts[i]).join(", ");
  const detail =
    n === 0
      ? "No training record had these totals."
      : n === 1
        ? "Only one training record had these totals. Evidence is limited."
        : k > 1
          ? n +
            " training records had these totals, with " +
            k +
            " different published labels. Review this uncertainty with a practitioner."
          : n +
            " training records had these totals. All shared one published label.";
  return {
    records: n,
    distinctLabels: k,
    limited: n < 2 || k > 1,
    text: totals + ". " + detail,
  };
}

// A later model could give a different result for the same edits. Explain only records
// that match the current artifact.
export function explainSensitivity(record: Assessment) {
  if (record.version !== model.version || !isBpi(record.answers)) return null;
  const { unchanged, changed, withheld, reason } = sensitivity(record.answers);
  if (reason === "unseen")
    return "This combination of scores was absent from the training data. The model withheld a label.";
  if (reason === "weak")
    return "Training examples in this decision tree leaf had less than 80% agreement. The model withheld a label.";
  return (
    "Of 42 ways to change one answer, " +
    unchanged +
    " keep the same pattern, " +
    changed +
    " give a different pattern and " +
    withheld +
    " leave the result unclassified. This measures sensitivity to your answers, not medical certainty."
  );
}
export function assessBpi(answers: Answers): Assessment {
  const counts = countAnswers(answers);
  const decision = classify(counts);
  const label = decision.label;
  // A combined label or Sama has no single dominant dosha. Keep the full pattern and
  // compute response proportions separately.
  const dominant = DOSHAS.find((d) => d === label) || null;
  const scores = Object.fromEntries(
    DOSHAS.map((d, i) => [d, Math.round((1000 * counts[i]) / 21) / 10]),
  ) as Assessment["scores"];
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    answers,
    dominant,
    scores,
    version: model.version,
    method: "BPI adaptation · questionnaire label model",
    needsReview: !dominant,
    pattern: label,
  };
}
