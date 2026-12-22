"""Train a research-only rank classifier and freeze its 253 possible outputs.

Use only the original development split. Future reviewers' files are never
read during fitting. The patient application does not load this artifact.
"""
import hashlib
import json
from pathlib import Path
import zipfile

import numpy as np
import pandas as pd
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.tree import DecisionTreeClassifier

ROOT = Path(__file__).resolve().parents[1]
NAMES = ("Vata", "Pitta", "Kapha")


# Ordering and adjacent gaps describe the strength of the leading counts independently of
# which dosha is first.
def rank_features(counts):
    ordered = np.sort(counts, axis=1)[:, ::-1]
    return np.column_stack((ordered, -np.diff(ordered, axis=1)))


def rank_label(row, size):
    # A three-way tie is a stated assumption, never a learned class.
    if min(row) == max(row):
        return "Sama"
    order = np.argsort(-np.asarray(row))
    if row[order[size-1]] == row[order[size]]:
        return "withheld"
    return "-".join(name for i, name in enumerate(NAMES) if i in order[:size])


# Rebuild the same five development folds used by the main model from complete rows in
# the pinned dataset.
def dataset():
    archive = ROOT/"ml/data/bpi.zip"
    if hashlib.md5(archive.read_bytes()).hexdigest() != "8eda3f71c2bcb26b28f13e84918db7a3":
        raise ValueError("Unexpected BPI archive")
    with zipfile.ZipFile(archive) as data:
        frame = pd.read_csv(data.open("bpi_package/data/bpi_data.csv"))
    items = list(frame.columns[1:22])
    frame = frame.dropna(subset=items)
    choices = frame[items].to_numpy()
    counts = np.stack([(choices == code).sum(1) for code in "VPK"], axis=1)
    labels = frame.Prakriti.str.removesuffix(" Prakriti").to_numpy()
    groups = pd.util.hash_pandas_object(frame[items], index=False).to_numpy()
    split = StratifiedGroupKFold(5, shuffle=True, random_state=27)
    folds = list(split.split(counts, np.unique(labels, return_inverse=True)[1], groups))
    for train,test in folds:
        assert not set(groups[train]).intersection(groups[test])
    return items, counts, labels, folds


# Fit only the number of leading names, then evaluate the fitted rule over every possible
# 21-answer count combination.
def train_rank(counts, labels, train):
    binary = train[labels[train] != "Sama"]
    tree = DecisionTreeClassifier(random_state=9, min_samples_leaf=3)
    tree.fit(rank_features(counts[binary]), [len(label.split("-")) for label in labels[binary]])
    grid = [(v, p, 21-v-p) for v in range(22) for p in range(22-v)]
    sizes = tree.predict(rank_features(grid))
    table = {",".join(map(str, row)): rank_label(row, size)
             for row, size in zip(grid, sizes, strict=True)}
    return table, len(binary)


# Only the first split supplies the frozen candidate. Other folds are used separately for
# the exploratory audit.
def freeze():
    items, counts, labels, folds = dataset()
    train, test = folds[0]
    assert len(train) == 1473 and len(test) == 368
    table, fit_rows = train_rank(counts, labels, train)
    return {"version": "rank-bpi-1", "development_rows": len(train),
            "binary_fit_rows": fit_rows, "items": items, "table": table}


if __name__ == "__main__":
    artifact = freeze()
    (ROOT/"ml/rank-model.json").write_text(json.dumps(artifact, indent=2)+"\n")
    print("Frozen research model", artifact["binary_fit_rows"], "training rows")
