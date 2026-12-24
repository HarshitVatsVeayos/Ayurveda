// Shared dashboard UI primitives, dosha bar display, training evidence panel, and JSON/PDF exports.
import type { ReactNode } from "react";
import { explainSensitivity, questionsFor, trainingEvidence } from "../../shared/bpi";
import { DOSHAS, type Assessment, type Profile } from "../../shared/domain";

export type Patient = {
  uid: string;
  profile: Profile;
  assessments: Assessment[];
};

export const date = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

export function Button({
  children,
  onClick,
  secondary = false,
  disabled = false,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  secondary?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={secondary ? "button secondary" : "button"}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

export function Tag({ children }: { children: ReactNode }) {
  return <span className="tag">{children}</span>;
}

// Older instruments lack comparable training counts. Hide the panel when the shared
// evidence helper cannot match the model version.
export function TrainingEvidence({ record }: { record: Assessment }) {
  const evidence = trainingEvidence(record);
  if (!evidence) return null;
  return (
    <div className={evidence.limited ? "alert" : "training-evidence"}>
      <strong>Training data for these scores</strong>
      <p>{evidence.text}</p>
      <small>
        These counts describe the study sample. They do not measure medical
        certainty.
      </small>
    </div>
  );
}

// Interpret the bars as shares of responses, including when no label was assigned.
export function Distribution({ assessment }: { assessment?: Assessment }) {
  return (
    <div className="distribution">
      {DOSHAS.map((d, i) => (
        <div className="dosha-row" key={d}>
          <div>
            <span className={`dot d${i}`} />
            <strong>{d}</strong>
            <span>{["Air & space", "Fire & water", "Earth & water"][i]}</span>
            <b>{assessment ? `${assessment.scores[d]}%` : "—"}</b>
          </div>
          <div className="track">
            <i
              className={`d${i}`}
              style={{ width: assessment ? `${assessment.scores[d]}%` : "0%" }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

// The browser creates an unencrypted export. Releasing the temporary URL after the click
// leaves the downloaded file under the user's control.
export function downloadJSON(data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "prakriti-data.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Load PDF support only when exporting. Use the saved assessment version for older records.
export async function report(a: Assessment, profile: Profile) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF();
  let y = 20;
  // Paginate wrapped lines individually so long notes can continue onto another page.
  const write = (s: string, size = 11) => {
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(s, 170);
    for (const line of lines) {
      if (y > 275) {
        pdf.addPage();
        y = 20;
      }
      pdf.text(line, 20, y);
      y += 7;
    }
    y += 3;
  };
  write("VEAYOS | Prakriti assessment", 20);
  write(`${profile.name || "Participant"} | ${date(a.createdAt)}`);
  write(`Method: ${a.method}. Version: ${a.version}.`);
  write(
    `Questionnaire scores: ${DOSHAS.map((d) => `${d}: ${a.scores[d]}%`).join(", ")}`,
  );
  write(
    "Scores are response proportions, not medical probabilities. This draft instrument is not clinically validated.",
  );
  write(
    "Questionnaire pattern: " +
      (a.pattern || a.dominant || "No label assigned"),
  );
  // Use the same evidence and one-answer sensitivity calculations as the screen.
  const evidence = trainingEvidence(a);
  if (evidence) write(evidence.text);
  const sensitivityNote = explainSensitivity(a);
  if (sensitivityNote) write(sensitivityNote);
  if (a.review?.correctedLabel)
    write("Practitioner correction: " + a.review.correctedLabel);
  write(`Review: ${a.review?.status || "Pending practitioner review"}`);
  if (a.ml)
    write(
      `Model ${a.ml.version}: ${a.ml.predicted}; agreement: ${!a.ml.disagreement}`,
    );
  if (a.review) write(`Practitioner note: ${a.review.note}`);
  if (a.review?.dietPlan) write("Meal plan: " + a.review.dietPlan);
  if (a.review?.routine) write("Routine: " + a.review.routine);
  if (a.review?.followUpDay)
    write("Suggested follow-up day: " + a.review.followUpDay);
  if (a.review?.therapyPlan) write("Consultation: " + a.review.therapyPlan);
  write("Responses", 15);

  questionsFor(a.answers).forEach((q) =>
    write(`${q.title}: ${q.options[a.answers[q.id]]}`),
  );
  write(
    "Discuss treatment and dietary suitability with a qualified practitioner. This report does not prescribe Panchakarma, medicines, or supplements.",
  );
  pdf.save("prakriti-assessment.pdf");
}
