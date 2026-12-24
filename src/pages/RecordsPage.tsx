// Stored assessment history, ML/sensitivity explanations, practitioner reviews, and PDF export.
import { Suspense, lazy } from "react";
import { ClipboardList, Download } from "lucide-react";
import { explainSensitivity, isBpi, questionsFor } from "../../shared/bpi";
import { DOSHAS, type Assessment, type Profile } from "../../shared/domain";
import {
  Button,
  Distribution,
  Tag,
  TrainingEvidence,
  date,
  report,
} from "../components/ui";

const Evaluation = lazy(() => import("../Evaluation"));

export default function RecordsPage({
  assessments,
  profile,
  go,
  run,
}: {
  assessments: Assessment[];
  profile: Profile;
  go: (p: string) => void;
  run: (work: () => Promise<void>) => Promise<void>;
}) {
  if (!assessments.length) {
    return (
      <section className="card empty">
        <ClipboardList size={40} />
        <h2>Your next chapter starts with a question.</h2>
        <p>Complete an assessment to see your scores and download a report.</p>
        <Button onClick={() => go("My assessment")}>Start my assessment</Button>
      </section>
    );
  }

  return (
    <>
      {assessments.map((a) => (
        <section className="card record" key={a.id}>
          <div className="card-head">
            <div>
              <Tag>{a.review?.status || "UNREVIEWED"}</Tag>
              <h3>
                {a.pattern
                  ? a.pattern + " questionnaire pattern"
                  : a.dominant
                    ? `${a.dominant}-leaning questionnaire pattern`
                    : "No clear dominant pattern"}
              </h3>
              <p>
                {date(a.createdAt)} · {a.version}
              </p>
            </div>
            <Button
              secondary
              onClick={() => void run(async () => report(a, profile))}
            >
              <Download size={16} />
              PDF report
            </Button>
          </div>
          <Distribution assessment={a} />
          <p>
            {a.method}.{" "}
            {a.needsReview
              ? "Review this pattern with a practitioner."
              : "Discuss this pattern with a practitioner."}
          </p>
          {a.ml && (
            <p>
              Model {a.ml.version}: {a.ml.predicted}.{" "}
              {DOSHAS.map(
                (d) =>
                  d + " " + (a.ml!.probabilities[d] * 100).toFixed(1) + "%",
              ).join(" · ")}
              .{" "}
              {a.ml.disagreement
                ? "Model and questionnaire disagree."
                : "Model and questionnaire agree."}{" "}
              These probabilities are not clinical confidence.
            </p>
          )}
          <TrainingEvidence record={a} />
          {isBpi(a.answers) && <p>{explainSensitivity(a)}</p>}
          {a.review && (
            <div className="alert">
              <strong>Practitioner feedback: </strong>
              {a.review.note}
              {a.review.followUpDay && (
                <p>
                  Suggested follow-up ·{" "}
                  {date(a.review.followUpDay + "T12:00:00")}
                </p>
              )}
              {a.review.correctedLabel &&
                ` · Corrected label: ${a.review.correctedLabel}`}
            </div>
          )}
          {isBpi(a.answers) && (
            <Suspense fallback={null}>
              <Evaluation version={a.version} />
            </Suspense>
          )}
          <details>
            <summary>What contributed to this result?</summary>
            <div className="response-list">
              {questionsFor(a.answers).map((q) => (
                <div key={q.id}>
                  <span>{q.title}</span>
                  <b>{q.options[a.answers[q.id]]}</b>
                  <Tag>{DOSHAS[a.answers[q.id]]}</Tag>
                </div>
              ))}
            </div>
          </details>
        </section>
      ))}
    </>
  );
}
