import { useEffect, useState } from "react";
import model from "../shared/bpi-model";
import type report from "../public/evaluation.json";

type Report = typeof report;
const pct = (n: number) => (n * 100).toFixed(2) + "%";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

// Load aggregate metrics only when opened. Never send personal answers or
// display a model report against an assessment made with another version.
export default function Evaluation({
  version = model.version,
}: {
  version?: string;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Report>();
  const [error, setError] = useState("");
  const [mode, setMode] = useState("policy");
  // Fetch the aggregate report on expansion. Closing the panel cancels any pending
  // request so a stale response cannot replace the next view.
  useEffect(() => {
    if (!open || data) return;
    const controller = new AbortController();
    setError("");
    fetch("/evaluation.json", { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const metrics: Report = await r.json();
        // Only compare records, model and report from the same version.
        if (metrics.version !== version || metrics.version !== model.version) {
          setError("The available report covers a different model version.");
          return;
        }
        setData(metrics);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Report unavailable. Reopen this section to retry.");
      });
    return () => controller.abort();
  }, [open, version, data]);
  return (
    <details
      className="evaluation"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>How was this model evaluated?</summary>
      {open &&
        (error ? (
          <p role="alert">{error}</p>
        ) : data ? (
          <Metrics data={data} mode={mode} change={setMode} />
        ) : (
          <p role="status">Loading model results…</p>
        ))}
    </details>
  );
}

function Metrics({
  data,
  mode,
  change,
}: {
  data: Report;
  mode: string;
  change: (value: string) => void;
}) {
  const policy = data.held_out.app_policy;
  const trial = data.unseen_fallback;
  const fallback = trial.overall;
  // The deployed policy has an extra withheld column. The raw tree and unseen-count
  // stress test both return a class for every row.
  const actual = mode === "policy";
  const stress = mode === "stress";
  const result = stress ? data.unseen_counts : actual ? policy : data.held_out;
  const matrix = result.confusion;
  const labels = data.classes;
  // Include withheld records in the denominator while counting only the seven label
  // positions on the diagonal as matches.
  const total = sum(matrix.map(sum));
  const matched = sum(matrix.map((row, i) => row[i]));
  const withheld = actual ? policy.abstained : 0;
  const sama = labels.indexOf("Sama");
  return (
    <section aria-label="Questionnaire evaluation" className="eval-body">
      <p>
        The study provided {data.complete.toLocaleString("en-US")} complete
        questionnaires. This report measures agreement with the published
        labels. Clinical accuracy is unknown.
      </p>
      <p>
        The training set contained {data.training_evidence.combinations}{" "}
        distinct score combinations. {data.training_evidence.singletons}{" "}
        appeared once and {data.training_evidence.conflicting} had conflicting
        labels.
      </p>
      <label className="field">
        Evaluation method
        <select value={mode} onChange={(e) => change(e.target.value)}>
          <option value="policy">
            App decisions · including withheld labels
          </option>
          <option value="raw">Raw classifier · held-out responses</option>
          <option value="stress">
            Stress test · unseen score combinations
          </option>
        </select>
      </label>
      <div className="score-cards">
        {[
          [pct(matched / total), "Overall agreement"],
          [result.macro_f1.toFixed(3), "Macro F1"],
          [pct(result.balanced_accuracy), "Balanced accuracy"],
        ].map(([value, label]) => (
          <div key={label}>
            <strong>{value}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <p>
        <strong>
          {matched} of {total} matched
        </strong>{" "}
        · {total - matched - withheld} different · {withheld} withheld
      </p>
      {actual ? (
        <p>
          Coverage was {pct(policy.coverage)}. Of the {policy.accepted} labels
          the app returned, {pct(policy.accuracy_on_accepted)} matched. The 95%
          interval for overall agreement was{" "}
          {policy.agreement_all_cluster_ci95.map(pct).join(" to ")} across 5,000
          bootstrap samples grouped by score combination.
        </p>
      ) : stress ? (
        <p>
          Five folds kept each score combination entirely out of training when
          testing it. The classifier identified {matrix[sama][sama]} of{" "}
          {sum(matrix[sama])} Sama cases. The app withholds labels on unseen
          combinations.
        </p>
      ) : (
        <p>
          Identical response patterns were kept together.{" "}
          {policy.seen_score_triples} of the {data.test} test records shared a
          score combination with training records. This view shows every
          prediction before applying the app’s withholding rules.
        </p>
      )}
      {stress && (
        <details>
          <summary>Could a similar score combination fill the gap?</summary>
          <p>
            In a separate research test, we removed each of {trial.groups}{" "}
            combinations in turn. The fallback used other orderings of the same
            three counts only when at least two orderings agreed on the leading
            ranks.
          </p>
          <p>
            It matched {fallback.matched} of {fallback.records} overall (
            {pct(fallback.matched / fallback.records)}). It returned{" "}
            {fallback.different} incorrect labels and withheld{" "}
            {fallback.withheld}.
          </p>
          <p>
            Among {fallback.answered} classified responses, agreement was{" "}
            {pct(fallback.matched / fallback.answered)}. It identified{" "}
            {trial.per_label.Sama.matched} of {trial.per_label.Sama.records}{" "}
            Sama cases. The app keeps this fallback disabled.
          </p>
        </details>
      )}
      <p>
        Matthews correlation {result.mcc.toFixed(3)} · Cohen’s kappa{" "}
        {result.kappa.toFixed(3)}
      </p>
      <h4>Matches by published label</h4>
      <p>
        Each bar shows the share correctly identified, including withheld cases
        in the total.
      </p>
      {matrix.map((row, i) => (
        <div className="recall-row" key={labels[i]}>
          <span>{labels[i]}</span>
          <meter
            min={0}
            max={sum(row)}
            value={row[i]}
            aria-label={labels[i] + " recall"}
          />
          <b>
            {row[i]} / {sum(row)}
          </b>
        </div>
      ))}
      <details>
        <summary>View confusion matrix</summary>
        <div
          className="matrix-scroll"
          tabIndex={0}
          role="region"
          aria-label="Confusion matrix"
        >
          <table>
            <caption>
              Rows show published labels. Columns show model outputs.
            </caption>
            <thead>
              <tr>
                <th scope="col">Label</th>
                {(actual ? policy.columns : labels).map((name) => (
                  <th key={name} scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.map((row, i) => (
                <tr key={labels[i]}>
                  <th scope="row">{labels[i]}</th>
                  {row.map((n, j) => (
                    <td
                      key={j}
                      className={
                        i === j ? "matrix-match" : n ? "matrix-other" : ""
                      }
                    >
                      {n}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <a href="/evaluation.json" target="_blank" rel="noreferrer">
        Open the full evaluation data
      </a>
    </section>
  );
}
