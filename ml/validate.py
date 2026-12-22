"""Evaluate a frozen BPI model locally against separately recorded labels.

Results describe agreement with submitted references. No file can establish
that the raters were blinded or the participants independent of training.
"""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np
from sklearn.metrics import cohen_kappa_score, confusion_matrix, matthews_corrcoef

ROOT = Path(__file__).resolve().parents[1]


def score(triples):
    # No fitting here. Running the checked-in app avoids a second implementation
    # of confidence thresholds or rounding decisions in the evaluation code.
    proc = subprocess.run(
        ["node", "--experimental-strip-types", "scripts/score-bpi.mjs"],
        cwd=ROOT, input=json.dumps(triples), text=True, capture_output=True, check=True,
    )
    return json.loads(proc.stdout)


def input_files(path):
    # Accept one cohort CSV or a directory of separately downloaded forms.
    # Never descend into unrelated folders or silently overwrite duplicates.
    if path.is_dir():
        files = sorted(path.glob("*.csv"))
        if not files:
            raise ValueError("No CSV files in input directory.")
        return files
    return [path]


def read_rows(files, fields, allowed):
    result = {}
    for path in files:
        append_rows(path, fields, allowed, result)
    return result


# Validate the exact schema before joining responses and labels. Duplicate detection
# spans every file already read for this input.
def append_rows(path, fields, allowed, result):
    initial = len(result)
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != ["participant_id", *fields]:
            raise ValueError("Unexpected columns or column order. Use the supplied templates.")
        for line, row in enumerate(reader, 2):
            # Report positions only. Never echo an identifier or response.
            if len(row) != len(fields) + 1 or not row[0].strip() or row[0] != row[0].strip():
                raise ValueError(f"Invalid record at row {line}")
            if row[0] in result:
                raise ValueError(f"Duplicate participant at row {line}")
            if not all(value in allowed for value in row[1:]):
                raise ValueError(f"Missing or invalid value at row {line}")
            result[row[0]] = row[1:]
    if len(result) == initial:
        raise ValueError("Empty CSV file")


def proportion(successes, total):
    # Wilson score intervals cover boundary observations better than the
    # normal approximation. Independent participants are assumed.
    if not total:
        return {"n": 0, "rate": None, "wilson95": None}
    p = successes / total
    z = 1.95996398454
    denominator = 1 + z*z/total
    center = (p + z*z/(2*total))/denominator
    half = z*np.sqrt((p*(1-p)+z*z/(4*total))/total)/denominator
    return {"n": total, "rate": p, "wilson95": [max(0., center-half), min(1., center+half)]}


def agreement(truth, predictions, classes):
    # Retain a distinct column for withheld labels. Never silently drop
    # difficult cases from recall, coverage or all-record agreement.
    matrix = confusion_matrix(truth, predictions, labels=[*classes, "withheld"])[:-1]
    n = len(truth)
    correct = int(matrix.trace())
    accepted = n - int(matrix[:, -1].sum())
    per_class = {}
    for i, name in enumerate(classes):
        tp = int(matrix[i, i])
        actual, predicted = int(matrix[i].sum()), int(matrix[:, i].sum())
        per_class[name] = {
            "support": actual,
            "coverage": proportion(actual-int(matrix[i, -1]), actual),
            "recall": proportion(tp, actual),
            "precision": proportion(tp, predicted),
            "f1": 2*tp/(actual+predicted) if actual+predicted else None,
        }
    # Do not present a few observed classes as a full seven-class evaluation.
    full = all(row["support"] for row in per_class.values())
    defined = len(set(truth)) > 1 and len(set(predictions)) > 1
    return {
        "coverage": proportion(accepted, n),
        "agreement_all": proportion(correct, n),
        "agreement_when_classified": proportion(correct, accepted),
        "macro_f1_7": np.mean([row["f1"] for row in per_class.values()]) if full else None,
        "balanced_accuracy_7": np.mean([row["recall"]["rate"] for row in per_class.values()]) if full else None,
        "kappa_including_withheld": cohen_kappa_score(truth, predictions) if defined else None,
        "mcc_including_withheld": matthews_corrcoef(truth, predictions) if defined else None,
        "per_class": per_class,
        "rows": classes,
        "columns": [*classes, "withheld"],
        "confusion": matrix.tolist(),
    }


def reviewer_breakdown(first, second, predicted):
    # Preserve every record. Selecting only consensus cases can make the
    # classifier appear stronger by discarding difficult assessments.
    counts = {
        "agree": {"matched_both": 0, "matched_neither": 0, "withheld": 0},
        "disagree": {"matched_first": 0, "matched_second": 0,
                     "matched_neither": 0, "withheld": 0},
    }
    for a, b, decision in zip(first, second, predicted, strict=True):
        group = counts["agree" if a == b else "disagree"]
        if decision == "withheld":
            group["withheld"] += 1
        elif decision == a == b:
            group["matched_both"] += 1
        elif decision == a:
            group["matched_first"] += 1
        elif decision == b:
            group["matched_second"] += 1
        else:
            group["matched_neither"] += 1
    return counts


def clustered_intervals(triples, truth, predicted):
    # A repeated score triple yields the same decision. Resample whole
    # triples, preserving group sizes and the original mix of rater labels.
    groups = np.unique(triples, axis=0, return_inverse=True)[1].reshape(-1)
    sizes = np.bincount(groups)
    if len(sizes) < 2:
        return None
    accepted = np.bincount(groups, weights=np.asarray(predicted) != "withheld")
    correct = np.bincount(groups, weights=np.asarray(predicted) == np.asarray(truth))
    draws = np.random.default_rng(91).integers(len(sizes), size=(5000, len(sizes)))
    def interval(events):
        rates = events[draws].sum(axis=1) / sizes[draws].sum(axis=1)
        return np.quantile(rates, [.025, .975]).tolist()
    return {"groups": len(sizes), "draws": len(draws),
            "coverage": interval(accepted), "agreement_all": interval(correct)}


# Load the fixed research table independently of the patient's production scorer. Check
# all 253 keys before comparing reviewers.
def compare_rank(triples, truth, predicted, classes, items):
    """Paired agreement on the exact same participants, without refitting."""
    raw = (ROOT/"ml/rank-model.json").read_bytes()
    model = json.loads(raw)
    keys = {f"{v},{p},{21-v-p}" for v in range(22) for p in range(22-v)}
    if (model["items"] != items or set(model["table"]) != keys or
            not set(model["table"].values()).issubset({*classes, "withheld"})):
        raise ValueError("Research model and questionnaire are incompatible.")
    rank = [model["table"][",".join(map(str, row))] for row in triples]

    # Score the alternative alone and only where the app otherwise abstains.
    fallback = [b if a == "withheld" else a for a, b in zip(predicted, rank, strict=True)]
    return {
        "scope": "Research only. Differences relative to the app. Equal thirds map to Sama by assumption.",
        "version": model["version"], "artifact_sha256": hashlib.sha256(raw).hexdigest(),
        "standalone": paired_metrics(triples, truth, predicted, rank, classes),
        "fallback": paired_metrics(triples, truth, predicted, fallback, classes),
    }


def paired_metrics(triples, truth, predicted, rank, classes):
    # Distinguish a new error from continued abstention. Both count as a
    # miss for agreement, but accepting a wrong label deserves separate review.
    def status(label, reference):
        return 2 if label == "withheld" else int(label != reference)

    app_outcome = np.array([status(p, r) for p, r in zip(predicted, truth, strict=True)])
    rank_outcome = np.array([status(p, r) for p, r in zip(rank, truth, strict=True)])
    transitions = confusion_matrix(app_outcome, rank_outcome, labels=[0, 1, 2])
    groups = np.unique(triples, axis=0, return_inverse=True)[1].reshape(-1)
    sizes = np.bincount(groups)
    draws = np.random.default_rng(920).integers(len(sizes), size=(5000, len(sizes)))

    # Reuse the same resampled score groups for each paired difference. With one unique
    # group there is no between-group uncertainty to estimate.
    def paired_rate(outcome):
        change = (rank_outcome == outcome).astype(int) - (app_outcome == outcome).astype(int)
        bounds = None
        if len(sizes) > 1:
            totals = np.bincount(groups, weights=change)
            rates = totals[draws].sum(1) / sizes[draws].sum(1)
            bounds = np.quantile(rates, [.025, .975]).tolist()
        return {"difference": float(change.mean()), "cluster_bootstrap95": bounds}

    return {
        "metrics": agreement(truth, rank, classes),
        "transition_order": ["matched", "different", "withheld"],
        "app_rows_candidate_columns": transitions.tolist(),
        "agreement_change": paired_rate(0),
        "wrong_label_rate_change": paired_rate(1),
        "withheld_rate_change": paired_rate(2),
    }


# Join by participant code so CSV order can vary. Score each distinct count triple once,
# then expand it back to its original participants.
def evaluate(responses, references, second=None, *, compare=False):
    meta = score([])
    classes = meta["classes"]
    answers = read_rows(input_files(responses), meta["items"], set("VPK"))
    first_files = input_files(references)
    labels = read_rows(first_files, ["label"], classes)
    if answers.keys() != labels.keys():
        raise ValueError("Participant sets differ. Partial joins are not permitted.")
    triples = [tuple(row.count(code) for code in "VPK") for row in answers.values()]
    unique = sorted(set(triples))
    runtime = score(unique)
    lookup = dict(zip(unique, runtime["decisions"], strict=True))
    decisions = [lookup[t] for t in triples]
    truth = [labels[key][0] for key in answers]
    predicted = [d["label"] or "withheld" for d in decisions]
    report = {
        "scope": "Agreement with supplied labels. Independence and blinding require separate verification.",
        "version": runtime["version"],
        "artifact_sha256": hashlib.sha256((ROOT/"shared/bpi-model.ts").read_bytes()).hexdigest(),
        "unique_count_triples": len(unique),
        "withheld_reasons": {r: sum(d["reason"] == r for d in decisions) for r in ("weak", "unseen")},
        "primary": agreement(truth, predicted, classes),
    }
    report["primary"]["cluster_bootstrap95"] = clustered_intervals(triples, truth, predicted)
    if compare:
        report["primary"]["research_comparison"] = compare_rank(triples, truth, predicted, classes, meta["items"])
    if second:
        second_files = input_files(second)
        # Identify reused files including hard links. Equal labels from
        # separate files are allowed and do not prove independent review.
        def identity(path):
            info = path.stat()
            return info.st_dev, info.st_ino
        if set(map(identity, first_files)).intersection(map(identity, second_files)):
            raise ValueError("Reviewers must supply separate files.")
        other = read_rows(second_files, ["label"], classes)
        if answers.keys() != other.keys():
            raise ValueError("Second rater participant set differs.")
        other_truth = [other[key][0] for key in answers]
        report["second"] = agreement(other_truth, predicted, classes)
        report["second"]["cluster_bootstrap95"] = clustered_intervals(triples, other_truth, predicted)
        if compare:
            report["second"]["research_comparison"] = compare_rank(triples, other_truth, predicted, classes, meta["items"])
        report["reviewer_breakdown"] = reviewer_breakdown(truth, other_truth, predicted)
        report["rater_agreement"] = proportion(sum(a == b for a,b in zip(truth, other_truth)), len(truth))
        report["rater_kappa"] = (cohen_kappa_score(truth, other_truth)
                                 if len(set(truth) | set(other_truth)) > 1 else None)
    return report


# The command writes aggregate JSON to standard output. File paths and individual rows
# stay out of the report.
if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("responses", type=Path)
    parser.add_argument("references", type=Path)
    parser.add_argument("--second", type=Path)
    parser.add_argument("--compare-rank", action="store_true",
                        help="Compare the frozen research classifier on the same participants")
    args = parser.parse_args()
    try:
        result = evaluate(args.responses, args.references, args.second, compare=args.compare_rank)
    except (ValueError, csv.Error) as exc:
        parser.error(str(exc))
    except OSError:
        parser.error("Could not read input files or start Node.")
    print(json.dumps(result, indent=2, allow_nan=False))
