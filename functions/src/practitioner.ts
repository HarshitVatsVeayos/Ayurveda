// Practitioner worklist (with optional cursor pagination), clinical reviews, and knowledge callables.
import type { Firestore } from "firebase-admin/firestore";
import { onCall, HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { z } from "zod";
import { sources } from "../../shared/domain";
import { validDay } from "../../shared/followup";
import {
  requireActiveClinicForPractitioner,
  requireActiveClinicForPractitionerTx,
} from "./clinic";

const listPatientsSchema = z
  .object({
    paginated: z.boolean().optional(),
    cursor: z.string().regex(/^[\w-]{1,128}$/).optional(),
    pageSize: z.number().int().min(1).max(50).optional(),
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
  role: (r: CallableRequest, wanted: string) => void;
  parse: <T>(schema: z.ZodType<T>, value: unknown) => T;
  limit: (id: string, bucket: string, max: number) => Promise<void>;
  approvedReferences: () => Promise<(typeof sources)[number][]>;
};

export function createPractitionerHandlers({
  db,
  options,
  uid,
  role,
  parse,
  limit,
  approvedReferences,
}: Deps) {
  const listReferences = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "library", 30);
    return approvedReferences();
  });

  // Limit reads to patients who accepted an invite from this practitioner and their ten
  // newest assessments. Filter profile.consent == true in the Firestore query (backed by
  // firestore.indexes.json). Supports optional cursor pagination via { paginated: true }.
  const listPatients = onCall(options, async (r) => {
    role(r, "practitioner");
    await requireActiveClinicForPractitioner(db, uid(r));
    const opts = parse(listPatientsSchema, r.data);
    const baseQuery = db
      .collection("users")
      .where("profile.practitionerId", "==", uid(r))
      .where("profile.consent", "==", true);

    if (opts?.paginated) {
      const pageSize = opts.pageSize ?? 20;
      let paged = baseQuery.orderBy("__name__");
      if (opts.cursor) {
        const cursorSnap = await db.doc(`users/${opts.cursor}`).get();
        if (cursorSnap.exists) paged = paged.startAfter(cursorSnap);
      }
      const snap = await paged.limit(pageSize + 1).get();
      const hasMore = snap.docs.length > pageSize;
      const docs = snap.docs
        .slice(0, pageSize)
        .filter((d) => d.data().profile?.consent === true);
      const patients = await Promise.all(
        docs.map(async (d) => ({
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
      return {
        patients,
        nextCursor: hasMore && docs.length ? docs[docs.length - 1].id : null,
      };
    }

    const users = await baseQuery.limit(100).get();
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

  // Recheck clinic membership, active plan, and patient sharing inside the transaction so
  // revocation conflicts safely with concurrent clinical reviews.
  const reviewAssessment = onCall(options, async (r) => {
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
  const manageKnowledge = onCall(options, async (r) => {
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

  return {
    listReferences,
    listPatients,
    reviewAssessment,
    manageKnowledge,
  };
}
