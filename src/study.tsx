// Separate entry point. Never import dashboard state, Firebase, analytics,
// inference or previous reviews into a blinded data collection session.
import { createRoot } from "react-dom/client";
import { useState, type FormEvent } from "react";
import { prompts } from "../shared/prompts";
import responses from "../ml/bpi-responses.csv?raw";
import references from "../ml/bpi-references.csv?raw";
import "./study.css";

// Keep reviewer choices fixed and independent of any participant answers. Only the
// anonymous code links the two exports.
const labels = [
  "Kapha",
  "Pitta",
  "Pitta-Kapha",
  "Sama",
  "Vata",
  "Vata-Kapha",
  "Vata-Pitta",
];
const items = responses.trim().split(",").slice(1);
if (items.length !== prompts.length)
  throw Error("Study template is out of date");

// Anonymous linkage codes are generated locally. No name, email, account ID,
// assessment history or exact timestamp is needed for the label join.
function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return (
    "BPI-" +
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

// Each study code supplies a reproducible random ordering for every item.
// 6^21 fits within the 64 random bits already generated for the participant.
// The code determines presentation only. CSV columns and values stay canonical.
const permutations = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
function presentation(code: string) {
  let seed = BigInt("0x" + code.slice(4));
  return prompts.map(() => {
    const order = permutations[Number(seed % 6n)];
    seed /= 6n;
    return order;
  });
}

function Study() {
  const mode = location.search;
  const participant = mode === "?responses";
  const [code, setCode] = useState(() => (participant ? newCode() : ""));
  // Do not reshuffle when a selection updates the progress display.
  const [orders] = useState(() => (participant ? presentation(code) : []));
  const [saved, setSaved] = useState(false);
  const [answered, setAnswered] = useState(0);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    // Only values from the closed schema can be serialized into the CSV.
    if (!/^BPI-[A-F0-9]{16}$/.test(code)) return;
    const values = participant
      ? items.map((item) => String(data.get(item)))
      : [String(data.get("label"))];
    if (
      !values.every((v) => (participant ? ["V", "P", "K"] : labels).includes(v))
    )
      return;
    const header = participant ? responses : references;
    const csv = [header.trim(), [code, ...values].join(","), ""].join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    link.download = (participant ? "responses-" : "reference-") + code + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    setSaved(true);
    window.scrollTo(0, 0);
  }
  return (
    <>
      <header>
        <img src="/veayos.svg" alt="VEAYOS" />
        <strong>Independent assessment</strong>
      </header>
      {mode !== "?responses" && mode !== "?reference" ? (
        <>
          <h1>Study forms</h1>
          <p>
            Use separate sessions for each participant and reviewer. This page
            shows no scores. Use fictional data for demonstrations.
          </p>
          <a href="?responses">Participant questionnaire →</a>
          <a href="?reference">Independent reviewer →</a>
        </>
      ) : (
        <>
          <h1>
            {participant ? "Participant questionnaire" : "Independent review"}
          </h1>
          <p>
            {participant
              ? "Choose the closest description of your usual long-term tendencies. Give only the study code to the study coordinator for matching."
              : "Enter the assigned study code and your own assessment before seeing the model result or another reviewer’s label. If uncertain, leave the form unsubmitted."}
          </p>
          <p>
            No predictions are displayed. The form downloads an unencrypted CSV
            to this device. Keep the file private. Closing this tab clears
            unsaved entries.
          </p>
          <form
            autoComplete="off"
            onSubmit={save}
            onChange={(e) => {
              setSaved(false);
              if (participant)
                setAnswered(
                  e.currentTarget.querySelectorAll("input[type=radio]:checked")
                    .length,
                );
            }}
          >
            <label>
              Study code
              <input
                type="text"
                required
                readOnly={participant}
                pattern="BPI-[A-F0-9]{16}"
                maxLength={20}
                placeholder="BPI- followed by 16 hex digits"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
              />
            </label>
            {saved && (
              <aside role="status">
                Download requested. Check the file before clearing this form.{" "}
                <button type="button" onClick={() => location.reload()}>
                  Clear and start again
                </button>
              </aside>
            )}
            {participant && (
              <div className="count">
                {answered} of {items.length} answered
              </div>
            )}
            <label>
              <input type="checkbox" required /> I confirm consent for this
              study and local file storage, or I am using fictional test data.
            </label>
            {participant ? (
              prompts.map(([title, ...options], i) => (
                <fieldset key={items[i]}>
                  <legend>
                    {i + 1}. {title}
                  </legend>
                  {orders[i].map((j) => (
                    <label key={j}>
                      <input
                        type="radio"
                        required
                        name={items[i]}
                        value={"VPK"[j]}
                      />
                      {options[j]}
                    </label>
                  ))}
                </fieldset>
              ))
            ) : (
              <fieldset>
                <legend>My independent label</legend>
                {labels.map((label) => (
                  <label key={label}>
                    <input type="radio" required name="label" value={label} />
                    {label}
                  </label>
                ))}
              </fieldset>
            )}
            <button type="submit">
              Download {participant ? "responses" : "review"} CSV
            </button>
          </form>
        </>
      )}
      <footer>
        Adapted from Holla and Bhargav’s Brief Prakriti Inventory v2 · Zenodo
        17607907. Research use only. The adapted wording has no independent
        clinical validation.
      </footer>
    </>
  );
}
createRoot(document.getElementById("study")!).render(<Study />);
