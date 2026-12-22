"""Train only on permissioned, practitioner-labeled data; no synthetic training fallback."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.tree import DecisionTreeClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.svm import SVC
from sklearn.model_selection import StratifiedGroupKFold, cross_val_score
from sklearn.metrics import classification_report, confusion_matrix, accuracy_score

# Preserve this column order when exporting tree feature indices to the legacy TypeScript
# interpreter.
FEATURES = ['frame','weight','skin','temperature','hair','hands','movement','appetite','digestion','thirst','meal','bowel','sleep','duration','waking','energy','stamina','speech','learning','memory','stress','planning','change','focus','activity','routine']

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=Path('ml/output'))
    args = parser.parse_args()
    # Reject incomplete assessments and repeated patients before splitting. The patient
    # identifier is never an input feature.
    df = pd.read_csv(args.data)
    required = FEATURES + ['patient_id','label']
    if not set(required).issubset(df.columns):
        raise ValueError(f'CSV requires columns: {required}')
    if df[required].isna().any().any():
        raise ValueError('Missing values: resolve with the data owner before training.')
    if df.patient_id.duplicated().any():
        raise ValueError('Use one baseline assessment per patient to prevent patient leakage.')
    if not df[FEATURES].isin([0, 1, 2]).all().all():
        raise ValueError('Each questionnaire feature must be an integer 0, 1, or 2.')
    if set(df.label) != {'Vata','Pitta','Kapha'} or df.label.value_counts().min() < 50:
        raise ValueError('At least 50 practitioner-labeled records per class are required for this training workflow.')
    X, y = df[FEATURES].to_numpy(dtype=float), df.label.to_numpy()
    # Identical response profiles never cross a split boundary.
    groups = pd.util.hash_pandas_object(df[FEATURES], index=False).to_numpy()
    split = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=42)
    train, test = next(split.split(X, y, groups))
    if len(set(y[train])) != 3 or len(set(y[test])) != 3:
        raise ValueError('Insufficient group diversity for a three-class held-out evaluation.')
    # Use the same held-out rows for all candidate reports. Each cross-validation run
    # operates only on its development subset.
    models = {
        'random_forest': RandomForestClassifier(n_estimators=100, max_depth=8, min_samples_leaf=3, class_weight='balanced', random_state=42),
        'decision_tree': DecisionTreeClassifier(max_depth=8, min_samples_leaf=3, random_state=42),
        'logistic_regression': LogisticRegression(max_iter=2000, class_weight='balanced'),
        'svm': SVC(class_weight='balanced'),
    }
    metrics = {}
    for name, model in models.items():
        cv = StratifiedGroupKFold(n_splits=3, shuffle=True, random_state=43)
        scores = cross_val_score(model, X[train], y[train], cv=cv, groups=groups[train], scoring='f1_macro', error_score='raise')
        model.fit(X[train], y[train])
        prediction = model.predict(X[test])
        metrics[name] = {'cv_macro_f1': scores.tolist(), 'test_accuracy': accuracy_score(y[test], prediction), 'report': classification_report(y[test], prediction, output_dict=True, zero_division=0), 'confusion_matrix': confusion_matrix(y[test], prediction, labels=['Vata','Pitta','Kapha']).tolist()}
    # The legacy runtime consumes the forest format. The other models are comparisons and
    # cannot be substituted by changing the filename.
    forest = models['random_forest']
    version = 'rf-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    trees = []
    # Serialize parallel arrays indexed by node number. The runtime follows child indices
    # until it reaches a leaf.
    for estimator in forest.estimators_:
        tree = estimator.tree_
        trees.append({'left': tree.children_left.tolist(), 'right': tree.children_right.tolist(), 'feature': tree.feature.tolist(), 'threshold': tree.threshold.tolist(), 'value': tree.value[:,0,:].tolist()})
    artifact = {'version': version, 'features': FEATURES, 'classes': forest.classes_.tolist(), 'trees': trees}
    metadata = {'version': version, 'data_sha256': hashlib.sha256(args.data.read_bytes()).hexdigest(), 'train_count': len(train), 'test_count': len(test), 'feature_version': 'draft-26-v1', 'split': 'stratified response-profile groups, held-out first fold; no test-set model selection', 'labels': ['Vata','Pitta','Kapha'], 'clinical_validation': False, 'probabilities_calibrated': False, 'metrics': metrics}
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output/'model.json').write_text(json.dumps(artifact))
    (args.output/'evaluation.json').write_text(json.dumps(metadata, indent=2))
    # Compare these fixtures with the TS inference runtime before activating a model.
    (args.output/'parity.json').write_text(json.dumps([{'answers': dict(zip(FEATURES, row.astype(int).tolist())), 'probabilities': dict(zip(forest.classes_, probs.tolist()))} for row, probs in zip(X[test][:20], forest.predict_proba(X[test][:20]))], indent=2))
    print(f'Saved candidate model {version} and held-out evaluation to {args.output}. Practitioner validation is still required.')

if __name__ == '__main__':
    main()
