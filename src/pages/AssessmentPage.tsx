// Prakriti questionnaire page supporting 21-item BPI and legacy 26-item draft/submission.
import type { Dispatch, SetStateAction } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { bpiQuestions, resumeStep } from "../../shared/bpi";
import { questions, type Answers, type Profile } from "../../shared/domain";
import { call, configured } from "../firebase";
import { records } from "../records";
import { Button, Tag } from "../components/ui";

export default function AssessmentPage({
  profile,
  draftReady,
  answers,
  setAnswers,
  step,
  setStep,
  legacy,
  setLegacy,
  busy,
  needProfile,
  run,
  submit,
  setNotice,
}: {
  profile: Profile;
  draftReady: boolean;
  answers: Answers;
  setAnswers: Dispatch<SetStateAction<Answers>>;
  step: number;
  setStep: Dispatch<SetStateAction<number>>;
  legacy: boolean;
  setLegacy: (v: boolean) => void;
  busy: boolean;
  needProfile: () => boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  submit: () => Promise<void>;
  setNotice: (text: string) => void;
}) {
  if (!profile.consent) {
    return (
      <section className="card">
        <h3>Before your first assessment</h3>
        <p>Save your profile to keep your responses and results.</p>
        <Button onClick={() => needProfile()}>Set up profile</Button>
      </section>
    );
  }
  if (!draftReady) {
    return <p role="status">Opening your draft…</p>;
  }

  const active =
    Object.keys(answers).some((k) => k.startsWith("bpi")) ||
    (!Object.keys(answers).length && !legacy)
      ? bpiQuestions
      : questions;
  const count = Object.keys(answers).length;
  const pages = Math.ceil(active.length / 5);
  const chunk = active.slice(step * 5, step * 5 + 5);

  return (
    <section className="card assessment">
      <div className="card-head">
        <div>
          <Tag>
            {active === bpiQuestions ? "BPI · 21 ITEMS" : "ORIGINAL · 26 ITEMS"}
          </Tag>
          <h2>Prakriti questionnaire</h2>
          {step === pages - 1 &&
            count < active.length &&
            resumeStep(answers) < step && (
              <button
                className="text-link"
                onClick={() => setStep(resumeStep(answers))}
              >
                Return to the first unanswered question
              </button>
            )}
          <p>
            Choose the closest description of your usual, long-term tendencies.
            This educational assessment has not been clinically validated.
          </p>
          {!count && (
            <label className="field">
              Questionnaire
              <select
                value={legacy ? "old" : "new"}
                onChange={(e) => {
                  setLegacy(e.target.value === "old");
                  setStep(0);
                }}
              >
                <option value="new">
                  Brief Prakriti Inventory adaptation · trained classifier
                </option>
                <option value="old">Original 26 items · rule scoring</option>
              </select>
            </label>
          )}
          <p>
            {active === bpiQuestions && (
              <>
                Adapted from{" "}
                <a
                  href="https://zenodo.org/records/17607907"
                  target="_blank"
                  rel="noreferrer"
                >
                  Holla &amp; Bhargav’s BPI study
                </a>
                . The model estimates a survey label from answer counts. It does
                not determine treatment.
              </>
            )}
          </p>
        </div>
      </div>
      <div className="progress-label">
        <b>{chunk[0]?.group}</b>
        <span>
          {count} of {active.length} answered · Page {step + 1} of {pages}
        </span>
      </div>
      <div className="track progress">
        <i style={{ width: `${(count / active.length) * 100}%` }} />
      </div>
      {/* Question IDs persist across page changes. Each option index is its scoring code. */}
      {chunk.map((q, i) => (
        <fieldset className="question" key={q.id}>
          <legend>
            <span>{step * 5 + i + 1}.</span> {q.title}
          </legend>
          <div className="answer-options">
            {q.options.map((option, index) => (
              <label
                key={option}
                className={
                  answers[q.id] === index ? "answer selected" : "answer"
                }
              >
                <input
                  type="radio"
                  name={q.id}
                  disabled={busy}
                  checked={answers[q.id] === index}
                  onChange={() => setAnswers((a) => ({ ...a, [q.id]: index }))}
                />
                <span>{option}</span>
                {answers[q.id] === index && <Check size={16} />}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <div className="assessment-actions">
        <Button
          secondary
          disabled={step === 0 || busy}
          onClick={() => (window.scrollTo(0, 0), setStep((s) => s - 1))}
        >
          <ChevronLeft size={16} />
          Previous
        </Button>
        <button
          className="text-link"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (!needProfile()) return;
              if (configured) await call("saveDraft", answers);
              else await records((r) => ({ ...r, answers }));
              setNotice("Draft saved.");
              window.scrollTo(0, 0);
            })
          }
        >
          Save draft
        </button>
        {count > 0 && (
          <button
            type="button"
            className="text-link"
            disabled={busy}
            onClick={() => {
              if (
                !window.confirm(
                  "Discard this draft and its unsaved changes? Completed assessments will be kept.",
                )
              )
                return;
              void run(async () => {
                if (configured) await call("saveDraft", {});
                else
                  await records((previous) => ({
                    ...previous,
                    answers: {},
                  }));
                setAnswers({});
                setLegacy(false);
                setStep(0);
                setNotice("Draft discarded.");
                window.scrollTo(0, 0);
              });
            }}
          >
            Discard draft
          </button>
        )}
        {step < pages - 1 ? (
          <Button
            disabled={busy}
            onClick={() => (window.scrollTo(0, 0), setStep((s) => s + 1))}
          >
            Continue
            <ChevronRight size={16} />
          </Button>
        ) : (
          <Button
            disabled={count !== active.length || busy}
            onClick={() => void submit()}
          >
            {busy ? "Calculating…" : "See my scores"}
          </Button>
        )}
      </div>
    </section>
  );
}
