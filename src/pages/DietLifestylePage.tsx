// Diet & lifestyle planner page combining practitioner nutrition guidance and weekly menus.
import type { User } from "firebase/auth";
import type { Assessment, Profile } from "../../shared/domain";
import { menuMatches, menuView } from "../../shared/menu";
import { auth, call, configured } from "../firebase";
import { records } from "../records";
import WeeklyMenu from "../WeeklyMenu";
import { Button, Tag, date } from "../components/ui";

export default function DietLifestylePage({
  user,
  profile,
  review,
  busy,
  setProfile,
  setResume,
  go,
  run,
  setNotice,
}: {
  user: User | null;
  profile: Profile;
  review: Assessment["review"];
  busy: boolean;
  setProfile: (p: Profile) => void;
  setResume: (p: string) => void;
  go: (p: string) => void;
  run: (work: () => Promise<void>) => Promise<void>;
  setNotice: (text: string) => void;
}) {
  return (
    <>
      {review && (review.dietPlan || review.routine) && (
        <section className="card care">
          <Tag>
            {review.status} · {date(review.at)}
          </Tag>
          {review.dietPlan && (
            <>
              <h3>Your practitioner’s meal plan</h3>
              <p>{review.dietPlan}</p>
            </>
          )}
          {review.routine && (
            <>
              <h3>Your daily routine</h3>
              <p>{review.routine}</p>
            </>
          )}
        </section>
      )}
      <section className="card">
        <h3>Dietary preferences</h3>
        <p>{profile.consent ? profile.diet : "No preferences saved."}</p>
        {profile.allergies && <p>Reported allergies · {profile.allergies}</p>}
        <Button
          secondary
          onClick={() => {
            setResume("Diet & lifestyle");
            go("Profile & settings");
          }}
        >
          Edit dietary preferences
        </Button>
      </section>
      {profile.consent && (
        <WeeklyMenu
          key={user?.uid ?? "local"}
          profile={profile}
          practitionerPlan={review?.dietPlan}
          busy={busy}
          notice={setNotice}
          save={(menu, original, done) =>
            void run(async () => {
              if (configured) {
                await call("saveMenu", { menu, original });
                if (auth?.currentUser?.uid !== user?.uid) return;
              } else {
                // Read again inside the write transaction. Another tab may have
                // changed restrictions or edited a day since this form opened.
                const saved = await records((previous) => {
                  if (!menuMatches(previous.profile.menu, original))
                    throw Error(
                      "Your saved menu changed. Copy your edits and reload before saving.",
                    );
                  if (
                    menuView(previous.profile, menu, review?.dietPlan).hidden
                      .length
                  )
                    throw Error(
                      "Dietary preferences changed. Reload and review your menu before saving.",
                    );
                  return {
                    ...previous,
                    profile: { ...previous.profile, menu },
                  };
                });
                setProfile(saved.profile);
              }
              done();
              setNotice("Your weekly meal plan is saved.");
              window.scrollTo(0, 0);
            })
          }
        />
      )}
    </>
  );
}
