// Production inference has no API keys or shared credentials. Only the
// assistant's Google runtime identity can exchange a token for this role.
import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandOutput,
} from "@aws-sdk/client-bedrock-runtime";
import {
  AssumeRoleWithWebIdentityCommand,
  STSClient,
} from "@aws-sdk/client-sts";
import { Compute } from "google-auth-library";
import * as logger from "firebase-functions/logger";
import { groundedRequest, renderSelection } from "./grounding";
import type { Reference } from "../../shared/library";

// Keep this pair in sync with the regional foundation-model ARN in aws/bedrock.yaml.
export const region = "ap-south-1";
export const modelId = "google.gemma-3-12b-it";
// A retry could generate a second billable invocation for one reserved slot.
const runtimeOptions = { region, maxAttempts: 1 };
let runtime: BedrockRuntimeClient | undefined;

function client() {
  const role = process.env.BEDROCK_ROLE_ARN;
  if (!role || !/^arn:aws:iam::\d{12}:role\/[\w+=,.@-]+$/.test(role)) {
    logger.error("bedrock_config_invalid", { reason: "invalid_role_arn" });
    throw Error("Missing or invalid Bedrock role");
  }
  // The SDK refreshes expiring session credentials on warm instances.
  return (runtime ??= new BedrockRuntimeClient({
    ...runtimeOptions,
    credentials: async () => {
      // The role ARN doubles as the token audience checked by the IAM trust policy.
      // Exchange the identity token for a 15-minute STS session.
      const identity = await new Compute().fetchIdToken(role);
      const { Credentials: c } = await new STSClient(runtimeOptions).send(
        new AssumeRoleWithWebIdentityCommand({
          RoleArn: role,
          RoleSessionName: "veayos-assistant",
          DurationSeconds: 900,
          WebIdentityToken: identity,
        }),
        { abortSignal: AbortSignal.timeout(4000) },
      );
      if (
        !c?.AccessKeyId ||
        !c.SecretAccessKey ||
        !c.SessionToken ||
        !c.Expiration
      )
        throw Error("Incomplete session");
      return {
        accessKeyId: c.AccessKeyId,
        secretAccessKey: c.SecretAccessKey,
        sessionToken: c.SessionToken,
        expiration: c.Expiration,
      };
    },
  }));
}

function positiveCap(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// Budget defaults for the clinic plan on Gemma 3 12B (ap-south-1):
// 25 calls/practitioner/day, 100 calls/clinic/day, and 500 calls/project/day.
// Override via environment variables without redeploying code.
export function bedrockDailyCaps() {
  return {
    user: positiveCap("BEDROCK_USER_DAILY_CAP", 25),
    clinic: positiveCap("BEDROCK_CLINIC_DAILY_CAP", 100),
    project: positiveCap("BEDROCK_PROJECT_DAILY_CAP", 500),
  };
}

// Reserve before invoking. An ambiguous timeout may still be billed.
// Practitioner, clinic, project counters and the consent check run in one Firestore transaction.
export async function reserveInference(
  db: FirebaseFirestore.Firestore,
  uid: string,
  clinicId?: string,
) {
  const day = new Date().toISOString().slice(0, 10);
  const daily = bedrockDailyCaps();
  const refs = [
    db.doc("users/" + uid + "/limits/bedrock"),
    ...(clinicId ? [db.doc("clinics/" + clinicId + "/limits/bedrock")] : []),
    db.doc("inferenceLimits/bedrock"),
  ];
  return db.runTransaction(async (tx) => {
    const [owner, ...usage] = await tx.getAll(db.doc("users/" + uid), ...refs);
    const profile = owner.data()?.profile;
    if (profile?.consent !== true || profile.bedrockConsent !== true)
      return false;
    const counts = usage.map((d) => {
      const data = d.data();
      return data?.day === day ? data.count : 0;
    });
    // Counter order follows the document references above. Reject corrupt or
    // exhausted counters before updating any counter.
    const caps = [
      daily.user,
      ...(clinicId ? [daily.clinic] : []),
      daily.project,
    ];
    if (
      counts.some((n, i) => !Number.isSafeInteger(n) || n < 0 || n >= caps[i])
    ) {
      const scopeNames = ["user", ...(clinicId ? ["clinic"] : []), "project"];
      const blockedScopes = counts
        .map((n, i) =>
          !Number.isSafeInteger(n) || n < 0
            ? `${scopeNames[i]}_invalid`
            : n >= caps[i]
              ? scopeNames[i]
              : null,
        )
        .filter((s): s is string => Boolean(s));
      logger.warn("bedrock_quota_blocked", { scopes: blockedScopes });
      return false;
    }
    refs.forEach((ref, i) => tx.set(ref, { day, count: counts[i] + 1 }));
    return true;
  });
}

// Offline checks and paid staging evaluations use this same production request.
export function prepareBedrock(question: string, context: Reference[]) {
  const { body, excerpts } = groundedRequest(question, context);
  // A single text turn works with models lacking a separate system role.
  const text =
    body.messages[0].content +
    ' Return only JSON like {"sourceIds":["id"]} using exact excerpt IDs. Input data follows.\n' +
    body.messages[1].content;
  // Enforce the input budget in UTF-8 bytes because Sanskrit characters may occupy
  // multiple bytes. Output has a separate token cap.
  if (!excerpts.length || Buffer.byteLength(text) > 16384) return null;
  const command = new ConverseCommand({
    modelId,
    messages: [{ role: "user", content: [{ text }] }],
    inferenceConfig: { temperature: 0, maxTokens: 96 },
  });
  return { command, excerpts };
}

export function readBedrock(
  result: Pick<ConverseCommandOutput, "output" | "stopReason">,
  context: Reference[],
  excerpts: ReturnType<typeof groundedRequest>["excerpts"],
) {
  // Accept one complete text block. Truncation or a tool response must never become a
  // partial citation.
  const chunks = result.output?.message?.content;
  const raw =
    result.stopReason === "end_turn" && chunks?.length === 1
      ? chunks[0].text
      : undefined;
  return renderSelection(raw ?? "", context, excerpts, "Bedrock");
}

export async function askBedrock(
  question: string,
  context: Reference[],
  reserve: () => Promise<boolean>,
) {
  // Construct the request first so missing excerpts or oversized prompts consume no daily
  // allowance.
  const prepared = prepareBedrock(question, context);
  if (!prepared) return renderSelection("", context, [], "Bedrock");
  const bedrock = client();
  if (!(await reserve()))
    return {
      text: "AI access or daily allowance unavailable. Showing references only.",
      sources: context,
    };
  const result = await bedrock.send(prepared.command, {
    abortSignal: AbortSignal.timeout(15000),
  });
  return readBedrock(result, context, prepared.excerpts);
}
