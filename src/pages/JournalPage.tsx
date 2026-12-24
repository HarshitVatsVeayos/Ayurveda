// Daily wellness check-ins and 7-day energy rhythm view.
import { Plus, Sun } from "lucide-react";
import type { CheckIn, Profile } from "../../shared/domain";
import { call, configured } from "../firebase";
import { records } from "../records";
import { Button, Tag, date } from "../components/ui";

export default function JournalPage({
  profile,
  checkins,
  busy,
  needProfile,
  setCheckins,
  run,
  setNotice,
}: {
  profile: Profile;
  checkins: CheckIn[];
  busy: boolean;
  needProfile: () => boolean;
  setCheckins: (c: CheckIn[]) => void;
  run: (work: () => Promise<void>) => Promise<void>;
  setNotice: (text: string) => void;
}) {
  if (!profile.consent) {
    return (
      <section className="card">
        <h3>Set up your journal</h3>
        <p>Create your profile to start saving check-ins.</p>
        <Button onClick={() => needProfile()}>Set up profile</Button>
      </section>
    );
  }

  return (
    <div className="dashboard-grid">
      <section className="card">
        <Tag>TODAY’S CHECK-IN</Tag>
        <h3>How are you feeling?</h3>
        <p>These observations are separate from your Prakriti assessment.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!needProfile()) return;
            const form = e.currentTarget;
            const f = new FormData(form);
            void run(async () => {
              const entry = {
                sleep: Number(f.get("sleep")),
                energy: Number(f.get("energy")),
                digestion: Number(f.get("digestion")),
                note: String(f.get("note")),
              };
              if (configured) await call("addCheckIn", entry);
              else {
                const saved = await records((r) => ({
                  ...r,
                  checkins: [
                    {
                      ...entry,
                      id: crypto.randomUUID(),
                      createdAt: new Date().toISOString(),
                    },
                    ...r.checkins,
                  ],
                }));
                setCheckins(saved.checkins);
              }
              form.reset();
              window.scrollTo(0, 0);
              setNotice("Your check-in is saved.");
            });
          }}
        >
          {["Sleep", "Energy", "Digestion"].map((label) => (
            <label className="field" key={label}>
              {label}
              <select name={label.toLowerCase()} required defaultValue="">
                <option value="" disabled>
                  Choose a rating
                </option>
                {["Very low", "Low", "Okay", "Good", "Very good"].map(
                  (s, i) => (
                    <option key={s} value={i + 1}>
                      {i + 1} — {s}
                    </option>
                  ),
                )}
              </select>
            </label>
          ))}
          <label className="field">
            Anything you noticed?
            <textarea
              name="note"
              maxLength={1000}
              placeholder="A short reflection on your day…"
            />
          </label>
          <Button type="submit" disabled={busy}>
            Save check-in
            <Plus size={16} />
          </Button>
        </form>
      </section>
      <section className="card">
        <h3>Your recent rhythm</h3>
        {checkins.length ? (
          <>
            <div
              className="trend"
              aria-label="Energy scores for the last seven check-ins"
            >
              {checkins
                .slice(0, 7)
                .reverse()
                .map((c) => (
                  <div key={c.id}>
                    <b>{c.energy}/5</b>
                    <i style={{ height: `${c.energy * 22}px` }} />
                    <small>
                      {new Date(c.createdAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                      })}
                    </small>
                  </div>
                ))}
            </div>
            <p className="muted">Self-reported energy · last seven entries</p>
            {checkins.slice(0, 10).map((c) => (
              <article className="journal-entry" key={c.id}>
                <b>{date(c.createdAt)}</b>
                <p>
                  Sleep {c.sleep}/5 · Energy {c.energy}/5 · Digestion{" "}
                  {c.digestion}/5
                </p>
                {c.note && <p>{c.note}</p>}
              </article>
            ))}
          </>
        ) : (
          <div className="empty">
            <Sun size={36} />
            <h3>Your story starts here.</h3>
            <p>Save your first check-in to begin noticing patterns.</p>
          </div>
        )}
      </section>
    </div>
  );
}
