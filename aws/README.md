# VEAYOS production inference

Firebase continues to host the web app, authentication, records and callable functions in the existing project. Only the assistant uses AWS. It retrieves candidate excerpts locally in the function, then calls [Gemma 3 12B on Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-google-gemma-3-12b-it.html) directly in Mumbai. The runtime has no cross-region inference profile, public model proxy, provisioned GPU, vector database or long-lived AWS access key.

## Provision a staging environment

Use a dedicated AWS account and Firebase project with synthetic data. Complete the Firebase setup in the root README. Use short-lived administrator sessions with MFA. Install AWS CLI, gcloud and Firebase CLI. Verify both target accounts before applying changes. The following commands create billable resources.

```sh
export PROJECT=your-firebase-project
export ALERT_EMAIL=your-billing-address
export SA="veayos-assistant@$PROJECT.iam.gserviceaccount.com"
aws sts get-caller-identity
gcloud iam service-accounts create veayos-assistant --project="$PROJECT"
SUBJECT=$(gcloud iam service-accounts describe "$SA" --project="$PROJECT" --format='value(uniqueId)')
aws cloudformation deploy --region us-east-1 --stack-name veayos-bedrock \
  --template-file aws/bedrock.yaml --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides GoogleServiceAccountId="$SUBJECT" AlertEmail="$ALERT_EMAIL" MonthlyUSD=10
aws cloudformation describe-stacks --region us-east-1 --stack-name veayos-bedrock \
  --query 'Stacks[0].Outputs' --output table
```

The stack uses a single account-scoped role and account-wide budget. The [Google workload identity trust policy](https://aws.amazon.com/blogs/security/access-aws-using-a-google-cloud-platform-native-workload-identity/) checks the numeric service account ID and the role ARN audience. Never grant other workloads permission to mint tokens for this service account. Restrict service account impersonation and deployment permissions to trusted deployers. Disable service account key creation.

Grant the assistant only the Firestore operations it needs. The Admin SDK bypasses browser rules. These permissions span the project database, so isolate the project and review audit logs.

```sh
gcloud iam roles create veayosAssistant --project="$PROJECT" --title="VEAYOS assistant" \
  --permissions=datastore.entities.get,datastore.entities.list,datastore.entities.create,datastore.entities.update,datastore.databases.get
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" \
  --role="projects/$PROJECT/roles/veayosAssistant"
```

Set these values in the ignored file `functions/.env.<project-id>` using the service account email and the exact BedrockRoleArn output. Keep existing unrelated settings. Remove obsolete model proxy settings after migration.

```dotenv
ASSISTANT_SERVICE_ACCOUNT=veayos-assistant@your-firebase-project.iam.gserviceaccount.com
BEDROCK_ROLE_ARN=arn:aws:iam::123456789012:role/veayos-assistant-123456789012
```

Confirm regional model access and applicable terms in the Bedrock console. Check AWS model invocation logging and any Google Cloud request capture or error reporting before sending sensitive content. Keep prompt and response body logging disabled. Configure a separate Google Cloud billing alert. Use a production web configuration with emulators disabled and App Check registered.

```sh
npm ci
npm --prefix functions ci
npm --prefix functions test
npm run build
firebase deploy --project "$PROJECT" --only firestore,functions,hosting
```

## Verify and operate

1. Confirm the deployed askAssistant function uses the dedicated service account. Sign in with a synthetic profile. Verify AI is off by default and requires new Bedrock consent. Enable consent and the companion toggle. Search for sleep in Carakasaṃhitā. Confirm a cited quote, a successful Converse invocation in the Mumbai metrics and usage increments in Firestore. Test a declined response and a revoked consent. Evaluate relevance separately before patient use.
2. Requests include one question, excerpts and search hints. A question can itself contain personal data. The server excludes profile fields, history and previous conversations. Only verified source IDs can produce excerpts. Model failure leaves library search available. The application never sends a failed request to another provider.
3. Limits are six chat requests per minute per user, ten reserved inferences per user and 100 across the project per UTC day. Each uses at most 16 KiB of prompt text and 96 output tokens. Failed attempts consume reservations. The SDK makes one attempt. The function scales from zero to two instances with four concurrent requests each. Limits in functions/src/bedrock.ts apply to this application only.
4. AWS Budgets sends alerts above 80% and 100% of the specified monthly account cost. Alerts can lag and do not cap charges. Monitor actual input and output tokens, throttling, auth failures, Firestore reads and egress. Review [regional pricing](https://aws.amazon.com/bedrock/pricing/) before adjusting limits.
5. To stop inference, remove the role's InvokeModel permission and remove BEDROCK_ROLE_ARN from the function environment, then redeploy. Keep the budget active for billing follow-up. For full teardown remove the stack, IAM binding, custom role and dedicated service account after retiring the function. Revoke unused proxy credentials separately.

## Benchmark Bedrock separately

Run `npm run evaluate:bedrock` for a free offline preflight. It rebuilds the backend, checks 20 public paired-topic queries against the packaged library, verifies the ranked IDs and measures the exact Bedrock request sizes. The digest identifies the prompt set. No model answers are simulated in this mode.

For a **billable staging evaluation**, use `npm run evaluate:bedrock -- --live STAGING_PROFILE` with a named, short-lived AWS CLI profile restricted to the same model in a separate test account. This operator command calls Bedrock directly outside the Firebase app quotas. It makes up to 20 sequential requests with one attempt per query, and a maximum of 96 output tokens each. It uses only the bundled corpus. It cannot verify deployed federation, App Check, consent or account-specific references. Check those in the staging app separately.

A complete run writes a timestamped report to ignored `ml/output/`. The report records the selected source IDs, matched topics, query latency, token usage and comparison against the same number of top-ranked excerpts, with one baseline excerpt on abstention. The production parser verifies citations. Invalid or truncated replies count as abstentions and remain in the denominator. A transport failure stops the run. Topic coverage is a spelling-based development metric and cannot establish clinical accuracy.
