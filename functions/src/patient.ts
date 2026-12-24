// Patient account, profile, consent, assessment, meal plan, journal, export, and deletion callables.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { onCall, HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { z } from "zod";
import { assessBpi, isBpi, questionsFor } from "../../shared/bpi";
import {
  CONSENT_NOTICES,
  CONSENT_PURPOSES,
  consentTransitions,
  type ConsentPurpose,
} from "../../shared/consent";
import { assess } from "../../shared/domain";
import { predictForest, type Forest } from "../../shared/forest";
import { menuMatches, menuView } from "../../shared/menu";
import { handleClinicOnAccountDelete } from "./clinic";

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

const exportSchema = z
  .object({
    collection: z
      .enum(["assessments", "checkins", "audit", "state", "consents"])
      .optional(),
    cursor: z.string().regex(/^[\w-]{1,128}$/).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  })
  .optional();

type Deps = {
  db: Firestore;
  options: {
    region: string;
    enforceAppCheck: boolean;
    maxInstances: number;
  };
  uid: (r: CallableRequest) => string;
  parse: <T>(schema: z.ZodType<T>, value: unknown) => T;
  limit: (id: string, bucket: string, max: number) => Promise<void>;
  profile: (id: string) => Promise<FirebaseFirestore.DocumentData>;
};

function serializeSubdoc(
  name: string,
  d: FirebaseFirestore.QueryDocumentSnapshot,
) {
  const data = d.data();
  if (
    name === "consents" &&
    data.recordedAt &&
    typeof data.recordedAt.toDate === "function"
  ) {
    return {
      id: d.id,
      ...data,
      recordedAt: data.recordedAt.toDate().toISOString(),
    };
  }
  return { id: d.id, ...data };
}

export function createPatientHandlers({
  db,
  options,
  uid,
  parse,
  limit,
  profile,
}: Deps) {
  // Merge the validated fields to preserve nested data owned by other operations.
  // Record each consent grant or withdrawal atomically in an append-only subcollection.
  const saveProfile = onCall(options, async (r) => {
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
  const withdrawConsent = onCall(options, async (r) => {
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
  const saveMenu = onCall(options, async (r) => {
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
  const saveDraft = onCall(options, async (r) => {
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
  const submitAssessment = onCall(options, async (r) => {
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

  const addCheckIn = onCall(options, async (r) => {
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

  // Export only the caller's records and selected subcollections. Supports optional paginated
  // collection export when { collection, cursor, pageSize } is supplied.
  const exportData = onCall(options, async (r) => {
    const id = uid(r);
    const queryOpts = parse(exportSchema, r.data);
    const ref = db.doc(`users/${id}`);
    if (queryOpts?.collection) {
      const pageSize = queryOpts.pageSize ?? 50;
      let q = ref.collection(queryOpts.collection).orderBy("__name__");
      if (queryOpts.cursor) {
        const cursorSnap = await ref
          .collection(queryOpts.collection)
          .doc(queryOpts.cursor)
          .get();
        if (cursorSnap.exists) q = q.startAfter(cursorSnap);
      }
      const snap = await q.limit(pageSize + 1).get();
      const hasMore = snap.docs.length > pageSize;
      const docs = snap.docs.slice(0, pageSize);
      return {
        collection: queryOpts.collection,
        items: docs.map((d) => serializeSubdoc(queryOpts.collection!, d)),
        nextCursor: hasMore && docs.length ? docs[docs.length - 1].id : null,
      };
    }

    const result: Record<string, unknown> = {
      profile: (await ref.get()).data()?.profile || null,
    };
    for (const name of ["assessments", "checkins", "audit", "state", "consents"]) {
      result[name] = (await ref.collection(name).get()).docs.map((d) =>
        serializeSubdoc(name, d),
      );
    }
    return result;
  });

  // Require a recent sign-in for permanent deletion. Block active clinic admins first
  // and clear nested user data before removing the Auth account.
  const deleteAccount = onCall(options, async (r) => {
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

  return {
    saveProfile,
    withdrawConsent,
    saveMenu,
    saveDraft,
    submitAssessment,
    addCheckIn,
    exportData,
    deleteAccount,
  };
}
