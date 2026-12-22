# VEAYOS

A TriDoshaX-inspired research prototype with React, TypeScript, Firebase Authentication, Firestore, Firebase Cloud Functions, Amazon Bedrock in production and MedGemma locally. It starts with empty personal records and supports device-only storage without credentials. No API key is shipped and no validated model is claimed.

## Run locally

Requires Node 22.18+ and npm. Firebase Functions deploys with Node 22.

```sh
npm install
npm --prefix functions install
npm run dev
```

Open the localhost address printed by Vite. Save your profile, then choose **New assessment** or **Wellness journal**. Save a draft to resume it later. **Diet & lifestyle** stores your own weekly meal plan. No generated history is included.

Without Firebase, IndexedDB holds records in the current browser profile and origin. Anyone who has access to that profile can read them. Export your records in settings before changing domains, ports or browser profiles. The old demo storage is left untouched and is never loaded. The local reference library searches excerpts on device. For shared test accounts use the local workspace below. Cloud sync needs your Firebase project. Local MedGemma works through the emulators without any API key.

```sh
npm test
npm run build
npm run build:functions
npm --prefix functions test
npm run test:e2e  # requires Chrome
npm run evaluate:library
```

### Run the multi-user workspace without keys

Install the Firebase CLI and Java 21 or newer. Run `npm run dev:local` and open [the local workspace](http://127.0.0.1:5199). The launcher uses the demo-veayos emulators on loopback and supplies the public test configuration. The AI companion defaults to on-device reference search. The trained BPI assessment, source lookup and practitioner review work without external credentials.

1. Create two test accounts in separate browser profiles. Open **Profile & settings** on the reviewer account and copy the user ID.
2. In a second terminal run `npm run local:role -- USER_ID both`, replacing USER_ID with that account's ID. Other choices are `practitioner`, `admin` and `patient`. The helper addresses only the local Auth emulator. Sign out and back in on the reviewer account.
3. Save the reviewer ID in the patient's profile and complete an assessment. In **Practitioner**, review the shared record and optionally enter a meal plan, routine, consultation outcome and suggested follow-up date.
4. The patient sees feedback in records, the relevant pages and PDF. The dashboard can download a private all-day calendar reminder. Clearing the reviewer ID revokes future access.
5. In **Knowledge admin**, publish a reference with the approval box checked. Signed-in users can search approved excerpts locally. The app downloads the approved list without sending the search question. Selecting one book restricts results to that book.

Use fictional data only. Emulator services are for development. Stop with Ctrl+C and let Firebase finish exporting to the ignored `.firebase/veayos-local` folder. Keep this folder private. The launcher imports previous exports on restart. Device-only IndexedDB records, emulator data and cloud accounts are separate.

Run `npm run test:local` on dedicated ports alongside the running workspace to exercise two isolated Chrome sessions and a disposable emulator database. This test never imports or exports the interactive workspace.

### Verify Firebase locally

Install the Firebase CLI and put Java 21 or later on PATH. Run `npm run test:firebase`. On a Mac with Homebrew OpenJDK, use `PATH="$(brew --prefix openjdk)/bin:$PATH" npm run test:firebase`. The test starts Auth, Firestore and Functions for the isolated demo-veayos-test project. It uses disposable accounts and checks record isolation, failed submissions, draft preservation, assessment inference, review authorization, revocation, admin publishing, export and account deletion. It does not call a paid model or verify production App Check. The CLI can create an ignored functions/.env.local for model parameters.

## Local MedGemma 1.5

Start [Ollama](https://ollama.com/) on the same machine as the Functions emulator. Leave it bound to loopback. Download [MedGemma 1.5 4B](https://ollama.com/library/medgemma1.5:4b) once with `npm run model:pull` (approximately 3.3 GB). The model weights stay in Ollama outside this repository. Review [the model card and terms](https://huggingface.co/google/medgemma-1.5-4b-it) before use.

1. Run `npm run dev:local` and create a test account. In **Profile & settings**, enable MedGemma consent and save. A previous provider's consent never enables this model.
2. In **AI companion**, choose **Send questions to MedGemma for cited passages**. Try “What does the text mention about sleep?” with a book filter. Turning off generation keeps reference search available even if Ollama is offline.
3. Run `npm run test:medgemma` to exercise the live local model with three public research queries and disposable Firebase accounts. This checks source restrictions, exact quotes, empty retrieval and consent revocation. The regular test suites use no live model. Run emulator test suites one at a time on the dedicated test ports.

The function uses Ollama's [chat endpoint](https://docs.ollama.com/api/chat) at `http://127.0.0.1:11434/api/chat` in emulator mode. It sends a single question and compact excerpts. Profile details, stored questionnaire answers and previous turns stay outside this request. Avoid entering personal information in the question. The first response can take longer while the model loads. The 4B model runs with a 4,096-token context. Its output needs independent review.

## Connect production Firebase and Amazon Bedrock

1. Create a Firebase project. Enable Email/Password Authentication and a Firestore database. Set a password policy and authorized domains in Firebase Console. Use a billing plan supporting Cloud Functions and configure budget alerts.
2. Register a Firebase web app. Copy `.env.example` to `.env.local` and fill in the public Firebase values. Local records stay separate from cloud accounts and are never automatically uploaded.
3. Register the web app in Firebase App Check with reCAPTCHA Enterprise, set `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`, and authorize your hosting domains. Production callable functions enforce App Check. It is disabled only by Firebase's Functions emulator environment.
4. Follow the [AWS deployment guide](aws/README.md) to provision regional Bedrock access, temporary credentials and billing alerts. The assistant now requires separate Bedrock consent. Existing MedGemma consent cannot enable AWS inference.

## Features implemented

- Responsive dashboard with a trained 21-item BPI adaptation, optional legacy 26-item assessment, saved drafts, score explanations and abstention.
- Optional trained Random Forest inference, model versioning and disagreement flags; no fabricated model metrics.
- Email/password accounts and password reset; profile and explicit storage/AI consent.
- Separate wellness journal and recent energy chart.
- Editable weekly menus with optional vegetarian, vegan or omnivore examples. Drafts fill blank days only. Reported allergies, health history or practitioner meal guidance disable automatic drafts. If a saved or pending entry exactly matches a full day of automatic examples that no longer applies, the planner hides it and prompts before removing it on save. Edited entries and free-form notes require manual review. These meal ideas have no clinical scoring.
- Panchakarma educational cards; suitability left to clinicians, no automated prescription.
- Bedrock callable backend with BM25 Sanskrit retrieval, source links, authentication, consent checks, input limits, App Check, and a per-user rate limit. Questions are independent; profile data is not automatically sent to MedGemma.
- Assessment history and PDF reports; JSON data export and account deletion (requires recent sign-in).
- Practitioner review for explicitly shared patients, label corrections and immutable audit entries. Owners retain the original prediction.
- Admin reference publishing with approval flag and audit entries.
- Firebase Hosting configuration and deny-by-default Firestore rules. All writes go through validated backend functions.

Menu edits use a separate `saveMenu` callable and never write profile fields, practitioner access or model consent. The server rechecks the saved menu, current profile and most recent review inside a Firestore transaction. Conflicting updates are rejected. In device-only mode IndexedDB checks the saved menu and preferences in the same transaction. Existing whole-day examples are recognized by exact text because older records lack provenance. A manually copied template can also be hidden. No allergy screening is performed on personal entries.

## Practitioner and admin access

Set `practitioner: true` or `admin: true` Firebase Authentication custom claims only from a trusted Admin SDK environment. There is deliberately no self-service role switch. Merge with existing claims rather than overwriting them. Sign in again after claim changes.

Patients enter the practitioner's Auth UID in their profile to share their profile and assessments. Clearing the UID revokes future access. The practitioner page reads at most 100 shared patients and the latest 10 assessments each; pagination is a future production requirement. Practitioners can publish meal plans, routine guidance, consultation outcomes, and corrected labels. The latest reviewed guidance appears on the relevant pages and in the PDF. Review history is exported with the patient's data. Data already read by a practitioner cannot be retroactively recalled.

Admin references are stored in `knowledge`. Both the signed-in local search and AI function retrieve approved entries. Publish the same ID to revise or unapprove a reference. The server ranks up to 30 approved custom entries alongside built-in references and includes up to two short matches in unrestricted searches.

## What the model learned

The default assessment uses [Holla and Bhargav’s Brief Prakriti Inventory v2](https://zenodo.org/records/17607907). See [the package license](ml/BPI-LICENSE.txt). The interface adapts the 21 prompts in the supplement. Its revised wording has no independent validation. The seven classes include three single patterns, three paired patterns and Sama.

Of 1,857 records, 1,841 had all responses. We retained 53 complete records with discrepancies in published percentages to avoid filtering on agreement. Only counts of Vata, Pitta and Kapha answers enter the model. Each count triple has 21 answers in total. IDs, published percentages and target labels are excluded from the inputs.

The split keeps identical full response vectors together. Four-fold cross-validation on 1,473 training records compared a decision tree, logistic regression, random forest and extra trees by macro F1. The tree and forest tied and the script selects the first entry. The exported table covers all 253 possible triples and contains no participant rows.

| Evaluation | Result |
| --- | --- |
| Raw tree on 368 held-out records | 368 matches, including 361 records with a familiar count triple |
| App requires a known triple and at least 80% leaf agreement | 360 matches, 8 abstentions, 97.83% coverage |
| Five-fold stress test grouping by count triple | 89.57% raw accuracy, 0.787 macro F1, 0 of 37 Sama detected |

Open **Profile & settings** or a BPI record to compare the app, raw tree and stress test. The app matched 360 of 368 labels overall (97.83%). The matrix counts all eight withheld results separately. The 95% bootstrap interval for overall agreement was 95.83% to 99.31%, resampling 130 distinct score triples as groups across 5,000 draws. This reflects uncertainty within the study dataset only.

A BPI record, its PDF and the practitioner review screen show how many training records had exactly those three totals and whether their published labels differed. Of 182 combinations in training, 33 appeared once and four carried more than one label. The [support table](shared/bpi-support.ts) stores the record count and number of distinct labels per combination, with no participant identifiers or answer vectors. These numbers come only from the 1,473 training rows. They describe the evidence for a score combination, independent of how the decision tree groups multiple combinations into a leaf. A frequent combination does not establish clinical validity. Older model versions do not receive current evidence.

We tested all 42 possible single-answer edits on each of the 360 classified holdout records. In 118 cases every edit preserved the label. In 210 cases at least one edit switched labels and in 42 at least one edit triggered abstention. These last two groups overlap. Across all 15,120 edits, 71.91% preserved the label, 26.03% switched labels and 2.06% triggered abstention. This is a sensitivity analysis without new ground truth. Individual records and PDFs show the same calculation for the current model version.

The target comes from questionnaire scoring. These figures measure label reproduction only. They cannot establish independent clinical accuracy, treatment suitability or the accuracy of MedGemma. The stress test evaluates extrapolation that the deployed app refuses. Leaf agreement is an internal model statistic. The [evaluation report](public/evaluation.json) includes class metrics, confusion matrices, MCC, kappa, calibration error, Brier score, log loss, macro ROC AUC and average precision. The Wilson interval assumes independent rows and may understate uncertainty from repeated scores.

### Reproduce the default model

Run from the repository root with Node available. The recorded environment used pandas 2.3.3, NumPy 2.5.5 and scikit-learn 1.10.0. The script checks the published archive checksum, trains the model and compares Python predictions and abstentions against the TypeScript app for every count triple.

```sh
mkdir -p ml/data
curl -fL https://zenodo.org/records/17607907/files/bpi_package.zip -o ml/data/bpi.zip
python3 -m venv .venv
.venv/bin/pip install pandas==2.3.3 numpy==2.5.5 scikit-learn==1.10.0
.venv/bin/python ml/bpi.py
npm test
```

### Independent assessment agreement

For a dry run, open [Study forms](http://127.0.0.1:5199/study.html) in the local workspace. This standalone page loads the same adapted prompts as the dashboard. It does not load scoring, Firebase or saved assessments. Use fictional records for practice. Actual collection requires an appropriate study protocol, consent and secure storage.

The [original BPI study](https://pmc.ncbi.nlm.nih.gov/articles/PMC12780516/) used randomized response options. The standalone participant form now varies the order of the three descriptions for each item using the random study code. Positions stay fixed during the session. For reproducibility, read the 16 hexadecimal digits as an unsigned integer, take the remainder modulo six for each successive question, then divide by six with integer truncation. Remainders zero through five correspond to VPK, VKP, PVK, PKV, KVP and KPV. The download always uses the original item order and the code for the chosen description. The reviewer form and ordinary dashboard retain fixed ordering. Record the form version in your study log and account for presentation differences before combining results across versions or applying them to the dashboard.

1. Open **Participant questionnaire** in a separate browser session. Record the generated random study code for matching, answer all 21 questions and download the CSV. Check the file before clearing the form. A new participant gets a new code.
2. Give each reviewer the study code separately. Use **Independent reviewer** in a fresh session and export each independently recorded label before opening any model results. Keep completed files out of other reviewers’ reach. The application cannot verify blinding or reviewer independence.
3. Downloads are unencrypted and may persist in browser history, backups or synced folders. Use controlled devices and private storage. For a local test, put participant CSVs in `ml/data/responses/`, the first reviewer’s in `ml/data/first/` and the second reviewer’s in `ml/data/second/`. The filenames can match across folders. Keep only one CSV row per code in each folder. Preserve missing assessments in the study log and report exclusions separately. The evaluator requires matched inputs.
4. Run `.venv/bin/python ml/validate.py ml/data/responses ml/data/first --second ml/data/second`. Omit the final option for a single reviewer. Only CSVs immediately inside each folder are read. A repeated participant code in the same group or a shared file between reviewers stops the run.

For batch entry, use [the response header](ml/bpi-responses.csv) and [the reference header](ml/bpi-references.csv) to prepare separate CSVs in ignored `ml/data`. Use a random pseudonymous ID per participant, one response per item coded V, P or K, and no personal identifiers. Have independent raters record their findings before seeing the model output. The ordinary review screen displays predictions and is unsuitable for a blinded study. Check recruitment independence from the original dataset separately.

Reference labels are Vata, Pitta, Kapha, Vata-Pitta, Vata-Kapha, Pitta-Kapha or Sama. Supply a second rater file only if available.

```sh
npm run test:validation
.venv/bin/python ml/validate.py ml/data/responses.csv ml/data/first.csv --second ml/data/second.csv
```

The evaluator rejects incomplete, duplicate and unmatched rows. It invokes the deployed TypeScript scoring path on anonymous count combinations. Aggregate output includes coverage, agreement over the whole cohort and classified subset, Wilson intervals, per-class precision and recall, a confusion matrix including withheld results, kappa, MCC and optional inter-rater agreement. Seven-class macro F1 and balanced accuracy are omitted when classes are missing. The reviewer breakdown counts agreement and disagreement separately, including withheld predictions in both groups. Neither rater is treated as an adjudicator. The evaluator also reports percentile intervals for coverage and overall agreement from 5,000 resamples of entire score triples. These describe variation across observed combinations with the model held fixed. They are omitted for a single combination and can be unstable with few groups. Keep small-cohort aggregates private. The included regression test replays published labels to check implementation parity only.

### Exploratory model comparison

Run `.venv/bin/python ml/compare.py` after downloading the BPI data. The [comparison report](public/comparison.json) tests a second approach using sorted counts and the gaps between them. A tree predicts whether to return one or two leading names. Equal thirds map to Sama by design. Ambiguous boundary ties receive no label.

Across five folds withholding entire score combinations, the challenger matched 96.14% of labels including 65 abstentions counted as misses. Macro F1 was 0.978, compared with 0.787 for the original tree. The paired accuracy difference was +6.57 percentage points. A 5,000-sample cluster bootstrap interval ran from −0.66 to +14.08 points. Grouping all permutations of each triple together also produced an interval spanning zero. The intervals condition on the fitted folds. This comparison followed inspection of earlier results, so it needs a fresh independent cohort. It does not change the deployed model or its abstention policy.

### Testing the rank model against new reviewers

Add `--compare-rank` to the independent assessment command to evaluate two alternatives alongside the deployed app. The first uses the frozen rank tree alone. The second uses it only where the app withheld a label. Both are research options. The app never reads [the frozen rank table](ml/rank-model.json). The table comes from the original 1,473 development records, with the 29 Sama records excluded from the binary training task. Equal thirds map to Sama by assumption.

Each reviewer gets a separate comparison. The transition matrix shows app outcomes in rows and alternative outcomes in columns. The order is matched, different, withheld. Compare the change in wrong labels as well as agreement and abstention rates. The 95% intervals use 5,000 paired resamples of score triples, conditional on the predictions. A single distinct triple gives no interval. The evaluation never fits a model to reviewer data.

The [five-fold audit](public/rank-audit.json) rebuilt both models per fold, grouping identical full answer patterns. Count triples can recur across folds. This differs from the unseen-count experiment above. The fallback was chosen after examining the holdout, so the following estimates are exploratory.

| Outcome over 1,841 questionnaire records | App policy | With rank fallback |
| --- | ---: | ---: |
| Matched the published label | 1,789 | 1,835 |
| Returned a different label | 4 | 6 |
| Withheld | 48 | 0 |
| Agreement including withheld | 97.18% | 99.67% |

The fallback matched all eight withheld records on the original holdout. Across all folds it matched 46 of the 48 additional records and introduced two wrong labels. The change in overall agreement was +2.50 percentage points with a paired interval of +1.66 to +3.58 points. These questionnaire labels cannot establish the clinical consequences of issuing extra classifications. The patient app retains the original policy.

Run `.venv/bin/python ml/rank_model.py` to regenerate the research table, `.venv/bin/python ml/rank_audit.py` for the comparison and `npm run test:validation` to verify both against the published archive.


### Unfamiliar scores and the limits of a fallback

The [research audit](ml/support.py) removes each of the 188 observed count combinations in turn, including all participants with those totals. It tests a fallback that looks for at least two other orderings of the same counts. Every reference from those orderings must agree on how many leading doshas to select. Any disagreement, incompatible label or tie at the selection boundary causes the fallback to withhold a label. This assumes that the same rank rule transfers across dosha names. That assumption requires further testing.

The fallback matched 1,389 of 1,841 records overall. It gave four different labels and withheld 448. On the 1,393 classified records, it matched 99.71% of study labels versus 1,284 matches for a raw decision tree trained on the same remaining combinations. The 95% bootstrap interval for conditional agreement was 99.32% to 99.94%, resampling 46 groups of sorted counts 5,000 times with predictions held fixed. That interval excludes abstentions. It measures variation among observed score groups within one dataset.

Of 37 Sama cases, 36 were withheld and one was incorrectly classified. On the original holdout, the fallback could classify only two of the seven records with unfamiliar totals. Both matched. The deployed app continues to withhold every unfamiliar combination. To reproduce the exploratory results, run `.venv/bin/python ml/bpi.py` and `npm run test:validation`. Open **Profile & settings → How was this model evaluated? → Stress test** for the summary.

### Historical text retrieval

The [catalog](shared/catalog.json) covers available chapters of 17 texts and commentaries from Oliver Hellwig’s [Digital Corpus of Sanskrit](https://github.com/OliverHellwig/sanskrit/tree/8aeed5a1343d0e48b64eb32af8c00e8c6eb29359/dcs/data/conllu), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Coverage varies by work. We grouped 987 chapter files into 11,296 passages of up to six sentences, normalized lemmas and compressed the index and text. Each result links to its first sentence in the pinned edition.

Search runs on device by default. The browser and Firebase share BM25 scoring, English keyword aliases and Sanskrit lookup in Roman and Devanagari scripts. This supports Sanskrit headwords such as निद्रा and nidrā. It does not translate arbitrary Hindi sentences.

The ranker first counts distinct query concepts. Among equal matches it favors multiple explicit topic matches, then DCS word-sense annotations, direct lemma matches, visible spellings and BM25. A related Sanskrit word can match a mapped query only where a DCS token explicitly carries a requested sense. For example, a search for ghee can return a sentence tagged with ājya. Searching for ājya itself restricts the results to that headword. The [query mapping](ml/meanings.json) selects entries in the [DCS sense table](https://github.com/OliverHellwig/sanskrit/blob/8aeed5a1343d0e48b64eb32af8c00e8c6eb29359/dcs/data/conllu/lookup/word-senses.csv). There are 6,562 indexed occurrences for 58 query words. Only a matching lemma and a recorded sense on the same token qualify for a gloss. Each gloss links directly to its source sentence. The app displays an extractive summary without credentials. Unannotated results remain available with their full text. Some books have limited or no annotations.

The top four results come from distinct chapters. A book filter excludes all other sources. With the assistant enabled, authenticated and consented, the function sends the question and matching excerpts. It skips generation on empty retrieval. The configured model selects up to two relevant source IDs in order. The server rejects unrecognized IDs or any extra model-generated prose. It builds an extractive answer from the selected excerpts and source annotations. Each 12–180 character quote is checked against the original passage. Without a matching gloss the app shows the passage without translating it. Read each quote in context because exact matching cannot verify a translation or prove the claim. This is retrieval at query time. Neither model has been fine-tuned.

Run `npm run evaluate:library` to reproduce the [retrieval report](public/retrieval.json). Across 18 English probes, 71 of 72 results contained an expected substring and all 72 carried a target DCS annotation. The additional match for thirst used pipāsā, outside the original spelling pattern. Five unrelated controls returned no matches. Across 20 multi-topic questions, first-result coverage was 20/20 and mean nDCG@4 was 0.981 using a surface-form proxy. These development queries and annotations informed ranking. They measure lexical coverage and provenance, not independent relevance, medical correctness or MedGemma answer quality. Backend tests inspect the serialized Ollama request and simulate invalid responses.

The same script searches each of 58 mapped terms in each of 17 works. Of 986 combinations, 488 had a matching DCS annotation. Search surfaced evidence for 488, up from 418 before adding related terms. The top four results included 1,183 annotated chapters across these searches, counting each chapter once per query and capping each query at four. The audit checks passage ID, source line, lemma, gloss and sentence offsets. A lack of annotations does not imply that the book omits a topic.

### Live MedGemma retrieval benchmark

These results apply only to local MedGemma. Production Bedrock requires a separate live evaluation.

Run `npm run evaluate:medgemma` with the local model installed. This runs 20 fixed, public multi-topic questions against Ollama. It writes [per-query selections and timings](public/medgemma.json). The backend tests rebuild each prompt from the shipped library and compare the request fingerprint. The benchmark counts unreturned selections as zero and verifies each selected quote against both the request and the originating passage. The timing covers local model selection and verification, excluding corpus search and Firebase startup.

A passage can cover several topics in different sentences. The current selector chooses up to two exact 12–180 character fragments per source. A second fragment must add a topic. Short stems help locate visible text but never confer a gloss. Local search shows supplementary fragments as **Library excerpts**, including when no model selection was accepted.

| Fixed development set | [Single fragment at ae06de0](public/medgemma-single.json) | Current selector |
| --- | ---: | ---: |
| Candidate passages whose quotes showed all requested terms | 36/80 | 75/80 |
| Top library result showing all terms | 10/20 | 20/20 |
| Queries with an accepted MedGemma selection | 18/20 | 17/20 |
| Queries with all terms in selected quotes | 16/20 | 17/20 |
| Mean fraction of requested terms in selected quotes | 85.83% | 85.00% |
| Median / 95th percentile response time | 4.31 / 10.80 s | 3.51 / 4.84 s |

These figures use the existing Sanskrit spelling patterns as a proxy for topic coverage. The current model returned no verified selection for sleep and exercise, water and thirst, or sleep and memory. The original library ranking performed better on this measure, so local search remains the default. Timing varies with hardware and load. These runs do not measure translation accuracy, clinical correctness or independent relevance.

To regenerate the shipped index from a fresh checkout, run the following commands once from the project root.

```sh
git clone --filter=blob:none --no-checkout https://github.com/OliverHellwig/sanskrit.git ml/data/dcs
git -C ml/data/dcs sparse-checkout init --cone
git -C ml/data/dcs sparse-checkout set dcs/data/conllu/files dcs/data/conllu/lookup
git -C ml/data/dcs checkout --detach 8aeed5a1343d0e48b64eb32af8c00e8c6eb29359
python3 ml/books.py
python3 ml/check_library.py
npm run evaluate:library
npm run build:functions
```

## Optional legacy 26-item classifier

The 26-item instrument uses equal weights until a separate model is activated. Use a permissioned CSV with one baseline row per patient, independently practitioner-assigned `label` (`Vata`, `Pitta`, `Kapha`), a pseudonymous `patient_id`, and these feature columns in order:

```text
frame,weight,skin,temperature,hair,hands,movement,appetite,digestion,thirst,meal,bowel,sleep,duration,waking,energy,stamina,speech,learning,memory,stress,planning,change,focus,activity,routine
```

Responses are `0`, `1`, or `2` matching the option order in `shared/domain.ts`. Do not derive ground-truth labels from this scoring rule: that would only train a model to imitate the questionnaire. The paper's dataset is not bundled. The questions are original drafts and must be validated before collecting a clinical dataset. The legacy forest accepts only single-dosha labels.

```sh
python3 -m venv .venv
.venv/bin/pip install -r ml/requirements.txt
# Optional disposable serialization test with random fixtures
.venv/bin/python ml/smoke.py
.venv/bin/python ml/train.py --data /path/to/permissioned-data.csv
npm test
```

Training requires at least 50 rows per class as a workflow guard, not a claim of adequate clinical sample size. It compares Random Forest, Decision Tree, SVM and Logistic Regression with grouped train-only cross-validation and a held-out test fold. Identical response profiles stay together to reduce leakage. It exports model JSON, test metrics, a confusion matrix, data fingerprint, and parity fixtures. Random Forest is preselected; test results do not automatically select or promote a model. Probabilities are not calibrated and must not be presented as medical confidence.

After reviewing model performance and practitioner validation:

```sh
node scripts/activate-model.mjs ml/output/model.json
npm run build:functions
firebase deploy --only functions
```

The model is copied into the compiled function bundle. Keep `evaluation.json` with your model governance records; no patient rows should be committed. Remove `functions/models/model.json` and rebuild to restore rule-only scoring for the legacy assessment. Do not train on synthetic records and present their metrics as clinical validation.

## Limits and next validation steps

This is a functioning research prototype, not a clinically validated health product. The equal-weight instrument and 4-answer review margin are provisional. The draft questionnaire needs expert review, reliability studies and validation. Treatment recommendations, validated personalized meal plans, a curated clinical knowledge base, multi-language support, automated retraining, model drift monitoring and appointments are not implemented. Current symptoms do not change Prakriti classification. No disease risk score is generated.

Before real patient deployment, review consent and data-retention policies for your jurisdiction, test Firestore isolation and callable authorization in emulators, validate the questionnaire, review clinical content, evaluate Bedrock outputs and citation accuracy, and assess accessibility and security. Account deletion removes primary Firestore records and Firebase Auth; cloud platform logs/backups and any exported reports follow their own retention policies. Do not log message contents or health details.

## References

- [TriDoshaX research paper](https://ijarcce.com/wp-content/uploads/2026/06/IJARCCE.2026.15661-TriDoshaX.pdf)
- [NCCIH: Ayurvedic Medicine](https://www.nccih.nih.gov/health/ayurvedic-medicine-in-depth)
- [Firebase callable functions](https://firebase.google.com/docs/functions/callable)
- [Firebase secrets and configuration](https://firebase.google.com/docs/functions/config-env)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
