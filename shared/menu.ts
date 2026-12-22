// Culinary examples only. Practitioner instructions and personal restrictions
// cannot be inferred reliably from free text or questionnaire scores.
import { weekdays, type Profile } from "./domain.ts";
// Each array position represents the same weekday across all meal types.
const breakfast = [
  "Vegetable poha",
  "Idli with coconut chutney",
  "Oats with banana",
  "Moong chilla",
  "Vegetable upma",
  "Dosa with sambar",
  "Besan chilla",
];
const lunch = [
  "Rajma and rice",
  "Dal with roti and spinach",
  "Vegetable pulao with chickpeas",
  "Rice and mixed vegetable sambar",
  "Chana masala with roti",
  "Lemon rice with lentils",
  "Vegetable khichdi",
];
const dinners = {
  Vegan: [
    "Tofu bhurji with roti",
    "Vegetable dalia",
    "Vegetable stew with appam",
    "Lentil soup with millet",
    "Peas and tofu with rice",
    "Vegetable dal and roti",
    "Chickpea salad with flatbread",
  ],
  Vegetarian: [
    "Paneer bhurji with roti",
    "Vegetable dalia with yogurt",
    "Vegetable stew with appam",
    "Lentil soup with millet",
    "Matar paneer with rice",
    "Vegetable dal and roti",
    "Curd rice with vegetables",
  ],
  Omnivore: [
    "Egg bhurji with roti",
    "Vegetable dalia",
    "Chicken stew with appam",
    "Lentil soup with millet",
    "Fish curry with rice",
    "Vegetable dal and roti",
    "Chickpea salad with flatbread",
  ],
};
// Suppress automatic examples whenever a restriction, medical history or practitioner
// plan is present. Free-form notes receive no ingredient screening.
export function menuIdeas(profile: Profile, practitionerPlan?: string) {
  if (
    !profile.consent ||
    !Number.isInteger(profile.age) ||
    profile.age < 18 ||
    profile.age > 120 ||
    profile.allergies.trim() ||
    profile.history.trim() ||
    practitionerPlan?.trim() ||
    !Object.hasOwn(dinners, profile.diet)
  )
    return null;
  return template(profile.diet);
}
function template(diet: Profile["diet"]) {
  return Object.fromEntries(
    weekdays.map((day, i) => [
      day,
      [
        "Breakfast — " + breakfast[i],
        "Lunch — " + lunch[i],
        "Dinner — " + dinners[diet][i],
      ].join("\n"),
    ]),
  );
}

// Older menus have no origin metadata. Match a whole day of example text
// exactly, never guess whether a free-form entry is safe from its ingredients.
const examples = new Set(
  Object.keys(dinners).flatMap((diet) =>
    Object.values(template(diet as Profile["diet"])),
  ),
);

export type Menu = Record<string, string>;

// Recompute visibility on every edit or profile update. Return hidden day names
// separately so the form can confirm removal before writing.
export function menuView(
  profile: Profile,
  menu: Menu,
  practitionerPlan?: string,
) {
  const ideas = menuIdeas(profile, practitionerPlan);
  const hidden: string[] = [];
  const visible: Menu = {};
  for (const day of weekdays) {
    const entry = menu[day] ?? "";
    const outdated =
      examples.has(entry.trim()) && entry.trim() !== ideas?.[day];
    if (outdated) hidden.push(day);
    visible[day] = outdated ? "" : entry;
  }
  return { ideas, visible, hidden };
}

// Compare the snapshot the editor opened against storage inside the write
// transaction. Missing and blank days represent the same unplanned day.
export function menuMatches(current: Menu | undefined, original: Menu) {
  return weekdays.every(
    (day) => (current?.[day] ?? "") === (original[day] ?? ""),
  );
}
