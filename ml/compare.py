"""Exploratory comparison after inspecting the original holdout.

A rank-based model treats each dosha symmetrically. It learns how many
leading doshas to report, then restores their names from the original counts.
This is a challenger, not an independent validation or a deployment switch.
"""
import json
import hashlib
import zipfile
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.metrics import f1_score, classification_report, confusion_matrix
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.tree import DecisionTreeClassifier

archive = Path("ml/data/bpi.zip")
assert hashlib.md5(archive.read_bytes()).hexdigest() == "8eda3f71c2bcb26b28f13e84918db7a3"
with zipfile.ZipFile(archive) as z:
    frame = pd.read_csv(z.open("bpi_package/data/bpi_data.csv"))
items = list(frame.columns[1:22])
frame = frame.dropna(subset=items)
names = np.array(["Vata", "Pitta", "Kapha"])
counts = np.stack([(frame[items].to_numpy() == n[0]).sum(1) for n in names], axis=1)
labels, y = np.unique(frame.Prakriti.str.removesuffix(" Prakriti"), return_inverse=True)
# Sort only for the candidate's features. Keep the original column positions for
# translating leading ranks back to dosha names.
ranks = np.argsort(-counts, axis=1, kind="stable")
sorted_counts = np.take_along_axis(counts, ranks, axis=1)
features = np.column_stack((sorted_counts, -np.diff(sorted_counts, axis=1)))
sizes = np.array([3 if label == "Sama" else len(label.split("-")) for label in labels[y]])


# Run the same paired comparison twice. Grouping by sorted counts additionally keeps
# permutations of each count triple in the same fold.
def compare(group_rows):
    groups = np.unique(group_rows, axis=0, return_inverse=True)[1].reshape(-1)
    original, challenger = np.full_like(y, -1), np.full_like(y, -1)
    cv = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=29)
    for train, test in cv.split(counts, y, groups):
        assert not set(groups[train]) & set(groups[test])
        tree = DecisionTreeClassifier(random_state=9, min_samples_leaf=3)
        original[test] = tree.fit(counts[train], y[train]).predict(counts[test])
        # Exclude the fully balanced triple from the binary learning task.
        # Mapping a three-way tie to Sama is a stated prior, not learned recall.
        binary = train[sizes[train] != 3]
        size = tree.fit(features[binary], sizes[binary]).predict(features[test])
        for i, k in zip(test, size):
            if sorted_counts[i, 0] == sorted_counts[i, 2]:
                label = "Sama"
            elif sorted_counts[i,k-1] == sorted_counts[i,k]:
                continue  # Never break a label boundary tie by name order.
            else:
                selected = set(ranks[i, :k])
                label = "-".join(n for j,n in enumerate(names) if j in selected)
            challenger[i] = list(labels).index(label)

    # The final matrix column includes cases where a tie prevented an unambiguous label.
    def report(pred):
        # A withheld output counts as a miss in all primary comparisons.
        valid = pred >= 0
        ids = np.arange(len(labels))
        return dict(accuracy_including_abstentions=float(np.mean(pred == y)),
                    coverage=float(valid.mean()), abstentions=int((~valid).sum()),
                    macro_f1=float(f1_score(y,pred,labels=ids,average="macro")),
                    class_metrics=classification_report(y,pred,labels=ids,target_names=labels,
                                                        zero_division=0,output_dict=True),
                    confusion=confusion_matrix(y,pred,labels=[*ids,-1])[:-1].tolist())

    # Paired cluster bootstrap resamples score groups to avoid treating repeated
    # inputs as independent evidence. These intervals condition on fitted folds.
    totals = np.bincount(groups)
    difference = (challenger == y).astype(int) - (original == y).astype(int)
    gain = np.bincount(groups, weights=difference)
    sample = np.random.default_rng(920).integers(len(totals),size=(5000,len(totals)))
    delta = gain[sample].sum(1) / totals[sample].sum(1)
    return dict(groups=len(totals), baseline=report(original), challenger=report(challenger),
                paired_accuracy_delta=difference.mean(),
                cluster_bootstrap_95_interval=np.quantile(delta,[.025,.975]).tolist())


results = dict(scope="Exploratory out-of-fold questionnaire label comparison after holdout inspection. Sama for equal counts is a prior. No clinical reference.",
               classes=labels.tolist(), last_confusion_column="abstained",
               unseen_counts=compare(counts), unseen_sorted_counts=compare(sorted_counts))
for key in ["unseen_counts", "unseen_sorted_counts"]:
    r = results[key]
    print(key, r['groups'], r['baseline']['macro_f1'], r['challenger']['macro_f1'],
          r['challenger']['accuracy_including_abstentions'],r['challenger']['abstentions'],
          r['cluster_bootstrap_95_interval'])
Path("public/comparison.json").write_text(json.dumps(results,indent=2,allow_nan=False))
