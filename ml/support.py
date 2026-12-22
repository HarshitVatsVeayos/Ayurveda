"""Training evidence for the deployed classifier and a research-only fallback.

Only exact-count frequencies and the number of distinct labels reach the UI.
No reference label, participant ID or complete questionnaire is exported.
"""
from collections import Counter, defaultdict
import numpy as np
from sklearn.tree import DecisionTreeClassifier


def key(row):
    return ",".join(map(str, row))


# Track how many rows and how many distinct labels support each exact training triple.
# Omit the label values themselves.
def training_support(counts, y, train):
    groups = defaultdict(Counter)
    for i in train:
        groups[key(counts[i])][int(y[i])] += 1
    return {k: [sum(group.values()), len(group)] for k, group in sorted(groups.items())}


def relative_label(row, label, names):
    """Convert a label to ranks only if it picks the top one or two unambiguously."""
    if label == "Sama":
        return None
    selected = label.split("-")
    size = len(selected)
    order = np.argsort(-row)
    if size not in (1, 2) or row[order[size-1]] == row[order[size]]:
        return None
    return size if set(selected) == {names[i] for i in order[:size]} else None


def fallback(row, examples, names):
    # Refuse unsupported shapes, ties, noisy examples and shapes with only
    # one other ordering. Do not assume doshas are clinically interchangeable.
    if len(examples) < 2:
        return None
    votes = set().union(*examples.values())
    if len(votes) != 1 or None in votes:
        return None
    size = next(iter(votes))
    order = np.argsort(-row)
    if row[order[size-1]] == row[order[size]]:
        return None
    return "-".join(name for i, name in enumerate(names) if i in order[:size])


# Group the observed orderings under a common sorted shape. Each held-out triple is
# excluded from both the baseline fit and the alternative votes.
def audit(counts, y, labels, train, test):
    names = ("Vata", "Pitta", "Kapha")
    grouped = defaultdict(lambda: defaultdict(set))
    indices = defaultdict(list)
    for i, row in enumerate(counts):
        shape = tuple(sorted(row))
        grouped[shape][tuple(row)].add(relative_label(row, labels[y[i]], names))
        indices[tuple(row)].append(i)

    # Each test combination is removed in its entirety, including duplicates.
    # Abstention is the production policy on all such inputs. A separate tree
    # benchmark illustrates what would happen without that safeguard.
    baseline = np.full(len(y), -1)
    candidate = np.full(len(y), -1)
    for triple, members in indices.items():
        fit = np.ones(len(y), dtype=bool)
        fit[members] = False
        tree = DecisionTreeClassifier(random_state=9, min_samples_leaf=3)
        baseline[members] = tree.fit(counts[fit], y[fit]).predict([triple])[0]
        other = {k: v for k, v in grouped[tuple(sorted(triple))].items() if k != triple}
        label = fallback(np.asarray(triple), other, names)
        if label is not None:
            candidate[members] = list(labels).index(label)

    # Report wrong answers separately from withholding so additional coverage cannot
    # obscure extra mistakes.
    def summary(mask):
        n = int(mask.sum())
        if not n:
            return {"records": 0}
        answered = mask & (candidate >= 0)
        correct = int((mask & (candidate == y)).sum())
        return dict(records=n, answered=int(answered.sum()), matched=correct,
                    different=int(answered.sum())-correct, withheld=int((mask & ~answered).sum()),
                    raw_tree_matched=int((mask & (baseline == y)).sum()),
                    raw_tree_matched_on_answered=int((answered & (baseline == y)).sum()))

    # Only observed alternatives are tested. Never treat abstentions as successes.
    # Resample whole sorted shapes since permutations share training evidence.
    shapes = np.unique(np.sort(counts, axis=1), axis=0, return_inverse=True)[1].reshape(-1)
    covered = candidate >= 0
    weights = np.bincount(shapes, weights=covered)
    matched = np.bincount(shapes, weights=candidate == y)
    samples = np.random.default_rng(301).integers(len(weights), size=(5000, len(weights)))
    denominator = weights[samples].sum(1)
    rates = matched[samples].sum(1)[denominator > 0] / denominator[denominator > 0]

    # A separate simulation uses the frozen train/test split. Only counts
    # absent from the original training partition are eligible here.
    reference = defaultdict(lambda: defaultdict(set))
    known = set()
    for i in train:
        row = counts[i]
        known.add(tuple(row))
        reference[tuple(sorted(row))][tuple(row)].add(relative_label(row, labels[y[i]], names))
    results = [(fallback(counts[i], reference[tuple(sorted(counts[i]))], names), labels[y[i]])
               for i in test if tuple(counts[i]) not in known]
    return dict(scope="Exploratory leave-one-count-triple-out comparison. No clinical reference. The deployed app withholds unseen triples.",
                groups=len(indices), shapes=len(weights), covered_shapes=int((weights > 0).sum()),
                overall=summary(np.ones(len(y), dtype=bool)),
                per_label={name: summary(y == i) for i, name in enumerate(labels)},
                agreement_when_classified_shape_bootstrap95=np.quantile(rates,[.025,.975]).tolist() if len(rates) else None,
                original_holdout_unseen=dict(records=len(results),answered=sum(a is not None for a,b in results),
                                               matched=sum(bool(a==b) for a,b in results)))
