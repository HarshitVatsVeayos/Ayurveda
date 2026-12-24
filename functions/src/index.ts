// Firebase callable entry points. The Admin SDK bypasses client Firestore rules, so each
// operation checks its caller before accessing private records.
import {
  CONSENT_NOTICES,
  CONSENT_PURPOSES,
  consentTransitions,
  type ConsentPurpose,
} from "../../shared/consent";
import { menuMatches, menuView } from "../../shared/menu";
import { validDay } from "../../shared/followup";
import {
  createClinicHandlers,
  handleClinicOnAccountDelete,
  requireActiveClinicForPractitioner,
  requireActiveClinicForPractitionerTx,
} from "./clinic";
import { createInviteHandlers } from "./invites";
import { assessBpi, isBpi, questionsFor } from "../../shared/bpi";
import { askMedGemma } from "./grounding";
import { library } from "../../shared/library";
import { gunzipSync } from "node:zlib";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { defineString } from "firebase-functions/params";
import { z } from "zod";
import { assess, sources, retrieve } from "../../shared/domain";
import { predictForest, type Forest } from "../../shared/forest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
// Profile edits cannot replace meal entries from a different session.
const menuSchema = z.partialRecord(
  z.enum([
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ]),
  z.string().max(1000),
);
// Allow only editable profile fields. The separate menu transaction owns profile.menu,
// and old profiles start with cloud inference disabled.
const profileSchema = z.object({
  name: z.string().trim().min(1).max(100),
  age: z.number().int().min(18).max(120),
  diet: z.enum(["Vegetarian", "Vegan", "Omnivore"]),
  allergies: z.string().max(1000),
  history: z.string().max(3000),
  practitionerId: z
    .string()
    .max(128)
    .regex(/^[\w-]*$/),
  consent: z.boolean(),
  medGemmaConsent: z.boolean(),
  bedrockConsent: z.boolean().default(false),
});
// Resolve only bundled file identifiers. Incoming questions never become paths.
const searchBooks = library(async (name) => {
  const base = join(__dirname, "../../library");
  if (name === "catalog")
    return JSON.parse(readFileSync(join(base, "catalog.json"), "utf8"));
  return JSON.parse(
    gunzipSync(readFileSync(join(base, name + ".bin"))).toString(),
  );
});
// Completed assessments must contain every ID for one instrument. Checking length alone
// would let an unrelated ID replace a required answer.
const answersSchema = z
  .record(z.string(), z.number().int().min(0).max(2))
  .refine(
    (a) =>
      Object.keys(a).length === questionsFor(a).length &&
      questionsFor(a).every((q) => q.id in a),
    "Complete every question",
  );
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
// Merge the validated fields to preserve nested data owned by other operations.
// Record each consent grant or withdrawal atomically in an append-only subcollection.
export const saveProfile = onCall(options, async (r) => {
  const id = uid(r);
  await limit(id, "write", 20);
  const p = parse(profileSchema, r.data);
  if (!p.consent) p.practitionerId = "";
  const ref = db.doc(`users/${id}`);
  await db.runTransaction(async (tx) => {
    const prev = (await tx.get(ref)).data()?.profile;
    if (!prev && !p.consent)
      throw new HttpsError(
        "failed-precondition",
        "Save your profile and consent first.",
      );
    // Reject unilateral linking via saveProfile: patients must accept a practitioner invite
    // code (acceptPatientInvite) to set or switch practitionerId, while clearing ("") remains allowed.
    const prevPractitionerId =
      typeof prev?.practitionerId === "string" ? prev.practitionerId : "";
    if (p.practitionerId && p.practitionerId !== prevPractitionerId)
      throw new HttpsError(
        "permission-denied",
        "Use a practitioner invite code to share your records.",
      );
    const transitions = consentTransitions(prev, p);
    tx.set(
      ref,
      { profile: p, updatedAt: new Date().toISOString() },
      { merge: true },
    );
    // Write each changed consent into an append-only users/{uid}/consents/{eventId}
    // subcollection inside the same transaction so profile state and audit log never diverge.
    for (const { purpose, action } of transitions) {
      tx.create(ref.collection("consents").doc(), {
        purpose,
        action,
        noticeVersion: CONSENT_NOTICES[purpose].version,
        recordedAt: FieldValue.serverTimestamp(),
      });
    }
  });
  return { ok: true };
});
// One-click withdrawal for storage, sharing, or AI consent. Runs independently of profile
// saves so users can revoke a purpose without re-submitting unrelated form fields.
export const withdrawConsent = onCall(options, async (r) => {
  const id = uid(r);
  await limit(id, "write", 20);
  const { purpose } = parse(
    z.object({ purpose: z.enum(CONSENT_PURPOSES) }).strict(),
    r.data,
  );
  const ref = db.doc(`users/${id}`);
  await db.runTransaction(async (tx) => {
    const prev = (await tx.get(ref)).data()?.profile;
    if (!prev)
      throw new HttpsError("failed-precondition", "Save your profile first.");
    const patch: Record<string, unknown> = {};
    const events: ConsentPurpose[] = [];
    // Withdrawing storage consent also clears practitionerId and logs a sharing withdrawal
    // so practitioners lose query and review access immediately.
    if (purpose === "storage" && prev.consent === true) {
      patch["profile.consent"] = false;
      events.push("storage");
      if (prev.practitionerId) {
        patch["profile.practitionerId"] = "";
        events.push("practitioner_sharing");
      }
    } else if (purpose === "practitioner_sharing" && prev.practitionerId) {
      patch["profile.practitionerId"] = "";
      events.push("practitioner_sharing");
    } else if (purpose === "medgemma" && prev.medGemmaConsent === true) {
      patch["profile.medGemmaConsent"] = false;
      events.push("medgemma");
    } else if (purpose === "bedrock" && prev.bedrockConsent === true) {
      patch["profile.bedrockConsent"] = false;
      events.push("bedrock");
    } else return;
    patch.updatedAt = new Date().toISOString();
    tx.update(ref, patch);
    for (const withdrawnPurpose of events) {
      tx.create(ref.collection("consents").doc(), {
        purpose: withdrawnPurpose,
        action: "withdrawn",
        noticeVersion: CONSENT_NOTICES[withdrawnPurpose].version,
        recordedAt: FieldValue.serverTimestamp(),
      });
    }
  });
  return { ok: true };
});
// A meal edit must never re-enable sharing, overwrite allergies or
// reinstate model consent from an old copy of the profile.
export const saveMenu = onCall(options, async (r) => {
  const id = uid(r);
  const { menu, original } = parse(
    z.object({ menu: menuSchema, original: menuSchema }).strict(),
    r.data,
  );
  await limit(id, "write", 20);
  const ref = db.doc("users/" + id);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data()?.profile;
    if (!current?.consent)
      throw new HttpsError("failed-precondition", "Save a profile first.");
    if (!menuMatches(current.menu, original))
      throw new HttpsError(
        "aborted",
        "Your saved menu changed. Reopen the planner to review it before saving.",
      );
    // Read the latest review and profile together so a concurrent change
    // invalidates the transaction before any automatic examples are saved.
    const reviews = await tx.get(
      ref.collection("assessments").orderBy("review.at", "desc").limit(1),
    );
    const plan = reviews.docs[0]?.data().review?.dietPlan;
    if (menuView(current, menu, plan).hidden.length)
      throw new HttpsError(
        "failed-precondition",
        "These examples no longer fit the current settings. Review the meal plan.",
      );
    tx.update(ref, {
      "profile.menu": menu,
      updatedAt: new Date().toISOString(),
    });
  });
  return { ok: true };
});
// Drafts may omit questions. Replacing the draft document also allows a user to discard
// all previous answers by saving an empty map.
export const saveDraft = onCall(options, async (r) => {
  const id = uid(r);
  await profile(id);
  const answers = parse(
    z
      .record(z.string(), z.number().int().min(0).max(2))
      .refine((a) =>
        Object.keys(a).every((k) => questionsFor(a).some((q) => q.id === k)),
      ),
    r.data,
  );
  await limit(id, "write", 20);
  await db.doc(`users/${id}/state/draft`).set({ answers });
  return { ok: true };
});
// Recompute from answers on the server and clear the draft in the same commit.
export const submitAssessment = onCall(options, async (r) => {
  const id = uid(r);
  await profile(id);
  await limit(id, "write", 20);
  const input = parse(answersSchema, r.data);
  const a = isBpi(input) ? assessBpi(input) : assess(input);
  const path = join(__dirname, "model.json");
  // The optional forest was trained on the legacy question order. BPI decisions always
  // use the shared count model.
  if (!isBpi(input) && existsSync(path)) {
    const prediction = predictForest(
      JSON.parse(readFileSync(path, "utf8")) as Forest,
      a.answers,
    );
    a.ml = { ...prediction, disagreement: a.dominant !== prediction.predicted };
    // Escalate disagreements and low forest scores without clearing an existing
    // review flag from the original questionnaire rule.
    a.needsReview =
      a.needsReview ||
      a.ml.disagreement ||
      Math.max(...Object.values(prediction.probabilities)) < 0.7;
    a.method = "Random Forest + questionnaire scoring";
  }
  // Commit the assessment and remove its draft atomically so a failed save remains
  // resumable.
  const batch = db.batch();
  batch.set(db.doc(`users/${id}/assessments/${a.id}`), a);
  batch.delete(db.doc(`users/${id}/state/draft`));
  await batch.commit();
  return a;
});
export const addCheckIn = onCall(options, async (r) => {
  const id = uid(r);
  await profile(id);
  await limit(id, "write", 20);
  const data = parse(
    z.object({
      sleep: z.number().int().min(1).max(5),
      energy: z.number().int().min(1).max(5),
      digestion: z.number().int().min(1).max(5),
      note: z.string().max(1000),
    }),
    r.data,
  );
  // Generate both identity and time here so client-supplied metadata cannot reorder
  // another entry.
  const doc = db.collection(`users/${id}/checkins`).doc();
  const entry = { ...data, id: doc.id, createdAt: new Date().toISOString() };
  await doc.set(entry);
  return entry;
});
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
export const listReferences = onCall(options, async (r) => {
  const id = uid(r);
  await limit(id, "library", 30);
  return approvedReferences();
});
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
// Limit reads to patients who named this practitioner and their ten newest assessments.
// Require an active server-verified clinic plan and filter profile.consent == true directly
// in the Firestore query (backed by firestore.indexes.json) so unconsented data is not read.
export const listPatients = onCall(options, async (r) => {
  role(r, "practitioner");
  await requireActiveClinicForPractitioner(db, uid(r));
  const users = await db
    .collection("users")
    .where("profile.practitionerId", "==", uid(r))
    .where("profile.consent", "==", true)
    .limit(100)
    .get();
  return Promise.all(
    users.docs
      .filter((d) => d.data().profile?.consent === true)
      .map(async (d) => ({
        uid: d.id,
        profile: d.data().profile,
        assessments: (
          await d.ref
            .collection("assessments")
            .orderBy("createdAt", "desc")
            .limit(10)
            .get()
        ).docs.map((a) => a.data()),
      })),
  );
});
// Recheck patient sharing inside the transaction so revocation conflicts with concurrent review.
export const reviewAssessment = onCall(options, async (r) => {
  role(r, "practitioner");
  const data = parse(
    z.object({
      patientId: z.string().regex(/^[\w-]+$/),
      assessmentId: z.string().regex(/^[\w-]+$/),
      note: z.string().trim().min(1).max(5000),
      status: z.enum(["Reviewed", "Follow-up needed"]),
      dietPlan: z.string().max(4000).optional(),
      routine: z.string().max(2000).optional(),
      therapyPlan: z.string().max(2000).optional(),
      followUpDay: z.string().refine(validDay).optional(),
      correctedLabel: z
        .enum([
          "Vata",
          "Pitta",
          "Kapha",
          "Vata-Pitta",
          "Vata-Kapha",
          "Pitta-Kapha",
          "Sama",
        ])
        .optional(),
    }),
    r.data,
  );
  const ref = db.doc(
    `users/${data.patientId}/assessments/${data.assessmentId}`,
  );
  await db.runTransaction(async (tx) => {
    // Re-check clinic membership and active plan inside the transaction so a concurrent
    // practitioner removal or plan expiration cannot race with writing a clinical review.
    await requireActiveClinicForPractitionerTx(tx, db, uid(r));
    const patient = await tx.get(db.doc(`users/${data.patientId}`));
    const assessment = await tx.get(ref);
    if (
      patient.data()?.profile?.practitionerId !== uid(r) ||
      patient.data()?.profile?.consent !== true
    )
      throw new HttpsError(
        "permission-denied",
        "Patient has not shared access.",
      );
    if (!assessment.exists)
      throw new HttpsError("not-found", "Assessment not found.");
    const review = {
      dietPlan: data.dietPlan || "",
      routine: data.routine || "",
      therapyPlan: data.therapyPlan || "",
      ...(data.status === "Follow-up needed" && data.followUpDay
        ? { followUpDay: data.followUpDay }
        : {}),
      note: data.note,
      status: data.status,
      reviewer: uid(r),
      at: new Date().toISOString(),
      ...(data.correctedLabel ? { correctedLabel: data.correctedLabel } : {}),
    };
    // Replace the current review and append its audit copy together. Preserve the
    // original model result even if the reviewer disagrees.
    tx.update(ref, { review });
    tx.set(db.collection(`users/${data.patientId}/audit`).doc(), {
      assessmentId: data.assessmentId,
      ...review,
    });
  });
  return { ok: true };
});
// Approval controls whether an entry is retrievable. Keep administrative writes separate
// from the public reference projection.
export const manageKnowledge = onCall(options, async (r) => {
  role(r, "admin");
  const item = parse(
    z.object({
      // Reserve corpus and bundled IDs so new entries cannot impersonate a citation.
      id: z
        .string()
        .regex(/^[\w-]+$/)
        .max(80)
        .refine((id) => !/^dcs/i.test(id) && !sources.some((s) => s.id === id)),
      title: z.string().min(1).max(200),
      url: z
        .string()
        .url()
        .refine((s) => s.startsWith("https://")),
      text: z.string().min(20).max(5000),
      approved: z.boolean(),
    }),
    r.data,
  );
  // Commit the reference edit and its audit entry in the same batch.
  const batch = db.batch();
  batch.set(db.doc(`knowledge/${item.id}`), item);
  batch.set(db.collection("knowledgeAudit").doc(), {
    ...item,
    by: uid(r),
    at: new Date().toISOString(),
  });
  await batch.commit();
  return { ok: true };
});
// Export only the caller's records and selected subcollections. Rate counters are
// operational state.
// Export stays available even after consent withdrawal and converts server timestamps
// in the immutable consents history into ISO strings.
export const exportData = onCall(options, async (r) => {
  const id = uid(r);
  const ref = db.doc(`users/${id}`);
  const result: Record<string, unknown> = {
    profile: (await ref.get()).data()?.profile || null,
  };
  for (const name of ["assessments", "checkins", "audit", "state", "consents"])
    result[name] = (await ref.collection(name).get()).docs.map((d) => {
      const data = d.data();
      if (
        name === "consents" &&
        data.recordedAt &&
        typeof data.recordedAt.toDate === "function"
      )
        return {
          id: d.id,
          ...data,
          recordedAt: data.recordedAt.toDate().toISOString(),
        };
      return { id: d.id, ...data };
    });
  return result;
});
// Require a recent sign-in for permanent deletion. Block active clinic admins first
// (handled atomically in handleClinicOnAccountDelete) and clear nested user data before
// removing the Auth account.
export const deleteAccount = onCall(options, async (r) => {
  const id = uid(r);
  if (Date.now() / 1000 - Number(r.auth?.token.auth_time) > 300)
    throw new HttpsError(
      "failed-precondition",
      "Sign out and sign in again before deleting your account.",
    );
  await handleClinicOnAccountDelete(db, id);
  await db.recursiveDelete(db.doc(`users/${id}`));
  await getAuth().deleteUser(id);
  return { ok: true };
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
