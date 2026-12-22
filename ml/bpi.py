"""Benchmark seven questionnaire labels. Never feed published scores, IDs or labels to a model."""
from pathlib import Path
from support import audit, training_support
import hashlib,json,zipfile
import numpy as np
import pandas as pd
from sklearn.ensemble import ExtraTreesClassifier,RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (accuracy_score,balanced_accuracy_score,f1_score,classification_report,
    cohen_kappa_score,matthews_corrcoef,log_loss,confusion_matrix,roc_auc_score,average_precision_score)
from sklearn.model_selection import StratifiedGroupKFold,cross_val_predict
from sklearn.tree import DecisionTreeClassifier

# Check the source archive before using positional CSV columns. A changed instrument
# would invalidate the exported feature order.
archive=Path('ml/data/bpi.zip')
assert hashlib.md5(archive.read_bytes()).hexdigest()=='8eda3f71c2bcb26b28f13e84918db7a3'
with zipfile.ZipFile(archive) as z:
    df=pd.read_csv(z.open('bpi_package/data/bpi_data.csv'))
    Path('ml/BPI-LICENSE.txt').write_bytes(z.read('bpi_package/LICENSE'))
items=list(df.columns[1:22])
assert df.ID.is_unique and len(df)==1857 and items[-1]=='tastePreference'
complete=df.dropna(subset=items)
raw=complete[items].to_numpy()
assert set(raw.flatten())==set('VPK')
# Retain complete responses even when the source percentages disagree. Dropping
# these cases based on the target could inflate apparent performance.
counts=np.stack([(raw==k).sum(1) for k in 'VPK'],axis=1)
mismatch=(abs(complete[['bpi_vata','bpi_pitta','bpi_kapha']].to_numpy()-100*counts/21)>.06).any(1)
labels,y=np.unique(complete.Prakriti.str.removesuffix(' Prakriti'),return_inverse=True)
groups=pd.util.hash_pandas_object(complete[items],index=False).to_numpy()
# Hold out complete response patterns before comparing alternatives. Counts can
# repeat across folds, so also test unseen count triples below.
def folds(y,g,n,seed):
    return list(StratifiedGroupKFold(n_splits=n,shuffle=True,random_state=seed).split(np.zeros(len(y)),y,g))
tr,te=folds(y,groups,5,27)[0]
assert not set(groups[tr])&set(groups[te]) and len(set(y[te]))==7
# Compare candidates on training folds only. Macro F1 gives rare labels the same weight
# as frequent ones when selecting the model.
models={'tree':DecisionTreeClassifier(random_state=9,min_samples_leaf=3),
        'logistic':LogisticRegression(max_iter=2000),
        'forest':RandomForestClassifier(n_estimators=160,random_state=9,min_samples_leaf=2),
        'extra_trees':ExtraTreesClassifier(n_estimators=160,random_state=9,min_samples_leaf=2)}
cv=folds(y[tr],groups[tr],4,51)
results={}
for name,m in models.items():
    pred=cross_val_predict(m,counts[tr],y[tr],cv=cv,method='predict_proba')
    results[name]={'macro_f1':f1_score(y[tr],pred.argmax(1),average='macro'),'log_loss':log_loss(y[tr],pred)}
winner=max(results,key=lambda k:results[k]['macro_f1'])
model=models[winner].fit(counts[tr],y[tr])
# These metrics describe the raw classifier. Additional checks below measure the
# decisions actually returned by the app.
def evaluate(y,p):
    hat=p.argmax(1)
    truth=np.eye(len(labels))[y]
    confidence=p.max(1)
    # Group the highest class score into ten bins. Clamp exact certainty to the final bin
    # and weight calibration gaps by bin size.
    bins=np.minimum((confidence*10).astype(int),9)
    ece=sum(abs(((hat==y)[bins==i]-confidence[bins==i]).sum()) for i in range(10))/len(y)
    keep=confidence>=.8

    # Wilson interval remains informative when every holdout prediction matches.
    n=len(y)
    rate=(hat==y).mean()
    z=1.95996398454
    mid=(rate+z*z/(2*n))/(1+z*z/n)
    radius=z*np.sqrt(rate*(1-rate)/n+z*z/(4*n*n))/(1+z*z/n)

    return dict(accuracy=accuracy_score(y,hat),accuracy_95ci=[mid-radius,min(1.,mid+radius)],
        balanced_accuracy=balanced_accuracy_score(y,hat),macro_f1=f1_score(y,hat,average='macro'),
        mcc=matthews_corrcoef(y,hat),kappa=cohen_kappa_score(y,hat),log_loss=log_loss(y,p),
        brier=((p-truth)**2).sum(1).mean(),ece10=ece,macro_auc_ovr=roc_auc_score(truth,p),
        macro_average_precision=average_precision_score(truth,p),coverage_at_80=keep.mean(),
        accuracy_at_80=accuracy_score(y[keep],hat[keep]) if keep.any() else None,
        confusion=confusion_matrix(y,hat).tolist(),report=classification_report(y,hat,target_names=labels,output_dict=True,zero_division=0))
# Report the deployed abstention policy separately from raw classifier accuracy.
# Counts are repeated inputs even when every full response pattern is distinct.
proba=model.predict_proba(counts[te])
held=evaluate(y[te],proba)
known={tuple(row) for row in counts[tr]}
supported=np.array([tuple(row) in known for row in counts[te]])
accepted=supported & (proba.max(axis=1)>=.8)
# The app can abstain, so evaluate all held-out rows with an explicit eighth
# output column. Conditional accuracy alone obscures gaps in class coverage.
policy = np.where(accepted, proba.argmax(1), len(labels))
matrix = confusion_matrix(y[te], policy, labels=np.arange(len(labels)+1))[:-1]
assert matrix.sum() == len(te) and matrix[:, -1].sum() == (~accepted).sum()
# Resample distinct aggregate inputs together to preserve dependence among
# identical scores. This measures sampling variation with a fixed trained tree.
clusters = np.unique(counts[te], axis=0, return_inverse=True)[1].reshape(-1)
sizes = np.bincount(clusters)
draws = np.random.default_rng(91).integers(len(sizes), size=(5000, len(sizes)))
def cluster_interval(events):
    hits = np.bincount(clusters, weights=events)
    rates = hits[draws].sum(axis=1) / sizes[draws].sum(axis=1)
    return np.quantile(rates, [.025, .975]).tolist()

held['app_policy']={
    'columns':labels.tolist()+['Withheld'], 'confusion':matrix.tolist(),
    'agreement_all':(policy==y[te]).mean(),
    'agreement_all_cluster_ci95':cluster_interval(policy==y[te]),
    'coverage_cluster_ci95':cluster_interval(accepted),
    'macro_f1':f1_score(y[te],policy,labels=np.arange(len(labels)),average='macro'),
    'balanced_accuracy':float(np.mean(np.diag(matrix)/matrix.sum(axis=1))),
    'mcc':matthews_corrcoef(y[te],policy),'kappa':cohen_kappa_score(y[te],policy),
    'seen_score_triples':int(supported.sum()),'accepted':int(accepted.sum()),
    'abstained':int((~accepted).sum()),'coverage':accepted.mean(),
    'accuracy_on_accepted':accuracy_score(y[te][accepted],proba[accepted].argmax(1)),
    'groups_train':len(set(groups[tr])),'groups_test':len(set(groups[te])),
    'unique_test_score_triples':len(np.unique(counts[te],axis=0))
}

# Separate stress test: some folds will lack the sole common balanced triple.
# Report the resulting zero recall rather than dropping that class.
cg=np.unique(counts,axis=0,return_inverse=True)[1].reshape(-1)
stress=cross_val_predict(models[winner],counts,y,cv=folds(y,cg,5,29),method='predict_proba')
stats=dict(source='https://doi.org/10.5281/zenodo.17607907',total=len(df),complete=len(y),score_discrepancies=int(mismatch.sum()),
    train=len(tr),test=len(te),classes=labels.tolist(),cv=results,winner=winner,held_out=held,
    unseen_counts=evaluate(y,stress),majority_baseline=float((y[te]==np.bincount(y[tr]).argmax()).mean()))
# Exhaustive inference table is lossless for this count-based model (253 input triples).
# Publish only aggregate predictions. Never distribute individual responses.
grid=np.array([(v,p,21-v-p) for v in range(22) for p in range(22-v)])
artifact=dict(version='bpi21-'+winner+'-v1',items=items,classes=labels.tolist(),
    seen=[','.join(map(str,k)) for k in np.unique(counts[tr],axis=0)],
    table={','.join(map(str,k)):v.tolist() for k,v in zip(grid,model.predict_proba(grid))})
# Local robustness on held-out accepted cases. The alternative answers are
# counterfactuals, never labeled examples or extra participants.
# Mirror the browser's eligibility checks for the exhaustive parity test. A predicted
# distribution alone does not authorize a label.
def deployed(row):
    probs = artifact['table'][','.join(map(str,row))]
    if tuple(row) in known and max(probs) >= .8:
        return labels[np.argmax(probs)]
    return None

def perturb(row):
    original = deployed(row)
    same = changed = withheld = 0
    for start, weight in enumerate(row):
        if not weight:
            continue
        for end in range(3):
            if end == start:
                continue
            alternate = row.copy()
            alternate[start] -= 1
            alternate[end] += 1
            result = deployed(alternate)
            if result is None:
                withheld += weight
            elif result == original:
                same += weight
            else:
                changed += weight
    assert same + changed + withheld == 42
    return same, changed, withheld

# Count edits only for records that originally received a label. These alternative
# responses have no independent reference outcome.
edits = np.array([perturb(row) for row in counts[te][accepted]])
held['one_answer_sensitivity'] = {
    'accepted_records': len(edits),
    'alternatives_per_record': 42,
    'fully_stable_records': int((edits[:,0] == 42).sum()),
    'records_with_label_switch': int((edits[:,1] > 0).sum()),
    'records_with_abstention': int((edits[:,2] > 0).sum()),
    'share_unchanged': edits[:,0].mean()/42,
    'share_changed': edits[:,1].mean()/42,
    'share_withheld': edits[:,2].mean()/42,
}
Path('shared/bpi-model.ts').write_text('// Generated by ml/bpi.py. No participant rows.\nexport default '+json.dumps(artifact,separators=(',',':'),allow_nan=False))
stats['version']=artifact['version']
stats['model_sha256']=hashlib.sha256(Path('shared/bpi-model.ts').read_bytes()).hexdigest()
# The display table is built from the original fit partition only. Never
# count rows from the holdout as prior evidence for an assessment.
support = training_support(counts, y, tr)
assert set(support)==set(artifact['seen']) and sum(n for n,_ in support.values())==len(tr)
info=dict(version=artifact['version'], model_sha256=stats['model_sha256'], groups=support)
Path("shared/bpi-support.ts").write_text("// Generated by ml/bpi.py. Values count training records and distinct labels.\nexport default "+json.dumps(info,separators=(',',':'))+";\n")
stats["training_evidence"]=dict(combinations=len(support), singletons=sum(n==1 for n,_ in support.values()),
                                 conflicting=sum(k>1 for _,k in support.values()))
stats["unseen_fallback"]=audit(counts,y,labels,tr,te)
Path('public/evaluation.json').write_text(json.dumps(stats,indent=2,allow_nan=False))
print(winner,len(tr),len(te),held['accuracy'],held['macro_f1'],stats['unseen_counts']['macro_f1'])

# Check the actual client inference code before accepting the generated files.
import subprocess
expected = [
    [row.tolist(), labels[prob.argmax()] if tuple(row) in known and prob.max() >= .8 else None]
    for row, prob in zip(grid, model.predict_proba(grid))
]
subprocess.run(['node', '--experimental-strip-types', 'scripts/check-bpi.mjs'],
               input=json.dumps(expected), text=True, check=True)
