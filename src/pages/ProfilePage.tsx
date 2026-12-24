// Profile settings, practitioner invite redemption, DPDPA consent withdrawal/history, and account export/deletion.
import { Suspense, lazy } from "react";
import { signOut, type User } from "firebase/auth";
import {
  ArrowUpRight,
  Check,
  Download,
  LogOut,
  ShieldCheck,
} from "lucide-react";
import {
  CONSENT_NOTICES,
  consentTransitions,
  type ConsentEvent,
  type ConsentPurpose,
} from "../../shared/consent";
import {
  emptyProfile,
  sources,
  type Answers,
  type Assessment,
  type CheckIn,
  type Profile,
} from "../../shared/domain";
import { auth, call, configured, localWorkspace } from "../firebase";
import { records } from "../records";
import { Button, Tag, date, downloadJSON } from "../components/ui";
import type { AssistantMessage } from "./LibraryAssistantPage";

const Evaluation = lazy(() => import("../Evaluation"));

export default function ProfilePage({
  user,
  profile,
  assessments,
  checkins,
  consents,
  answers,
  assistantAvailable,
  provider,
  consentField,
  inviteCodeInput,
  setInviteCodeInput,
  busy,
  resume,
  go,
  run,
  setAccount,
  setProfile,
  setAssessments,
  setCheckins,
  setConsents,
  setAnswers,
  setMessages,
  setStep,
  setUseAssistant,
  setNotice,
}: {
  user: User | null;
  profile: Profile;
  assessments: Assessment[];
  checkins: CheckIn[];
  consents: ConsentEvent[];
  answers: Answers;
  assistantAvailable: boolean;
  provider: string;
  consentField: "medGemmaConsent" | "bedrockConsent";
  inviteCodeInput: string;
  setInviteCodeInput: (v: string) => void;
  busy: boolean;
  resume: string;
  go: (p: string) => void;
  run: (work: () => Promise<void>) => Promise<void>;
  setAccount: (v: boolean) => void;
  setProfile: (p: Profile | ((cur: Profile) => Profile)) => void;
  setAssessments: (a: Assessment[]) => void;
  setCheckins: (c: CheckIn[]) => void;
  setConsents: (c: ConsentEvent[]) => void;
  setAnswers: (a: Answers) => void;
  setMessages: (m: AssistantMessage[]) => void;
  setStep: (s: number) => void;
  setUseAssistant: (v: boolean) => void;
  setNotice: (text: string) => void;
}) {
  return (
    <div className="dashboard-grid">
      <section className="card">
        <h3>Your personal profile</h3>
        <p>For adults 18 and over. Sharing is optional and can be revoked.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (configured && !user) {
              setAccount(true);
              return;
            }
            const f = new FormData(e.currentTarget);
            const p = {
              ...profile,
              name: String(f.get("name")),
              age: Number(f.get("age")),
              diet: String(f.get("diet")) as Profile["diet"],
              allergies: String(f.get("allergies")),
              history: String(f.get("history")),
              // Practitioner links are established only via acceptPatientInvite; profile
              // saves preserve the current link (or server clears it when consent is off).
              practitionerId: profile.practitionerId,
              consent: f.get("consent") === "on",
              medGemmaConsent: localWorkspace && f.has(consentField),
              bedrockConsent: !localWorkspace && f.has(consentField),
            };
            void run(async () => {
              if (!p.name.trim()) throw new Error("Enter your name.");
              p.name = p.name.trim();
              // Leave the independently managed menu out of profile writes.
              const { menu: _menu, ...fields } = p;
              if (configured) {
                await call("saveProfile", fields);
                if (auth?.currentUser?.uid !== user?.uid) return;
                setProfile((current) => ({ ...current, ...fields }));
              } else {
                const saved = await records((r) => {
                  const nextProfile = { ...r.profile, ...fields };
                  const added: ConsentEvent[] = consentTransitions(
                    r.profile,
                    nextProfile,
                  ).map(({ purpose, action }) => ({
                    id: crypto.randomUUID(),
                    purpose,
                    action,
                    noticeVersion: CONSENT_NOTICES[purpose].version,
                    recordedAt: new Date().toISOString(),
                  }));
                  return {
                    ...r,
                    profile: nextProfile,
                    consents: [...added, ...(r.consents ?? [])],
                  };
                });
                setProfile(saved.profile);
                setConsents(saved.consents ?? []);
              }
              if (resume) go(resume);
              else go("Overview");
              setNotice("Profile saved.");
            });
          }}
          key={
            profile.name +
            String(profile.consent) +
            String(profile[consentField]) +
            profile.practitionerId
          }
        >
          <label className="field">
            Name
            <input
              name="name"
              required
              maxLength={100}
              defaultValue={profile.name}
              placeholder="What should we call you?"
            />
          </label>
          <div className="form-row">
            <label className="field">
              Age
              <input
                name="age"
                type="number"
                min="18"
                max="120"
                required
                defaultValue={profile.consent || profile.name ? profile.age : ""}
              />
            </label>
            <label className="field">
              Dietary preference
              <select name="diet" defaultValue={profile.diet}>
                <option>Vegetarian</option>
                <option>Vegan</option>
                <option>Omnivore</option>
              </select>
            </label>
          </div>
          <label className="field">
            Food allergies
            <input
              name="allergies"
              maxLength={1000}
              defaultValue={profile.allergies}
              placeholder="Leave blank if none"
            />
          </label>
          <label className="field">
            Health conditions, medicines, or restrictions
            <textarea
              name="history"
              maxLength={3000}
              defaultValue={profile.history}
              placeholder="Optional"
            />
          </label>
          {/* Option A active: practitioner links are added via the invite card on the right.
              Option B (commented alternative): render a "Request practitioner access" input
              here that creates a pending request for doctor approval instead of an invite code. */}
          <label className="checkbox">
            <input
              name="consent"
              type="checkbox"
              required
              defaultChecked={profile.consent}
            />
            <span>
              I consent to storing my profile and assessments{" "}
              {configured
                ? localWorkspace
                  ? "in this local test workspace"
                  : "in this Firebase project"
                : "on this device in this browser"}
              . I understand this prototype is not a diagnosis.
            </span>
          </label>
          {assistantAvailable && (
            <label className="checkbox">
              <input
                name={consentField}
                type="checkbox"
                defaultChecked={profile[consentField]}
              />
              <span>
                I agree to send my questions and retrieved passages to{" "}
                {localWorkspace
                  ? "MedGemma on this computer"
                  : "Amazon Bedrock (Gemma 3 12B, Mumbai)"}
                . My profile and assessment answers are not automatically
                included. Keep identifying details out of questions.
              </span>
            </label>
          )}
          <Button type="submit" disabled={busy}>
            Save profile
            <Check size={16} />
          </Button>
        </form>
      </section>
      <div>
        <section className="card">
          <Tag>{configured ? "FIREBASE WORKSPACE" : "ON THIS DEVICE"}</Tag>
          <h3>{configured ? "Your account" : "Personal records"}</h3>
          <p>
            {configured
              ? user
                ? user.email
                : "Sign in to save your records securely."
              : "Records are stored only in this browser. Anyone with access to this browser profile can see them. Clearing site data removes them. Export a copy before switching devices."}
          </p>
          {localWorkspace && (
            <p>
              Local emulator workspace. Use test data only. Access is limited
              to this computer’s emulator services. Sign out to switch accounts.
            </p>
          )}
          {user && <p className="uid">User ID: {user.uid}</p>}
          {configured && (
            <Button
              secondary
              onClick={() => (user ? void signOut(auth!) : setAccount(true))}
            >
              {user ? (
                <>
                  <LogOut size={16} />
                  Sign out
                </>
              ) : (
                "Sign in"
              )}
            </Button>
          )}
          <div className="capabilities">
            <span>21-item BPI adaptation</span>
            <span>Reports and wellness journal</span>
            {configured && (
              <span>
                <ShieldCheck size={15} />
                Practitioner review
              </span>
            )}
          </div>
        </section>
        {/* Separate from the Profile form so users can accept a practitioner invite
            or withdraw sharing without overwriting other profile fields. */}
        {configured && user && (
          <section className="card spaced">
            <h3>Practitioner invite</h3>
            {profile.practitionerId ? (
              <>
                <p>
                  Linked practitioner:{" "}
                  <span className="uid">{profile.practitionerId}</span>
                </p>
                <button
                  type="button"
                  className="danger-button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await call("withdrawConsent", {
                        purpose: "practitioner_sharing" satisfies ConsentPurpose,
                      });
                      setNotice("Practitioner sharing withdrawn.");
                    })
                  }
                >
                  Disconnect practitioner
                </button>
              </>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = inviteCodeInput.trim();
                  if (!code) return;
                  void run(async () => {
                    if (!profile.consent)
                      throw new Error("Save your profile and consent first.");
                    const res = await call<{
                      ok: boolean;
                      practitionerId: string;
                    }>("acceptPatientInvite", { code });
                    setProfile((current) => ({
                      ...current,
                      practitionerId: res.practitionerId,
                    }));
                    setInviteCodeInput("");
                    setNotice("Practitioner sharing enabled.");
                  });
                }}
              >
                <p>
                  Enter the single-use invite code from your practitioner to
                  share your profile and assessments.
                </p>
                <label className="field">
                  Invite code
                  <input
                    name="inviteCode"
                    required
                    maxLength={32}
                    disabled={busy}
                    value={inviteCodeInput}
                    onChange={(e) => setInviteCodeInput(e.target.value)}
                    placeholder="e.g. ABCD2345EF"
                  />
                </label>
                <Button type="submit" disabled={busy || !inviteCodeInput.trim()}>
                  Accept invite
                  <Check size={16} />
                </Button>
              </form>
            )}
          </section>
        )}
        {/* Separate from the Profile form so users can withdraw any DPDPA purpose
            in one click without overwriting other profile settings or re-granting consent. */}
        <section className="card spaced">
          <h3>Consent and privacy</h3>
          <p>
            Withdraw any consent with one click. Withdrawing storage consent
            stops assessment writes, practitioner sharing, and AI use while
            keeping export and deletion available.
          </p>
          <p>Privacy and grievance contact: contact@veayos.com</p>
          <div className="clinic-members">
            <div className="clinic-row">
              <div>
                <strong>Storage</strong>
                <span className="tag">
                  {profile.consent ? "ACTIVE" : "WITHDRAWN"}
                </span>
              </div>
              {profile.consent && (
                <button
                  type="button"
                  className="danger-button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (configured) {
                        await call("withdrawConsent", {
                          purpose: "storage" satisfies ConsentPurpose,
                        });
                      } else {
                        const saved = await records((r) => ({
                          ...r,
                          profile: { ...r.profile, consent: false },
                          consents: [
                            {
                              id: crypto.randomUUID(),
                              purpose: "storage",
                              action: "withdrawn",
                              noticeVersion: CONSENT_NOTICES.storage.version,
                              recordedAt: new Date().toISOString(),
                            },
                            ...(r.consents ?? []),
                          ],
                        }));
                        setProfile(saved.profile);
                        setConsents(saved.consents ?? []);
                      }
                      setNotice("Storage consent withdrawn.");
                    })
                  }
                >
                  Withdraw storage consent
                </button>
              )}
            </div>
            {configured && (
              <div className="clinic-row">
                <div>
                  <strong>Practitioner sharing</strong>
                  <span className="tag">
                    {profile.practitionerId ? "ACTIVE" : "WITHDRAWN"}
                  </span>
                </div>
                {profile.practitionerId && (
                  <button
                    type="button"
                    className="danger-button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await call("withdrawConsent", {
                          purpose:
                            "practitioner_sharing" satisfies ConsentPurpose,
                        });
                        setNotice("Practitioner sharing withdrawn.");
                      })
                    }
                  >
                    Withdraw sharing
                  </button>
                )}
              </div>
            )}
            {assistantAvailable && (
              <div className="clinic-row">
                <div>
                  <strong>{provider} AI</strong>
                  <span className="tag">
                    {profile[consentField] ? "ACTIVE" : "WITHDRAWN"}
                  </span>
                </div>
                {profile[consentField] && (
                  <button
                    type="button"
                    className="danger-button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await call("withdrawConsent", {
                          purpose: (localWorkspace
                            ? "medgemma"
                            : "bedrock") satisfies ConsentPurpose,
                        });
                        setUseAssistant(false);
                        setNotice(provider + " consent withdrawn.");
                      })
                    }
                  >
                    Withdraw AI consent
                  </button>
                )}
              </div>
            )}
          </div>
          {/* Render append-only consent audit events (stored server-side on grant/withdrawal). */}
          {!!consents.length && (
            <details className="spaced">
              <summary>Consent history ({consents.length})</summary>
              <div className="consent-log">
                {consents.slice(0, 20).map((c) => (
                  <div key={c.id}>
                    <b>
                      {CONSENT_NOTICES[c.purpose]?.label || c.purpose} ·{" "}
                      {c.action}
                    </b>
                    <small>
                      {c.noticeVersion}
                      {c.recordedAt ? " · " + date(c.recordedAt) : ""}
                    </small>
                  </div>
                ))}
              </div>
            </details>
          )}
        </section>
        <section className="card spaced">
          <h3>Your data, your choice</h3>
          <p>
            Download your records as a JSON file or permanently remove them.
          </p>
          <div className="stack">
            {/* Cloud exports include nested records. Local exports use the current browser state. */}
            <Button
              secondary
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  downloadJSON(
                    configured
                      ? await call("exportData")
                      : {
                          profile,
                          assessments,
                          checkins,
                          answers,
                          consents,
                        },
                  ),
                )
              }
            >
              <Download size={16} />
              Export my data
            </Button>
            <button
              className="danger-button"
              disabled={busy}
              onClick={() => {
                if (
                  !window.confirm(
                    configured
                      ? "Delete your account and all saved records? This cannot be undone."
                      : "Delete all records saved in this browser? This cannot be undone.",
                  )
                )
                  return;
                void run(async () => {
                  if (configured) {
                    await call("deleteAccount");
                    await signOut(auth!);
                  } else await records(() => null);
                  setProfile(emptyProfile);
                  setAssessments([]);
                  setCheckins([]);
                  setConsents([]);
                  setAnswers({});
                  setMessages([]);
                  setStep(0);
                  go("Overview");
                  setNotice("Your records have been deleted.");
                });
              }}
            >
              {configured
                ? "Delete account and records"
                : "Delete local records"}
            </button>
          </div>
        </section>
        <section className="card spaced">
          <h3>About this prototype</h3>
          <p>
            Questionnaire scores describe your selected answers. The
            questionnaire has not been clinically validated.
          </p>
          <Suspense fallback={null}>
            <Evaluation />
          </Suspense>
          <a
            className="source-link"
            href="/study.html"
            target="_blank"
            rel="noreferrer"
          >
            Open separate study forms without predictions
          </a>
          {sources
            .filter((s) => s.url)
            .map((s) => (
              <a
                className="source-link"
                key={s.id}
                href={s.url}
                target="_blank"
                rel="noreferrer"
              >
                {s.title}
                <ArrowUpRight size={14} />
              </a>
            ))}
        </section>
      </div>
    </div>
  );
}
