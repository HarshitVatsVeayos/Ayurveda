// Patient-Practitioner invitation callables (Option A active; Option B preserved in comments).
//
// Why invitations exist:
// Previously, any patient who knew a practitioner's UID could unilaterally attach that
// practitionerId in saveProfile. Requiring a practitioner-issued invite code prevents
// unsolicited linking while preserving DPDPA consent logging and one-click withdrawal.
//
// Data model (server-only via firestore.rules):
// - patientInvites/{code}: { practitionerId, clinicId, status, createdAt, expiresAt, usedBy, usedAt }
//
// Option A flow (active):
// 1. Active clinic practitioner calls createPatientInvite -> generates a single-use code (7d TTL).
// 2. Patient saves profile with storage consent, then calls acceptPatientInvite({ code }).
// 3. Server atomically verifies active clinic membership, links profile.practitionerId, logs
//    DPDPA "practitioner_sharing" ("granted") consent, and marks the invite "accepted".
// 4. saveProfile blocks setting any new non-empty practitionerId directly, while still allowing
//    patients to clear it or withdraw sharing in one click via withdrawConsent.
import { randomBytes } from "node:crypto";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { z } from "zod";
import { CONSENT_NOTICES } from "../../shared/consent";
import {
  requireActiveClinicForPractitioner,
  requireActiveClinicForPractitionerTx,
} from "./clinic";

const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVITE_CODE_LENGTH = 10;
const INVITE_TTL_MS = 7 * 86_400_000;

const inviteCodeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .refine((s) => /^[A-Z0-9]{6,32}$/.test(s), "Invalid invite code."),
  })
  .strict();

type Deps = {
  options: {
    region: string;
    enforceAppCheck: boolean;
    maxInstances: number;
  };
  uid: (r: CallableRequest) => string;
  role: (r: CallableRequest, wanted: string) => void;
  parse: <T>(schema: z.ZodType<T>, value: unknown) => T;
  limit: (id: string, bucket: string, max: number) => Promise<void>;
};

function generateInviteCode() {
  const bytes = randomBytes(INVITE_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    code += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return code;
}

export function createInviteHandlers({ options, uid, role, parse, limit }: Deps) {
  // Practitioner in an active clinic creates a single-use, 7-day patient invite code.
  const createPatientInvite = onCall(options, async (r) => {
    role(r, "practitioner");
    const id = uid(r);
    await limit(id, "write", 20);
    const db = getFirestore();
    const { clinicId } = await requireActiveClinicForPractitioner(db, id);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + INVITE_TTL_MS).toISOString();

    for (let attempt = 0; attempt < 3; attempt++) {
      const code = generateInviteCode();
      try {
        await db.doc(`patientInvites/${code}`).create({
          practitionerId: id,
          clinicId,
          status: "pending",
          createdAt,
          expiresAt,
          usedBy: null,
          usedAt: null,
        });
        return { code, expiresAt };
      } catch (err) {
        if (attempt === 2) throw err;
      }
    }
    throw new HttpsError("internal", "Unable to generate invite code.");
  });

  // Patient redeems an unused invite code to link their profile and record DPDPA consent.
  const acceptPatientInvite = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "write", 20);
    const { code } = parse(inviteCodeSchema, r.data);
    const db = getFirestore();
    const inviteRef = db.doc(`patientInvites/${code}`);
    const userRef = db.doc(`users/${id}`);

    const practitionerId = await db.runTransaction(async (tx) => {
      const inviteSnap = await tx.get(inviteRef);
      const invite = inviteSnap.data();
      if (!inviteSnap.exists || !invite || invite.status !== "pending") {
        logger.warn("patient_invite_rejected", { reason: "invalid_or_used" });
        throw new HttpsError(
          "failed-precondition",
          "Invite code is invalid or has already been used.",
        );
      }
      const expiresMs = Date.parse(String(invite.expiresAt ?? ""));
      if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
        logger.warn("patient_invite_rejected", { reason: "expired" });
        throw new HttpsError("failed-precondition", "Invite code has expired.");
      }

      const targetPractitionerId = String(invite.practitionerId ?? "");
      if (!targetPractitionerId || targetPractitionerId === id)
        throw new HttpsError(
          "invalid-argument",
          "Cannot accept an invite for your own account.",
        );

      // Re-check inside the transaction that the issuing practitioner still belongs
      // to an active clinic plan so removed practitioners cannot gain new patients.
      await requireActiveClinicForPractitionerTx(tx, db, targetPractitionerId);

      const userSnap = await tx.get(userRef);
      const prev = userSnap.data()?.profile;
      if (!prev?.consent)
        throw new HttpsError(
          "failed-precondition",
          "Save your profile and consent first.",
        );

      const prevPractitionerId =
        typeof prev.practitionerId === "string" ? prev.practitionerId : "";
      const nowIso = new Date().toISOString();

      tx.update(userRef, {
        "profile.practitionerId": targetPractitionerId,
        updatedAt: nowIso,
      });
      tx.update(inviteRef, {
        status: "accepted",
        usedBy: id,
        usedAt: nowIso,
      });

      // Record immutable DPDPA consent transitions atomically with linking.
      if (prevPractitionerId && prevPractitionerId !== targetPractitionerId) {
        tx.create(userRef.collection("consents").doc(), {
          purpose: "practitioner_sharing",
          action: "withdrawn",
          noticeVersion: CONSENT_NOTICES.practitioner_sharing.version,
          recordedAt: FieldValue.serverTimestamp(),
        });
      }
      if (prevPractitionerId !== targetPractitionerId) {
        tx.create(userRef.collection("consents").doc(), {
          purpose: "practitioner_sharing",
          action: "granted",
          noticeVersion: CONSENT_NOTICES.practitioner_sharing.version,
          recordedAt: FieldValue.serverTimestamp(),
        });
      }
      return targetPractitionerId;
    });

    return { ok: true, practitionerId };
  });

  // Practitioner cancels an unaccepted invite code so it can no longer be redeemed.
  const revokePatientInvite = onCall(options, async (r) => {
    role(r, "practitioner");
    const id = uid(r);
    await limit(id, "write", 20);
    const { code } = parse(inviteCodeSchema, r.data);
    const db = getFirestore();
    const inviteRef = db.doc(`patientInvites/${code}`);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(inviteRef);
      const data = snap.data();
      if (!snap.exists || !data)
        throw new HttpsError("not-found", "Invite code not found.");
      if (data.practitionerId !== id)
        throw new HttpsError(
          "permission-denied",
          "Only the issuing practitioner can revoke this invite.",
        );
      if (data.status === "pending") {
        tx.update(inviteRef, {
          status: "revoked",
          revokedAt: new Date().toISOString(),
        });
      }
    });

    return { ok: true };
  });

  return {
    createPatientInvite,
    acceptPatientInvite,
    revokePatientInvite,
  };
}

/*
 * OPTION B (Alternative two-way request -> practitioner approval flow — commented out).
 * Use this if Abhinav prefers patients to initiate requests using a practitioner's ID/email
 * and practitioners to approve or decline them before access is granted.
 *
 * Data model (server-only via firestore.rules):
 * - patientRequests/{patientUid_practitionerUid}:
 *     { patientUid, practitionerId, status: "pending" | "approved" | "declined", createdAt, decidedAt }
 *
 * export function createOptionBRequestHandlers({ options, uid, role, parse, limit }: Deps) {
 *   const requestSchema = z.object({ practitionerId: z.string().regex(/^[\w-]{1,128}$/) }).strict();
 *   const decisionSchema = z.object({
 *     patientUid: z.string().regex(/^[\w-]{1,128}$/),
 *     decision: z.enum(["approved", "declined"]),
 *   }).strict();
 *
 *   // 1. Patient requests sharing; practitioners see only approved links in listPatients.
 *   const requestPractitionerShare = onCall(options, async (r) => {
 *     const id = uid(r);
 *     await limit(id, "write", 20);
 *     const { practitionerId } = parse(requestSchema, r.data);
 *     if (practitionerId === id) throw new HttpsError("invalid-argument", "Cannot request self.");
 *     const db = getFirestore();
 *     await requireActiveClinicForPractitioner(db, practitionerId);
 *     const userSnap = await db.doc(`users/${id}`).get();
 *     if (!userSnap.data()?.profile?.consent)
 *       throw new HttpsError("failed-precondition", "Save your profile and consent first.");
 *     const reqId = `${id}_${practitionerId}`;
 *     await db.doc(`patientRequests/${reqId}`).set({
 *       patientUid: id,
 *       practitionerId,
 *       status: "pending",
 *       createdAt: new Date().toISOString(),
 *       decidedAt: null,
 *     });
 *     return { ok: true, requestId: reqId };
 *   });
 *
 *   // 2. Practitioner approves or declines; approval sets profile.practitionerId + DPDPA consent event.
 *   const respondToShareRequest = onCall(options, async (r) => {
 *     role(r, "practitioner");
 *     const id = uid(r);
 *     await limit(id, "write", 20);
 *     const { patientUid, decision } = parse(decisionSchema, r.data);
 *     const db = getFirestore();
 *     const reqRef = db.doc(`patientRequests/${patientUid}_${id}`);
 *     const userRef = db.doc(`users/${patientUid}`);
 *     await db.runTransaction(async (tx) => {
 *       await requireActiveClinicForPractitionerTx(tx, db, id);
 *       const reqSnap = await tx.get(reqRef);
 *       if (!reqSnap.exists || reqSnap.data()?.status !== "pending")
 *         throw new HttpsError("failed-precondition", "Request not found or already handled.");
 *       const prev = (await tx.get(userRef)).data()?.profile;
 *       if (decision === "approved" && prev?.consent !== true)
 *         throw new HttpsError("failed-precondition", "Patient storage consent is not active.");
 *       tx.update(reqRef, { status: decision, decidedAt: new Date().toISOString() });
 *       if (decision === "approved") {
 *         tx.update(userRef, { "profile.practitionerId": id, updatedAt: new Date().toISOString() });
 *         tx.create(userRef.collection("consents").doc(), {
 *           purpose: "practitioner_sharing",
 *           action: "granted",
 *           noticeVersion: CONSENT_NOTICES.practitioner_sharing.version,
 *           recordedAt: FieldValue.serverTimestamp(),
 *         });
 *       }
 *     });
 *     return { ok: true };
 *   });
 *   return { requestPractitionerShare, respondToShareRequest };
 * }
 */
