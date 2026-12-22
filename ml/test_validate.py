"""Exercise blinded-file joining and cross-check the deployed model on published labels."""
import csv
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

import numpy as np
import pandas as pd
from sklearn.model_selection import StratifiedGroupKFold

from validate import ROOT, evaluate, reviewer_breakdown
from support import fallback, relative_label


class EvaluationTest(unittest.TestCase):
    # Give each test isolated response and reference files, including two distinct paths
    # for independent reviewer checks.
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.files = [Path(directory.name)/f"{i}.csv" for i in range(3)]

    def write(self, i, rows):
        template = "bpi-responses.csv" if i == 0 else "bpi-references.csv"
        with self.files[i].open("w", newline="") as out:
            out.write((ROOT/"ml"/template).read_text())
            csv.writer(out).writerows(rows)

    def test_unseen_fallback_rejects_ambiguous_or_insufficient_evidence(self):
        names = ("Vata", "Pitta", "Kapha")
        self.assertIsNone(relative_label(np.array([9,6,6]), "Vata-Pitta", names))
        self.assertIsNone(relative_label(np.array([10,8,3]), "Kapha", names))
        examples = {(8,10,3): {2}, (3,8,10): {2}}
        row = np.array([10,8,3])
        self.assertEqual(fallback(row, examples, names), "Vata-Pitta")
        self.assertIsNone(fallback(row, {(8,10,3): {2}}, names))
        self.assertIsNone(fallback(row, {**examples,(10,3,8): {1}}, names))
        self.assertIsNone(fallback(row, {**examples,(10,3,8): {None}}, names))
        self.assertIsNone(fallback(np.array([9,6,6]), examples, names))

    # One participant can agree with only one of two conflicting raters. The evaluator
    # must preserve both comparisons without inventing an interval.
    def test_paired_raters_and_single_cluster(self):
        self.write(0, [["private-id", *"V"*21]])
        self.write(1, [["private-id", "Vata"]])
        self.write(2, [["private-id", "Pitta"]])
        ordinary = evaluate(*self.files)
        self.assertNotIn("research_comparison", ordinary["primary"])
        result = evaluate(*self.files, compare=True)
        first = result["primary"]["research_comparison"]["fallback"]
        second = result["second"]["research_comparison"]["fallback"]
        self.assertEqual(first["agreement_change"]["difference"], 1)
        self.assertEqual(second["wrong_label_rate_change"]["difference"], 1)
        self.assertIsNone(first["agreement_change"]["cluster_bootstrap95"])
        self.assertNotIn("private-id", json.dumps(result, allow_nan=False))

    @unittest.skipUnless((ROOT/"ml/data/bpi.zip").exists(), "BPI archive required")
    # Rebuild from the pinned archive to catch stale tables, a changed split or a
    # different abstention policy.
    def test_published_rank_results(self):
        from rank_model import freeze
        from rank_audit import evaluate_folds
        frozen = freeze()
        self.assertEqual(frozen, json.loads((ROOT/"ml/rank-model.json").read_text()))
        self.assertEqual(len(frozen["table"]), 253)
        self.assertEqual(frozen["table"]["7,7,7"], "Sama")
        self.assertEqual(frozen["table"]["9,6,6"], "withheld")
        report = evaluate_folds()
        self.assertEqual(report, json.loads((ROOT/"public/rank-audit.json").read_text()))
        self.assertEqual(report["fallback"]["app_rows_candidate_columns"],
                         [[1789,0,0],[0,4,0],[46,2,0]])

    def test_errors(self):
        self.write(1, [["private-id", "Vata"]])
        for rows in [[], [["other", *"V"*21]], [["private-id", *"K"*20]],
                     [["private-id", *"Q"*21]], [["private-id", *"V"*21]]*2]:
            self.write(0, rows)
            with self.assertRaises(ValueError) as err:
                evaluate(*self.files[:2])
            self.assertNotIn("private-id", str(err.exception))

    def test_no_classified_results(self):
        self.write(0, [["x", *"V"*21]])
        self.write(1, [["x", "Pitta"]])
        self.write(2, [["x", "Sama"]])
        report = evaluate(*self.files)
        self.assertEqual(report["primary"]["coverage"]["rate"], 0)
        self.assertIsNone(report["primary"]["agreement_when_classified"]["rate"])
        self.assertIsNone(report["primary"]["macro_f1_7"])
        self.assertEqual(report["rater_agreement"]["rate"], 0)
        json.dumps(report, allow_nan=False)

    def test_folders_and_duplicate_downloads(self):
        folders = [path.with_suffix("") for path in self.files]
        for folder in folders:
            folder.mkdir()
        for ident, pattern in [("a", "V"*13+"P"*4+"K"*4), ("b", "K"*21)]:
            self.write(0, [[ident, *pattern]])
            self.write(1, [[ident, "Vata"]])
            self.write(2, [[ident, "Kapha"]])
            for path, folder in zip(self.files, folders):
                path.rename(folder/f"{ident}.csv")
        result = evaluate(*folders)
        self.assertEqual(result["reviewer_breakdown"]["disagree"],
                         dict(matched_first=1, matched_second=0, matched_neither=0, withheld=1))
        self.assertEqual(result["primary"]["cluster_bootstrap95"]["groups"], 2)
        with self.assertRaisesRegex(ValueError, "separate files"):
            evaluate(*folders[:2], folders[1])
        self.write(0, [["a", *"V"*21]])
        self.files[0].rename(folders[0]/"another.csv")
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            evaluate(*folders)

    def test_disagreement_counts_every_outcome(self):
        outcomes = reviewer_breakdown(["Vata"]*7, ["Vata"]*3+["Pitta"]*4,
            ["Vata","Kapha","withheld","Vata","Pitta","Kapha","withheld"])
        self.assertEqual(sum(map(sum, [g.values() for g in outcomes.values()])), 7)
        for group in outcomes.values():
            self.assertTrue(all(n == 1 for n in group.values()))

    @unittest.skipUnless((ROOT/"ml/data/bpi.zip").exists(), "BPI archive required")
    def test_original_holdout(self):
        # Replay the original split only to verify implementation parity.
        # No practitioner assessments are implied by this regression test.
        with zipfile.ZipFile(ROOT/"ml/data/bpi.zip") as z:
            data = pd.read_csv(z.open("bpi_package/data/bpi_data.csv"))
        items = list(data.columns[1:22])
        data = data.dropna(subset=items)
        labels = data.Prakriti.str.removesuffix(" Prakriti")
        groups = pd.util.hash_pandas_object(data[items], index=False).to_numpy()
        split = StratifiedGroupKFold(5, shuffle=True, random_state=27)
        train, test = next(split.split(data, np.unique(labels,return_inverse=True)[1], groups))
        # Reconstruct counts from individual training answers independently.
        # Even one extra holdout row changes a displayed support count.
        totals = {}
        for i in train:
            choices = list(data.iloc[i][items])
            key = ",".join(str(choices.count(code)) for code in "VPK")
            totals.setdefault(key, []).append(labels.iloc[i])
        saved = (ROOT/"shared/bpi-support.ts").read_text().split("export default ")[1]
        support = json.loads(saved.strip().removesuffix(";"))
        self.assertEqual(support["groups"], {k:[len(v),len(set(v))] for k,v in totals.items()})
        self.write(0, [[f"p{i}", *data.iloc[i][items]] for i in test])
        refs = [[f"p{i}", labels.iloc[i]] for i in test]
        self.write(1, reversed(refs))
        self.write(2, refs)
        result = evaluate(*self.files, compare=True)
        paired = result["primary"]["research_comparison"]
        self.assertEqual(paired["standalone"]["app_rows_candidate_columns"],
                         [[349,0,11],[0,0,0],[8,0,0]])
        self.assertEqual(paired["fallback"]["app_rows_candidate_columns"],
                         [[360,0,0],[0,0,0],[8,0,0]])
        self.assertEqual(result["primary"], result["second"])
        self.assertEqual(result["rater_kappa"], 1)
        policy = json.loads((ROOT/"public/evaluation.json").read_text())["held_out"]["app_policy"]
        # Recompute the published matrix with the actual TypeScript scorer.
        primary = result["primary"]
        self.assertEqual(primary["cluster_bootstrap95"]["agreement_all"], policy["agreement_all_cluster_ci95"])
        self.assertEqual(primary["cluster_bootstrap95"]["coverage"], policy["coverage_cluster_ci95"])
        self.assertEqual(primary["confusion"], policy["confusion"])
        self.assertEqual(primary["agreement_all"]["rate"], policy["agreement_all"])
        self.assertAlmostEqual(primary["macro_f1_7"], policy["macro_f1"])
        self.assertAlmostEqual(primary["balanced_accuracy_7"], policy["balanced_accuracy"])
        self.assertAlmostEqual(primary["kappa_including_withheld"], policy["kappa"])
        self.assertAlmostEqual(primary["mcc_including_withheld"], policy["mcc"])
        self.assertEqual(result["primary"]["coverage"]["rate"], policy["coverage"])
        self.assertEqual(result["primary"]["agreement_when_classified"]["rate"], policy["accuracy_on_accepted"])
        self.assertEqual(sum(result["withheld_reasons"].values()), policy["abstained"])
        self.assertNotIn("participant_id", json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    unittest.main()
