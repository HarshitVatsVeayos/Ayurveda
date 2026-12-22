// Shared record contracts for the browser and Firebase. The Vata, Pitta, Kapha order
// determines how stored option indices are decoded.
export const DOSHAS = ["Vata", "Pitta", "Kapha"] as const;
export type Dosha = (typeof DOSHAS)[number];
export type Question = {
  id: string;
  group: string;
  title: string;
  options: [string, string, string];
};
// Legacy 26-item form. Stable IDs and option positions let saved drafts and old reports
// retain their original meaning.
const rows: [string, string, string, string, string, string][] = [
  [
    "frame",
    "Body",
    "Your natural body frame",
    "Light and slender",
    "Medium build",
    "Broad and sturdy",
  ],
  [
    "weight",
    "Body",
    "Your usual weight pattern",
    "Difficult to gain",
    "Fairly steady",
    "Easy to gain",
  ],
  [
    "skin",
    "Body",
    "Your usual skin texture",
    "Dry or rough",
    "Warm or sensitive",
    "Soft or oily",
  ],
  [
    "temperature",
    "Body",
    "Your temperature preference",
    "Prefer warmth",
    "Prefer cool surroundings",
    "Comfortable in mild warmth",
  ],
  [
    "hair",
    "Body",
    "Your natural hair texture",
    "Dry or fine",
    "Fine and soft",
    "Thick and oily",
  ],
  [
    "hands",
    "Body",
    "Your hands and feet are usually",
    "Cold",
    "Warm",
    "Cool but comfortable",
  ],
  [
    "movement",
    "Body",
    "Your natural walking pace",
    "Quick and variable",
    "Brisk and purposeful",
    "Slow and steady",
  ],
  [
    "appetite",
    "Digestion",
    "Your usual appetite",
    "Variable",
    "Strong and regular",
    "Steady but modest",
  ],
  [
    "digestion",
    "Digestion",
    "Your usual digestion pattern",
    "Irregular",
    "Quick",
    "Slow",
  ],
  [
    "thirst",
    "Digestion",
    "Your usual thirst",
    "Variable",
    "Frequent",
    "Infrequent",
  ],
  [
    "meal",
    "Digestion",
    "How you feel when a meal is delayed",
    "Unsettled or distracted",
    "Irritable or very hungry",
    "Usually comfortable",
  ],
  [
    "bowel",
    "Digestion",
    "Your long-term bowel pattern",
    "Tends toward dryness",
    "Tends toward looseness",
    "Regular and formed",
  ],
  [
    "sleep",
    "Rest & energy",
    "Your usual sleep depth",
    "Light or interrupted",
    "Moderate",
    "Deep",
  ],
  [
    "duration",
    "Rest & energy",
    "Your natural sleep duration",
    "Short or variable",
    "Moderate and consistent",
    "Long",
  ],
  [
    "waking",
    "Rest & energy",
    "How you usually wake up",
    "Quickly but inconsistently rested",
    "Alert and ready",
    "Slowly and gradually",
  ],
  [
    "energy",
    "Rest & energy",
    "Your daily energy pattern",
    "Comes in bursts",
    "Focused and sustained",
    "Steady and gradual",
  ],
  [
    "stamina",
    "Rest & energy",
    "Your natural physical stamina",
    "Quick to tire",
    "Moderate",
    "Long-lasting",
  ],
  [
    "speech",
    "Mind & habits",
    "Your natural speech pattern",
    "Fast and animated",
    "Clear and direct",
    "Slow and measured",
  ],
  [
    "learning",
    "Mind & habits",
    "How you tend to learn",
    "Quickly, with changing interests",
    "Analytically and precisely",
    "Gradually through repetition",
  ],
  [
    "memory",
    "Mind & habits",
    "Your usual memory pattern",
    "Quick to learn, quick to forget",
    "Sharp and selective",
    "Slow to learn, long to retain",
  ],
  [
    "stress",
    "Mind & habits",
    "Your familiar response to stress",
    "Worry or restlessness",
    "Frustration or impatience",
    "Withdrawal or inertia",
  ],
  [
    "planning",
    "Mind & habits",
    "Your approach to planning",
    "Spontaneous and flexible",
    "Organized and goal-oriented",
    "Consistent and deliberate",
  ],
  [
    "change",
    "Mind & habits",
    "Your response to change",
    "Excited, sometimes unsettled",
    "Evaluate and take charge",
    "Prefer familiar routines",
  ],
  [
    "focus",
    "Mind & habits",
    "Your attention pattern",
    "Moves between interests",
    "Intense and focused",
    "Steady once engaged",
  ],
  [
    "activity",
    "Mind & habits",
    "Your preferred activity style",
    "Variety and exploration",
    "Challenge and achievement",
    "Comfort and consistency",
  ],
  [
    "routine",
    "Mind & habits",
    "Your usual daily routine",
    "Changes frequently",
    "Structured and efficient",
    "Stable and unhurried",
  ],
];
export const questions: Question[] = rows.map(
  ([id, group, title, a, b, c]) => ({ id, group, title, options: [a, b, c] }),
);
export const QUESTION_VERSION = "draft-26-v1";
// Answers map stable question IDs to zero-based option indices. A draft may contain only
// a subset of the instrument.
export type Answers = Record<string, number>;
// Keep the original assessment and practitioner review together but distinct. Optional
// fields accommodate records from earlier instruments.
export type Assessment = {
  pattern?: string | null;
  id: string;
  createdAt: string;
  scores: Record<Dosha, number>;
  dominant: Dosha | null;
  needsReview: boolean;
  answers: Answers;
  method: string;
  version: string;
  review?: {
    note: string;
    status: string;
    reviewer: string;
    at: string;
    dietPlan?: string;
    routine?: string;
    therapyPlan?: string;
    followUpDay?: string;
    correctedLabel?:
      Dosha | "Vata-Pitta" | "Vata-Kapha" | "Pitta-Kapha" | "Sama";
  };
  ml?: {
    probabilities: Record<Dosha, number>;
    predicted: Dosha;
    version: string;
    disagreement: boolean;
  };
};
// General consent, model-specific consent and practitioner sharing are separate
// decisions. A missing Bedrock flag grants no access.
export type Profile = {
  menu?: Record<string, string>;
  name: string;
  age: number;
  diet: "Vegetarian" | "Vegan" | "Omnivore";
  allergies: string;
  history: string;
  practitionerId: string;
  consent: boolean;
  bedrockConsent?: boolean;
  medGemmaConsent: boolean;
};
export const emptyProfile: Profile = {
  name: "",
  age: 18,
  diet: "Vegetarian",
  allergies: "",
  history: "",
  practitionerId: "",
  consent: false,
  medGemmaConsent: false,
  bedrockConsent: false,
};
export type CheckIn = {
  id: string;
  createdAt: string;
  sleep: number;
  energy: number;
  digestion: number;
  note: string;
};
// Score the legacy form by response frequency. The BPI questionnaire has its own decision
// policy in bpi.ts.
export function assess(
  answers: Answers,
  now = new Date().toISOString(),
): Assessment {
  const counts = [0, 0, 0];
  for (const q of questions) {
    const answer = answers[q.id];
    if (!Number.isInteger(answer) || answer < 0 || answer > 2)
      throw new Error("Please answer all 26 questions.");
    counts[answer]++;
  }
  const ordered = counts.map((n, i) => ({ n, i })).sort((a, b) => b.n - a.n);
  // This draft rule withholds a dominant label for a lead below four answers. It is a
  // heuristic without clinical calibration.
  const needsReview = ordered[0].n - ordered[1].n < 4;
  return {
    id: crypto.randomUUID(),
    createdAt: now,
    scores: Object.fromEntries(
      DOSHAS.map((d, i) => [
        d,
        Math.round((counts[i] / questions.length) * 100),
      ]),
    ) as Record<Dosha, number>,
    dominant: needsReview ? null : DOSHAS[ordered[0].i],
    needsReview,
    answers,
    method: "Questionnaire scoring · unvalidated prototype",
    version: QUESTION_VERSION,
  };
}
// Short educational cards supplement unrestricted book searches.
export const sources = [
  {
    id: "nccih",
    title: "NCCIH · Ayurvedic Medicine: In Depth",
    url: "https://www.nccih.nih.gov/health/ayurvedic-medicine-in-depth",
    text: "Evidence for many Ayurvedic treatments is limited. Some Ayurvedic preparations can contain toxic metals. Discuss complementary care with a healthcare professional; do not delay necessary medical care.",
  },
  {
    id: "tridoshax",
    title: "TriDoshaX · Research paper",
    url: "https://ijarcce.com/wp-content/uploads/2026/06/IJARCCE.2026.15661-TriDoshaX.pdf",
    text: "TriDoshaX describes a questionnaire-based Prakriti classification system using Random Forest and rule-based scoring, with a retrieval-augmented assistant. Classification performance is not evidence of treatment effectiveness.",
  },
  {
    id: "app",
    title: "Prakriti · Prototype methodology",
    url: "",
    text: "The 21-item BPI adaptation estimates a questionnaire label from counts of Vata, Pitta and Kapha responses. The alternative 26-item questionnaire uses equal weights. The scores are response proportions. Neither instrument estimates clinical probability. Current symptoms are logged separately.",
  },
];
// Rank short built-in references separately from the Sanskrit lemma index.
// Rank the small built-in collection by keyword overlap. The Sanskrit corpus uses a
// separate index in library.ts.
export function retrieve(query: string) {
  const terms = query
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length > 2);
  return sources
    .map((s) => ({
      s,
      score: terms.reduce(
        (n, t) => n + (s.text.toLowerCase().includes(t) ? 1 : 0),
        0,
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.s);
}
// Therapy descriptions support practitioner discussion. They contain no patient-specific
// eligibility decision.
export const therapies = [
  {
    name: "Vamana",
    type: "Therapeutic emesis",
    description:
      "An invasive procedure requiring a qualified practitioner’s assessment and supervision.",
  },
  {
    name: "Virechana",
    type: "Therapeutic purgation",
    description:
      "An invasive procedure whose suitability depends on clinical history and examination.",
  },
  {
    name: "Basti",
    type: "Medicated enema",
    description:
      "A practitioner-administered therapy. This app does not recommend preparations or schedules.",
  },
  {
    name: "Nasya",
    type: "Nasal therapy",
    description:
      "Route, substances, and suitability require professional assessment.",
  },
  {
    name: "Raktamokshana",
    type: "Bloodletting",
    description:
      "An invasive intervention requiring clinical assessment; never a self-care recommendation.",
  },
];
export const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
// Keep the stored day text in calendar order while omitting blank days.
export function mealPlan(profile: Profile) {
  return weekdays
    .filter((day) => profile.menu?.[day]?.trim())
    .map((day) => ({ day, text: profile.menu![day] }));
}
