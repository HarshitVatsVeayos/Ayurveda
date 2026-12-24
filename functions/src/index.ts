// Firebase callable entry points. The Admin SDK bypasses client Firestore rules, so each
// operation checks its caller before accessing private records.
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import { defineString } from "firebase-functions/params";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import { z } from "zod";
import { retrieve, sources } from "../../shared/domain";
import { library } from "../../shared/library";
import {
  createClinicHandlers,
  requireActiveClinicForPractitioner,
} from "./clinic";
import { askMedGemma } from "./grounding";
import { createInviteHandlers } from "./invites";
import { createPatientHandlers } from "./patient";
import { createPractitionerHandlers } from "./practitioner";

initializeApp();
const db = getFirestore();
// Only the Functions emulator may use loopback inference and skip App Check. A client
// parameter cannot select the cheaper local path.
const localInference = process.env.FUNCTIONS_EMULATOR === "true";
const options = {
  region: "asia-south1",
  enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== "true",
  maxInstances: 10,
};

// Resolve only bundled file identifiers. Incoming questions never become paths.
const searchBooks = library(async (name) => {
  const base = join(__dirname, "../../library");
  if (name === "catalog")
    return JSON.parse(readFileSync(join(base, "catalog.json"), "utf8"));
  return JSON.parse(
    gunzipSync(readFileSync(join(base, name + ".bin"))).toString(),
  );
});

// Resolve ownership from the verified token. A UID in a request body can identify a
// review target but cannot establish who made the request.
function uid(r: CallableRequest) {
  if (!r.auth) throw new HttpsError("unauthenticated", "Please sign in.");
  return r.auth.uid;
}

// Use a generic validation error to avoid echoing profile values or answers.
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const p = schema.safeParse(value);
  if (!p.success)
    throw new HttpsError(
      "invalid-argument",
      "Please check the submitted fields.",
    );
  return p.data;
}

// Privileged operations require a custom token claim. Hiding a navigation link cannot
// enforce this boundary.
function role(r: CallableRequest, wanted: string) {
  uid(r);
  if (r.auth?.token[wanted] !== true)
    throw new HttpsError(
      "permission-denied",
      `A verified ${wanted} account is required.`,
    );
}

// Update the per-user quota transactionally across concurrent function instances.
async function limit(id: string, bucket: string, max: number) {
  const ref = db.doc(`users/${id}/limits/${bucket}`);
  const minute = Math.floor(Date.now() / 60000);
  await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    const count = d?.minute === minute ? d.count : 0;
    if (count >= max) {
      logger.warn("rate_limit_exceeded", { bucket, max });
      throw new HttpsError(
        "resource-exhausted",
        "Please wait a minute before trying again.",
      );
    }
    tx.set(ref, { minute, count: count + 1 });
  });
}

// Consult the stored consent state even if the browser has an older profile.
async function profile(id: string) {
  const p = (await db.doc(`users/${id}`).get()).data()?.profile;
  if (!p?.consent)
    throw new HttpsError(
      "failed-precondition",
      "Save your profile and consent first.",
    );
  return p;
}

// Download reviewed excerpts for on-device search without sending a query.
// Keep publication checks server-side and do not expose drafts or audit records.
async function approvedReferences() {
  return (
    await db
      .collection("knowledge")
      .where("approved", "==", true)
      .limit(30)
      .get()
  ).docs.map((d) => d.data() as (typeof sources)[number]);
}

// Only the current question and retrieved excerpts enter generation. Keep profile fields out.
export const askAssistant = onCall(
  {
    // Only the production assistant needs the Google identity trusted by the AWS role.
    // Keep idle capacity at zero and bound concurrent work.
    ...options,
    ...(localInference
      ? {}
      : {
          serviceAccount: defineString("ASSISTANT_SERVICE_ACCOUNT"),
          minInstances: 0,
          maxInstances: 2,
          concurrency: 4,
        }),
    timeoutSeconds: localInference ? 180 : 30,
  },
  async (r) => {
    // AI access is limited to verified practitioners (including clinic admins) belonging
    // to a clinic with an active paid plan checked on the server, plus their own consent.
    role(r, "practitioner");
    const id = uid(r);
    const { clinicId } = await requireActiveClinicForPractitioner(db, id);
    const p = await profile(id);
    if (
      // Require both persisted consent and an explicit provider choice in cloud mode.
      // Older clients only asked about local MedGemma.
      localInference
        ? !p.medGemmaConsent
        : p.bedrockConsent !== true || r.data?.provider !== "bedrock"
    )
      throw new HttpsError(
        "failed-precondition",
        localInference
          ? "Enable MedGemma consent in your profile first."
          : "Enable Amazon Bedrock consent in your profile first.",
      );
    await limit(id, "chat", 6);
    const { message, book } = parse(
      z.object({
        book: z.number().int().min(0).max(16).optional(),
        message: z.string().trim().min(1).max(2000),
      }),
      r.data,
    );
    // A book filter restricts evidence to that edition. General searches may also include
    // reviewed notes and the built-in reference cards.
    const custom = book === undefined ? await approvedReferences() : [];
    const terms = message
      .toLowerCase()
      .split(/\W+/)
      .filter(
        (t) =>
          t.length > 2 &&
          ![
            "the",
            "and",
            "you",
            "how",
            "what",
            "does",
            "this",
            "can",
            "are",
            "which",
            "that",
            "for",
            "with",
            "from",
          ].includes(t),
      );
    // Rank the short reference cards separately from the indexed books and limit their
    // contribution to the model context.
    const references = [...retrieve(message), ...custom]
      .map((s) => ({
        s,
        rank: terms.filter((t) => s.text.toLowerCase().includes(t)).length,
      }))
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 2)
      .map((x) => x.s);
    const passages = await searchBooks(message, book);
    const context =
      book === undefined ? [...passages, ...references] : passages;
    // Avoid an inference charge when retrieval found nothing to cite.
    if (!context.length)
      return {
        text: "No matching passage found. Try a Sanskrit term or a different topic.",
        sources: [],
      };

    try {
      if (localInference) return await askMedGemma(message, context);
      // Other callables never need to load the AWS SDK.
      const { askBedrock, reserveInference } = await import("./bedrock");
      return await askBedrock(message, context, () =>
        reserveInference(db, id, clinicId),
      );
    } catch (err) {
      // Keep the retrieved passages accessible on cold-start failures.
      // Never retry with a different provider or expose upstream error text.
      logger.error("ask_assistant_failed", {
        provider: localInference ? "medgemma" : "bedrock",
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      return {
        text: localInference
          ? "MedGemma did not respond. Showing references only. Check Ollama and the medgemma1.5:4b download."
          : "Amazon Bedrock did not respond. Showing references only.",
        sources: context,
      };
    }
  },
);

export const {
  saveProfile,
  withdrawConsent,
  saveMenu,
  saveDraft,
  submitAssessment,
  addCheckIn,
  exportData,
  deleteAccount,
} = createPatientHandlers({ db, options, uid, parse, limit, profile });

export const {
  listReferences,
  listPatients,
  reviewAssessment,
  manageKnowledge,
} = createPractitionerHandlers({
  db,
  options,
  uid,
  role,
  parse,
  limit,
  approvedReferences,
});

// Clinic billing, team management, and Razorpay webhook endpoints (see clinic.ts).
export const {
  createClinic,
  getClinicOverview,
  createClinicOrder,
  verifyClinicPayment,
  manageClinicMember,
  razorpayWebhook,
} = createClinicHandlers({ options, uid, parse, limit });

// Patient-Practitioner invite endpoints (Option A active; Option B documented in invites.ts).
export const {
  createPatientInvite,
  acceptPatientInvite,
  revokePatientInvite,
} = createInviteHandlers({ options, uid, role, parse, limit });
