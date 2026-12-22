import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyProfile, weekdays } from "../shared/domain.ts";
import { menuIdeas } from "../shared/menu.ts";

// These checks protect preference filtering. No diet is inferred from a model label.
test("seven days of suggestions respect the selected menu type", () => {
  for (const diet of ["Vegan", "Vegetarian", "Omnivore"] as const) {
    const draft = menuIdeas({ ...emptyProfile, consent: true, diet })!;
    assert.deepEqual(Object.keys(draft), weekdays);
    for (const day of weekdays) {
      assert.equal(draft[day].split("\n").length, 3);
      if (diet !== "Omnivore")
        assert.doesNotMatch(draft[day], /chicken|fish|egg/i);
      if (diet === "Vegan")
        assert.doesNotMatch(draft[day], /paneer|yogurt|curd|milk|ghee/i);
    }
  }
});
test("free-text restrictions and professional plans disable meal generation", () => {
  const profile = { ...emptyProfile, consent: true };
  for (const patch of [
    { consent: false },
    { age: 17 },
    { age: NaN },
    { history: "Medication" },
    { allergies: "Peanuts" },
  ]) {
    assert.equal(menuIdeas({ ...profile, ...patch }), null);
  }
  assert.equal(menuIdeas(profile, "Consultation menu"), null);
});

// Simulate an updated profile while an earlier menu is still open. Exact examples and
// user edits must be handled separately.
test("saved examples follow updated restrictions while edited entries survive", async () => {
  const { menuMatches, menuView } = await import("../shared/menu.ts");
  const profile = { ...emptyProfile, consent: true };
  const original = menuIdeas(profile)!;
  const edited = { ...original, Tuesday: "Review my own recipe" };
  for (const reason of [{ allergies: "example" }, { history: "example" }]) {
    const view = menuView({ ...profile, ...reason }, edited);
    assert.equal(view.hidden.length, 6);
    assert.equal(view.visible.Monday, "");
    assert.equal(view.visible.Tuesday, edited.Tuesday);
  }
  assert.equal(menuView(profile, edited, "Discuss meal plan").hidden.length, 6);
  assert.ok(
    menuView({ ...profile, diet: "Vegan" }, edited).hidden.includes("Monday"),
  );
  assert.deepEqual(menuView(profile, original).visible, original);
  assert.equal(menuMatches(original, edited), false);
  assert.equal(menuMatches(undefined, { Monday: "" }), true);
});
