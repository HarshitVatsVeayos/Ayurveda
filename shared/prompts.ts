// Concise English adaptations of Table 3, Holla & Bhargav (Zenodo 17607907).
// The wording differs from the published instrument. Only the response coding
// and item order are shared. These prompts have no independent clinical validation.
// Shared wording only. The blinded collection page must never import the classifier.
// Each tuple stores the title followed by Vata, Pitta and Kapha descriptions.
// The study page shuffles display positions while keeping these indices for export.
export const prompts: [string, string, string, string][] = [
  ["Skin texture", "Rough or dry patches", "Soft and warm", "Clear and oily"],
  [
    "Hair texture",
    "Brittle, dry or split",
    "Moderate thickness and relatively straight",
    "Dense and smooth",
  ],
  [
    "Everyday movements",
    "Frequently fidgeting",
    "Agile and coordinated",
    "Usually at a relaxed pace",
  ],
  [
    "Physical endurance",
    "Short bursts followed by fatigue",
    "Enjoy strenuous exertion",
    "Can sustain moderate effort for a long time",
  ],
  [
    "Typical illness pattern",
    "Symptoms change rapidly",
    "Symptoms often feel intense",
    "Infrequent illness with a slower recovery",
  ],
  [
    "Appetite",
    "Unpredictable hunger",
    "Strong hunger, especially if meals are late",
    "Can comfortably miss a meal",
  ],
  [
    "Meal size",
    "Varies widely",
    "Large meals followed by renewed hunger",
    "Moderate portions keep me full",
  ],
  [
    "Thirst",
    "Changes considerably",
    "Frequent, with a preference for cool drinks",
    "Often little thirst",
  ],
  [
    "Perspiration",
    "Very little even with activity",
    "Sweat easily, often with a strong odor",
    "Mostly during exertion",
  ],
  [
    "Recall",
    "Fast to learn but easily forgotten",
    "Detailed, affected by emotions",
    "Slow to learn but long-lasting",
  ],
  [
    "Sleep",
    "Light and easily disturbed",
    "Sound but can stay up when occupied",
    "Long and deep, difficult to interrupt",
  ],
  [
    "Temperature preference",
    "Strongly prefer warmth and dislike cold",
    "Prefer cool places and dislike heat",
    "Prefer mild warmth but tolerate cold",
  ],
  [
    "Starting work",
    "Excited initially, interest varies",
    "Quick to lead and pursue a target",
    "Gradual start followed by steady effort",
  ],
  [
    "Emotional reactions",
    "Frequent changes",
    "Intense responses",
    "Generally even responses",
  ],
  [
    "Speaking style",
    "Rapid shifts between ideas",
    "Precise and direct",
    "Measured and gentle",
  ],
  [
    "Competition",
    "Find it stressful and avoid it",
    "Enjoy the challenge and feel driven",
    "Usually stay composed under pressure",
  ],
  [
    "Bowel pattern",
    "Dry, hard or irregular",
    "Often loose or frequent",
    "Well formed, sometimes sticky",
  ],
  [
    "Losing weight",
    "Weight comes off very easily",
    "Responds readily to intentional changes",
    "Usually takes prolonged effort",
  ],
  [
    "Mental focus",
    "Restless and distractible",
    "Sharp but prone to agitation",
    "Calm and unhurried",
  ],
  [
    "Temperament",
    "Sensitive and prone to worry",
    "Passionate and easily angered",
    "Patient and slow to detach",
  ],
  [
    "Taste preferences",
    "Variety, often warm, sour or salty",
    "Bold flavors with refreshing drinks",
    "Rich or sweet foods, mild seasoning",
  ],
];
