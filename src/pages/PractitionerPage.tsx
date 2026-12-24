// Practitioner workspace: single-use patient invite codes, paginated shared patient list, and review forms.
import { Plus } from "lucide-react";
import { isBpi, questionsFor } from "../../shared/bpi";
import { DOSHAS } from "../../shared/domain";
import { call } from "../firebase";
import {
  Button,
  Distribution,
  TrainingEvidence,
  date,
  type Patient,
} from "../components/ui";

export type PaginatedPatients = {
  patients: Patient[];
  nextCursor: string | null;
};

export default function PractitionerPage({
  patients,
  patientsNextCursor,
  activeInvite,
  setActiveInvite,
  busy,
  run,
  reloadPatients,
  loadMorePatients,
  setNotice,
}: {
  patients: Patient[];
  patientsNextCursor: string | null;
  activeInvite: { code: string; expiresAt: string } | null;
  setActiveInvite: (inv: { code: string; expiresAt: string } | null) => void;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  reloadPatients: () => Promise<void>;
  loadMorePatients: () => Promise<void>;
  setNotice: (text: string) => void;
}) {
  return (
    <>
      <div className="alert">
        Only patients who accepted an invite from you and kept storage consent
        active appear here. Reviews are audited; corrections do not overwrite
        original model outputs.
      </div>
      <section className="card spaced">
        <h3>Invite a patient</h3>
        <p>
          Generate a single-use invite code (valid for 7 days) so a patient can
          link their profile and consent to share records.
        </p>
        <div className="stack">
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const invite = await call<{
                  code: string;
                  expiresAt: string;
                }>("createPatientInvite");
                setActiveInvite(invite);
                setNotice("Patient invite code generated.");
              })
            }
          >
            Generate invite code
            <Plus size={16} />
          </Button>
          {activeInvite && (
            <div className="clinic-row">
              <div>
                <strong className="uid">{activeInvite.code}</strong>
                <small>
                  Expires {date(activeInvite.expiresAt)} · Link:{" "}
                  {window.location.origin}/?invite={activeInvite.code}
                </small>
              </div>
              <button
                type="button"
                className="danger-button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await call("revokePatientInvite", {
                      code: activeInvite.code,
                    });
                    setActiveInvite(null);
                    setNotice("Invite code revoked.");
                  })
                }
              >
                Revoke invite
              </button>
            </div>
          )}
        </div>
      </section>
      {!patients.length && (
        <section className="card empty">
          <h3>No shared patients yet.</h3>
          <p>Generate an invite code above and share it with your patient.</p>
        </section>
      )}
      {patients.map((p) => (
        <section className="card spaced" key={p.uid}>
          <h3>{p.profile.name}</h3>
          <p>
            {p.profile.age} years · {p.profile.diet}
          </p>
          <p>
            Allergies: {p.profile.allergies || "None reported"} · History:{" "}
            {p.profile.history || "None provided"}
          </p>
          {p.assessments.map((a) => (
            <form
              className="review-form"
              key={a.id}
              onSubmit={(e) => {
                // Reload the shared patient list only after the review and audit write succeeds.
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(async () => {
                  await call("reviewAssessment", {
                    patientId: p.uid,
                    assessmentId: a.id,
                    note: f.get("note"),
                    dietPlan: f.get("dietPlan"),
                    routine: f.get("routine"),
                    therapyPlan: f.get("therapyPlan"),
                    ...(f.get("followUpDay")
                      ? { followUpDay: f.get("followUpDay") }
                      : {}),
                    status: f.get("status"),
                    ...(f.get("correctedLabel")
                      ? { correctedLabel: f.get("correctedLabel") }
                      : {}),
                  });
                  await reloadPatients();
                  setNotice("Review saved with an audit entry.");
                });
              }}
            >
              <h4>
                {date(a.createdAt)} ·{" "}
                {a.pattern || a.dominant || "Indeterminate"}
              </h4>
              <Distribution assessment={a} />
              <TrainingEvidence record={a} />
              <details>
                <summary>Assessment responses</summary>
                {questionsFor(a.answers).map((q) => (
                  <p key={q.id}>
                    {q.title}: {q.options[a.answers[q.id]]}
                  </p>
                ))}
              </details>
              <label className="field">
                Review note
                <textarea
                  name="note"
                  required
                  maxLength={5000}
                  defaultValue={a.review?.note}
                />
              </label>
              <label className="field">
                Personalized meal plan and substitutions
                <textarea
                  name="dietPlan"
                  maxLength={4000}
                  defaultValue={a.review?.dietPlan}
                />
              </label>
              <label className="field">
                Daily routine
                <textarea
                  name="routine"
                  maxLength={2000}
                  defaultValue={a.review?.routine}
                />
              </label>
              <label className="field">
                Panchakarma consultation outcome
                <textarea
                  name="therapyPlan"
                  maxLength={2000}
                  defaultValue={a.review?.therapyPlan}
                />
              </label>
              <label className="field">
                Suggested follow-up day
                <input
                  type="date"
                  name="followUpDay"
                  defaultValue={a.review?.followUpDay}
                />
                <small>
                  Only saved when the status is Follow-up needed.
                </small>
              </label>
              <div className="form-row">
                <label className="field">
                  Status
                  <select
                    name="status"
                    defaultValue={a.review?.status || "Follow-up needed"}
                  >
                    <option>Follow-up needed</option>
                    <option>Reviewed</option>
                  </select>
                </label>
                <label className="field">
                  Corrected label (optional)
                  <select
                    name="correctedLabel"
                    defaultValue={a.review?.correctedLabel || ""}
                  >
                    <option value="">No correction</option>
                    {(isBpi(a.answers)
                      ? [
                          ...DOSHAS,
                          "Vata-Pitta",
                          "Vata-Kapha",
                          "Pitta-Kapha",
                          "Sama",
                        ]
                      : DOSHAS
                    ).map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </label>
              </div>
              <Button type="submit" disabled={busy}>
                Save review
              </Button>
            </form>
          ))}
        </section>
      ))}
      {patientsNextCursor && (
        <div className="spaced">
          <Button
            secondary
            disabled={busy}
            onClick={() => void run(loadMorePatients)}
          >
            Load more patients
          </Button>
        </div>
      )}
    </>
  );
}
