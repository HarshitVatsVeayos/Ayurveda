"""Replay app and challenger on out-of-fold questionnaire labels, never patient data."""
import json

import numpy as np
from sklearn.tree import DecisionTreeClassifier

from rank_model import dataset, train_rank, ROOT
from validate import agreement, paired_metrics, score


# Each response pattern contributes one out-of-fold decision. The audit compares both
# models against the same published labels.
def evaluate_folds():
    _, counts, labels, folds = dataset()
    classes = sorted(set(labels))
    app = np.full(len(labels), "", dtype=object)
    rank = app.copy()
    held_out = np.zeros(len(labels), dtype=int)
    fold_reports = []
    for fold, (train, test) in enumerate(folds):
        # Relearn every table per fold. Even the support check excludes test rows.
        tree = DecisionTreeClassifier(random_state=9, min_samples_leaf=3)
        tree.fit(counts[train], labels[train])
        proba = tree.predict_proba(counts[test])
        known = set(map(tuple, counts[train]))
        table, _ = train_rank(counts, labels, train)
        for i, dist in zip(test, proba, strict=True):
            seen = tuple(counts[i]) in known
            app[i] = tree.classes_[dist.argmax()] if seen and dist.max() >= .8 else "withheld"
            rank[i] = table[",".join(map(str, counts[i]))]
        held_out[test] += 1
        if fold == 0:
            # The first fold is the published holdout. Cross-check the actual
            # application so changes in policy cannot silently invalidate this audit.
            triples = sorted(set(map(tuple, counts[test].tolist())))
            runtime = score(triples)
            lookup = {t: d["label"] or "withheld" for t,d in zip(triples,runtime["decisions"],strict=True)}
            assert [lookup[tuple(row)] for row in counts[test]] == app[test].tolist()
        available = (app[test] == "withheld") & (rank[test] != "withheld")
        fold_reports.append({"records":len(test), "app_withheld":int(sum(app[test]=="withheld")),
                             "added_matches":int(sum(available & (rank[test]==labels[test]))),
                             "added_errors":int(sum(available & (rank[test]!=labels[test])))})
    assert (held_out == 1).all()
    combined = np.where(app == "withheld", rank, app)
    return {
        "scope":"Exploratory five-fold response-pattern grouped comparison after inspecting the holdout. Scores can repeat across folds. No independent clinical labels.",
        "folds":fold_reports, "app":agreement(labels,app,classes),
        "standalone":paired_metrics(counts,labels,app,rank,classes),
        "fallback":paired_metrics(counts,labels,app,combined,classes),
    }


# Export aggregate transitions and metrics. No individual answers or participant
# identifiers belong in the public report.
if __name__ == "__main__":
    report = evaluate_folds()
    (ROOT/"public/rank-audit.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
    print(report["folds"])
    print({k:v for k,v in report["fallback"].items() if k!="metrics"})
