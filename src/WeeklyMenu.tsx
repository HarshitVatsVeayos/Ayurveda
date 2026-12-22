import { useState } from "react";
import { weekdays, type Profile } from "../shared/domain";
import { menuMatches, menuView, type Menu } from "../shared/menu";

// Keep the originally loaded menu alongside pending edits. Live changes to a
// practitioner's plan take effect immediately, without losing manual notes.
export default function WeeklyMenu({
  profile,
  practitionerPlan,
  busy,
  save,
  notice,
}: {
  profile: Profile;
  practitionerPlan?: string;
  busy: boolean;
  save: (menu: Menu, original: Menu, done: () => void) => void;
  notice: (text: string) => void;
}) {
  // Before the first edit, follow profile updates directly. Afterward, compare
  // incoming menus with the snapshot captured at the start of this edit.
  const [draft, setDraft] = useState<{ original: Menu; entries: Menu }>();
  const original = draft?.original ?? profile.menu ?? {};
  const entries = draft?.entries ?? original;
  const { ideas, visible, hidden } = menuView(
    profile,
    entries,
    practitionerPlan,
  );
  const conflict = !!draft && !menuMatches(profile.menu, original);
  const planned = weekdays.filter((day) => visible[day].trim()).length;
  return (
    <section className="card spaced">
      <h3>My weekly meal plan</h3>
      <p>
        {planned
          ? planned + " of 7 days planned."
          : "Add your own meals or notes for each day. Leave unplanned days blank."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (conflict || busy) return;
          // Hidden entries remain in the draft until the user confirms their removal.
          // Cancelling must leave the original data intact.
          if (
            hidden.length &&
            !window.confirm(
              "Saving removes hidden examples for " +
                hidden.join(", ") +
                ". Keep all other entries and save?",
            )
          )
            return;
          const menu = Object.fromEntries(
            weekdays.map((day) => [day, visible[day].trim()]),
          );
          save(menu, original, () => setDraft(undefined));
        }}
      >
        {conflict && (
          <div className="alert" role="alert">
            Your saved menu changed in another session. Copy any edits you want
            to keep before loading it.
            <button
              type="button"
              className="text-link"
              onClick={() => setDraft(undefined)}
            >
              Load saved menu
            </button>
          </div>
        )}
        {!!hidden.length && (
          <p role="alert" className="alert">
            Hidden examples for {hidden.join(", ")} no longer match your
            settings or practitioner guidance. Saving will replace those
            entries. Review your own notes separately.
          </p>
        )}
        {ideas ? (
          <div className="menu-suggestions">
            <p>
              Try a {profile.diet.toLowerCase()} draft. Check ingredients before
              use. These examples follow your food preference and do not use
              dosha scores. Save after editing.
            </p>
            <button
              type="button"
              className="text-link"
              disabled={busy || conflict}
              onClick={() => {
                // Fill only unplanned days. Preserve manual edits and the original
                // snapshot for the conflict check.
                const updated = { ...entries };
                const empty = weekdays.filter((day) => !visible[day].trim());
                for (const day of empty) updated[day] = ideas[day];
                if (empty.length) setDraft({ original, entries: updated });
                notice(
                  empty.length
                    ? "Draft added to " +
                        empty.length +
                        " empty days. Review and save your plan."
                    : "All days already have entries.",
                );
              }}
            >
              Fill empty days
            </button>
          </div>
        ) : (
          <p>
            Use your practitioner’s guidance for planning. Automatic drafts are
            off when restrictions or a practitioner plan are recorded. Personal
            entries have not been screened for restrictions.
          </p>
        )}
        <div className="meal-grid">
          {weekdays.map((day) => (
            <label className="field" key={day}>
              {day}
              <textarea
                name={day}
                rows={5}
                maxLength={1000}
                disabled={busy}
                value={visible[day]}
                onChange={(e) =>
                  setDraft({
                    original,
                    entries: { ...entries, [day]: e.target.value },
                  })
                }
              />
            </label>
          ))}
        </div>
        <button type="submit" className="button" disabled={busy || conflict}>
          Save meal plan
        </button>
      </form>
    </section>
  );
}
