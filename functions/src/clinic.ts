// Server-only clinic SaaS billing, membership, and Razorpay webhook handlers.
//
// Data model (all denied to direct client reads/writes in firestore.rules):
// - clinics/{clinicId}: clinic name, adminUid, planStatus ("active"|"inactive"), validUntil, createdAt
// - members/{uid}: maps one user UID to { clinicId, role: "clinic_admin" | "practitioner" }
// - payments/{orderId}: Razorpay order/payment audit state (clinicId, amountPaise, currency, status)
//
// Payment flow order:
// 1. Clinic admin creates a clinic (createClinic) and receives clinic_admin + practitioner access.
// 2. Admin starts checkout (createClinicOrder) -> server creates Razorpay order + payments/{orderId}.
// 3. Browser completes Razorpay Checkout -> server verifies HMAC + Razorpay capture status (verifyClinicPayment).
// 4. Razorpay also delivers payment.captured to razorpayWebhook as an independent confirmation path.
// 5. Both paths call activateClinicPlan() transactionally so repeated confirmations never double-extend.
//
// BEFORE GOING LIVE:
// 1. Switch REQUIRED_RAZORPAY_KEY_PREFIX in clinic-helpers.ts from "rzp_test_" to "rzp_live_".
// 2. Confirm CLINIC_PLAN_AMOUNT_PAISE / CLINIC_PLAN_CURRENCY in clinic-helpers.ts.
// 3. Point Razorpay's webhook to https://<region>-<project-id>.cloudfunctions.net/razorpayWebhook.
import { getAuth } from "firebase-admin/auth";
import {
  getFirestore,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  onCall,
  onRequest,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { defineSecret } from "firebase-functions/params";
import { z } from "zod";
import {
  assertAllowedRazorpayKey,
  CLINIC_PLAN_AMOUNT_PAISE,
  CLINIC_PLAN_CURRENCY,
  extendValidUntil,
  isClinicPlanActive,
  MAX_PRACTITIONERS,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from "./clinic-helpers";

// Kept in Firebase Secret Manager (or functions/.secret.local during local emulation) so
// billing credentials never ship to the browser or enter source control.
const razorpayKeyId = defineSecret("RAZORPAY_KEY_ID");
const razorpayKeySecret = defineSecret("RAZORPAY_KEY_SECRET");
const razorpayWebhookSecret = defineSecret("RAZORPAY_WEBHOOK_SECRET");

export type ClinicRole = "clinic_admin" | "practitioner";

type Deps = {
  options: {
    region: string;
    enforceAppCheck: boolean;
    maxInstances: number;
  };
  uid: (r: CallableRequest) => string;
  parse: <T>(schema: z.ZodType<T>, value: unknown) => T;
  limit: (id: string, bucket: string, max: number) => Promise<void>;
};

const clinicNameSchema = z.object({
  name: z.string().trim().min(2).max(100),
}).strict();

const verifySchema = z.object({
  orderId: z.string().regex(/^order_[A-Za-z0-9]{1,58}$/),
  paymentId: z.string().regex(/^pay_[A-Za-z0-9]{1,58}$/),
  signature: z.string().regex(/^[0-9a-f]{1,128}$/i),
}).strict();

const overviewSchema = z
  .object({
    paymentsCursor: z.string().regex(/^order_[A-Za-z0-9_]{1,58}$/).optional(),
    paymentsLimit: z.number().int().min(1).max(50).optional(),
  })
  .optional();

const memberSchema = z.object({
  action: z.enum(["add", "remove"]),
  uid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
}).strict();

// Reject disallowed key modes (live keys in test mode, or test keys once switched to
// live) on the server before calling Razorpay or handing a key ID to Checkout.
function readTestKeyId() {
  const keyId = razorpayKeyId.value();
  try {
    assertAllowedRazorpayKey(keyId);
  } catch {
    logger.error("razorpay_config_invalid", { reason: "disallowed_key_mode" });
    throw new HttpsError("failed-precondition", "Payment configuration unavailable.");
  }
  return keyId;
}

function readKeySecret() {
  const secret = razorpayKeySecret.value();
  if (!secret) {
    logger.error("razorpay_config_invalid", { reason: "missing_key_secret" });
    throw new HttpsError("failed-precondition", "Payment configuration unavailable.");
  }
  return secret;
}

// Merge instead of replacing customClaims so existing claims (such as admin) are preserved
// when granting or revoking practitioner access.
async function mergePractitionerClaim(targetUid: string, enabled: boolean) {
  const auth = getAuth();
  const user = await auth.getUser(targetUid);
  await auth.setCustomUserClaims(targetUid, {
    ...(user.customClaims ?? {}),
    practitioner: enabled,
  });
}

// Enforce clinic membership and active plan on the server: never trust UI state or
// cached Auth claims alone because plans expire and practitioners can be removed anytime.
function verifyMemberAndClinic(
  member: FirebaseFirestore.DocumentData | undefined,
  clinic: FirebaseFirestore.DocumentData | undefined,
) {
  if (
    !member ||
    (member.role !== "clinic_admin" && member.role !== "practitioner") ||
    typeof member.clinicId !== "string" ||
    !member.clinicId
  )
    throw new HttpsError(
      "permission-denied",
      "A clinic practitioner membership is required.",
    );
  if (!isClinicPlanActive(clinic))
    throw new HttpsError(
      "failed-precondition",
      "An active clinic plan is required.",
    );
  return { clinicId: member.clinicId, role: member.role as ClinicRole };
}

// Verify clinic membership and active plan directly from Firestore so removed
// practitioners lose access immediately without waiting for token expiry.
export async function requireActiveClinicForPractitioner(
  db: Firestore,
  practitionerUid: string,
) {
  const member = (await db.doc(`members/${practitionerUid}`).get()).data();
  const clinic =
    typeof member?.clinicId === "string" && member.clinicId
      ? (await db.doc(`clinics/${member.clinicId}`).get()).data()
      : undefined;
  return verifyMemberAndClinic(member, clinic);
}

// Transactional variant for write operations so membership/plan checks cannot race
// with concurrent removal or expiry.
export async function requireActiveClinicForPractitionerTx(
  tx: Transaction,
  db: Firestore,
  practitionerUid: string,
) {
  const member = (
    await tx.get(db.doc(`members/${practitionerUid}`))
  ).data();
  const clinic =
    typeof member?.clinicId === "string" && member.clinicId
      ? (await tx.get(db.doc(`clinics/${member.clinicId}`))).data()
      : undefined;
  return verifyMemberAndClinic(member, clinic);
}

// Activate or extend a clinic plan atomically and idempotently (repeat-safe).
// Both verifyClinicPayment and razorpayWebhook call this helper, and webhooks can be
// delivered more than once, so checking payment.status === "paid" inside the transaction
// ensures one paid order never adds 365 days twice.
export async function activateClinicPlan(
  db: Firestore,
  orderId: string,
  paymentId: string,
  expectedAmount?: number,
  expectedCurrency?: string,
  reconcileClinicId?: string,
) {
  const paymentRef = db.doc(`payments/${orderId}`);
  return db.runTransaction(async (tx) => {
    const paymentSnap = await tx.get(paymentRef);
    const payment = paymentSnap.data();
    // If the original payments/{orderId} write was lost after Razorpay created the order,
    // allow webhook reconciliation to locate the clinic via the verified order's notes.clinicId.
    const clinicId = paymentSnap.exists && payment
      ? String(payment.clinicId)
      : reconcileClinicId;
    if (!clinicId)
      return { outcome: "not_found" as const, validUntil: "" };

    const clinicRef = db.doc(`clinics/${clinicId}`);
    const clinicSnap = await tx.get(clinicRef);
    const clinic = clinicSnap.data();
    if (!clinicSnap.exists || !clinic)
      return { outcome: "not_found" as const, validUntil: "" };

    // Return early if already processed so duplicate Checkout or webhook calls are safe no-ops.
    if (paymentSnap.exists && payment?.status === "paid")
      return {
        outcome: "already_paid" as const,
        validUntil: String(clinic.validUntil ?? ""),
      };

    // Re-check exact plan amount and currency inside the transaction so tampered or
    // mismatched orders can never activate a clinic.
    if (
      (paymentSnap.exists &&
        (payment?.amountPaise !== CLINIC_PLAN_AMOUNT_PAISE ||
          payment?.currency !== CLINIC_PLAN_CURRENCY)) ||
      (expectedAmount !== undefined && expectedAmount !== CLINIC_PLAN_AMOUNT_PAISE) ||
      (expectedCurrency !== undefined && expectedCurrency !== CLINIC_PLAN_CURRENCY)
    )
      return { outcome: "mismatch" as const, validUntil: "" };

    const nextValidUntil = extendValidUntil(clinic.planStatus, clinic.validUntil);
    if (paymentSnap.exists) {
      tx.update(paymentRef, { status: "paid", paymentId });
    } else {
      tx.create(paymentRef, {
        clinicId,
        amountPaise: CLINIC_PLAN_AMOUNT_PAISE,
        currency: CLINIC_PLAN_CURRENCY,
        status: "paid",
        paymentId,
        createdAt: new Date().toISOString(),
      });
    }
    tx.update(clinicRef, { planStatus: "active", validUntil: nextValidUntil });
    return { outcome: "activated" as const, validUntil: nextValidUntil };
  });
}

// Block account deletion for an active clinic admin; clean up practitioner membership
// so deleted practitioners do not permanently consume a clinic seat.
export async function handleClinicOnAccountDelete(
  db: Firestore,
  callerUid: string,
) {
  const memberRef = db.doc(`members/${callerUid}`);
  await db.runTransaction(async (tx) => {
    const memberSnap = await tx.get(memberRef);
    const member = memberSnap.data();
    if (!memberSnap.exists || !member) return;
    if (member.role === "clinic_admin" && typeof member.clinicId === "string") {
      const clinic = (await tx.get(db.doc(`clinics/${member.clinicId}`))).data();
      if (isClinicPlanActive(clinic))
        throw new HttpsError(
          "failed-precondition",
          "Cannot delete account while administering an active clinic.",
        );
    }
    tx.delete(memberRef);
  });
}

export function createClinicHandlers({ options, uid, parse, limit }: Deps) {
  const createClinic = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "write", 20);
    const { name } = parse(clinicNameSchema, r.data);
    const db = getFirestore();
    const user = await getAuth().getUser(id);
    const createdAt = new Date().toISOString();
    const clinicRef = db.collection("clinics").doc();
    const memberRef = db.doc(`members/${id}`);
    const existingClinic = await db.runTransaction(async (tx) => {
      const existingSnap = await tx.get(memberRef);
      const existing = existingSnap.data();
      // Recover cleanly if a previous attempt wrote Firestore docs but failed while
      // setting the practitioner Auth claim, so retrying does not orphan the clinic.
      if (existingSnap.exists) {
        if (
          existing?.role === "clinic_admin" &&
          typeof existing.clinicId === "string" &&
          user.customClaims?.practitioner !== true
        ) {
          const clinic = (
            await tx.get(db.doc(`clinics/${existing.clinicId}`))
          ).data();
          if (clinic && clinic.adminUid === id) {
            return {
              clinicId: existing.clinicId,
              name: String(clinic.name),
              adminUid: id,
              planStatus: String(clinic.planStatus),
              validUntil: String(clinic.validUntil ?? ""),
              createdAt: String(clinic.createdAt ?? ""),
            };
          }
        }
        throw new HttpsError(
          "failed-precondition",
          "Account already belongs to a clinic.",
        );
      }
      tx.create(clinicRef, {
        name,
        adminUid: id,
        planStatus: "inactive",
        validUntil: "",
        createdAt,
      });
      tx.create(memberRef, {
        clinicId: clinicRef.id,
        role: "clinic_admin",
      });
      return null;
    });
    // Grant the admin practitioner access as well so a solo practitioner/admin can
    // review patients and use the AI companion once the clinic plan is active.
    await mergePractitionerClaim(id, true);
    return (
      existingClinic ?? {
        clinicId: clinicRef.id,
        name,
        adminUid: id,
        planStatus: "inactive",
        validUntil: "",
        createdAt,
      }
    );
  });

  const getClinicOverview = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "clinic", 30);
    const opts = parse(overviewSchema, r.data);
    const paymentsLimit = opts?.paymentsLimit ?? 20;
    const db = getFirestore();
    const member = (await db.doc(`members/${id}`).get()).data();
    if (!member || typeof member.clinicId !== "string")
      return { clinic: null };
    const clinicSnap = await db.doc(`clinics/${member.clinicId}`).get();
    const clinic = clinicSnap.data();
    if (!clinicSnap.exists || !clinic) return { clinic: null };

    const summary = {
      id: clinicSnap.id,
      name: String(clinic.name),
      planStatus: String(clinic.planStatus),
      validUntil: String(clinic.validUntil ?? ""),
      createdAt: String(clinic.createdAt ?? ""),
    };
    if (member.role !== "clinic_admin")
      return { clinic: summary, role: member.role };

    const [membersSnap, paymentsSnap] = await Promise.all([
      // Clinic members are capped at 1 admin + MAX_PRACTITIONERS (10) = 11 documents max.
      db.collection("members").where("clinicId", "==", member.clinicId).get(),
      db
        .collection("payments")
        .where("clinicId", "==", member.clinicId)
        .limit(100)
        .get(),
    ]);
    // Expose only uid and role for clinic members; never query or return emails.
    const members = membersSnap.docs.map((d) => ({
      uid: d.id,
      role: String(d.data().role),
    }));
    const sortedPayments = paymentsSnap.docs
      .map((d) => {
        const p = d.data();
        return {
          orderId: d.id,
          amountPaise: Number(p.amountPaise),
          currency: String(p.currency),
          status: String(p.status),
          paymentId: p.paymentId ? String(p.paymentId) : null,
          createdAt: String(p.createdAt),
        };
      })
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          b.orderId.localeCompare(a.orderId),
      );
    const cursorIndex = opts?.paymentsCursor
      ? sortedPayments.findIndex((p) => p.orderId === opts.paymentsCursor)
      : -1;
    const startIndex = cursorIndex >= 0 ? cursorIndex + 1 : 0;
    const pageSlice = sortedPayments.slice(
      startIndex,
      startIndex + paymentsLimit + 1,
    );
    const hasMorePayments = pageSlice.length > paymentsLimit;
    const payments = pageSlice.slice(0, paymentsLimit);
    const paymentsNextCursor =
      hasMorePayments && payments.length
        ? payments[payments.length - 1].orderId
        : null;
    return {
      clinic: summary,
      role: "clinic_admin",
      members,
      payments,
      paymentsNextCursor,
    };
  });

  const createClinicOrder = onCall(
    { ...options, secrets: [razorpayKeyId, razorpayKeySecret] },
    async (r) => {
      const id = uid(r);
      await limit(id, "billing", 10);
      const db = getFirestore();
      const member = (await db.doc(`members/${id}`).get()).data();
      if (!member || member.role !== "clinic_admin" || !member.clinicId)
        throw new HttpsError(
          "permission-denied",
          "Clinic admin access is required.",
        );
      const clinicSnap = await db.doc(`clinics/${member.clinicId}`).get();
      const clinic = clinicSnap.data();
      if (!clinicSnap.exists || !clinic || clinic.adminUid !== id)
        throw new HttpsError(
          "permission-denied",
          "Clinic admin access is required.",
        );

      const keyId = readTestKeyId();
      const keySecret = readKeySecret();
      // Authoritative amount and currency live only on the server so clients cannot forge a
      // cheaper Razorpay order. notes.clinicId links the order back for webhook reconciliation.
      const response = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          Authorization:
            "Basic " + Buffer.from(keyId + ":" + keySecret).toString("base64"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount: CLINIC_PLAN_AMOUNT_PAISE,
          currency: CLINIC_PLAN_CURRENCY,
          receipt: `clinic_${member.clinicId}`.slice(0, 40),
          notes: { clinicId: member.clinicId },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        logger.error("razorpay_order_create_failed", {
          clinicId: String(member.clinicId),
          status: response.status,
        });
        throw new HttpsError("unavailable", "Unable to create payment order.");
      }
      const created = (await response.json()) as { id?: unknown };
      if (typeof created?.id !== "string" || !/^order_[A-Za-z0-9]+$/.test(created.id)) {
        logger.error("razorpay_order_invalid_response", {
          clinicId: String(member.clinicId),
        });
        throw new HttpsError("unavailable", "Unable to create payment order.");
      }

      const orderId = created.id;
      const createdAt = new Date().toISOString();
      await db.doc(`payments/${orderId}`).create({
        clinicId: member.clinicId,
        amountPaise: CLINIC_PLAN_AMOUNT_PAISE,
        currency: CLINIC_PLAN_CURRENCY,
        status: "created",
        paymentId: null,
        createdAt,
      });
      return {
        orderId,
        amountPaise: CLINIC_PLAN_AMOUNT_PAISE,
        currency: CLINIC_PLAN_CURRENCY,
        keyId,
        clinicName: String(clinic.name),
      };
    },
  );

  const verifyClinicPayment = onCall(
    { ...options, secrets: [razorpayKeyId, razorpayKeySecret] },
    async (r) => {
      const id = uid(r);
      await limit(id, "billing", 10);
      const { orderId, paymentId, signature } = parse(verifySchema, r.data);
      const db = getFirestore();
      const member = (await db.doc(`members/${id}`).get()).data();
      if (!member || member.role !== "clinic_admin" || !member.clinicId)
        throw new HttpsError(
          "permission-denied",
          "Clinic admin access is required.",
        );
      const payment = (await db.doc(`payments/${orderId}`).get()).data();
      if (!payment)
        throw new HttpsError("not-found", "Payment order not found.");
      if (payment.clinicId !== member.clinicId)
        throw new HttpsError(
          "permission-denied",
          "Order belongs to a different clinic.",
        );

      // Verify both the Razorpay Checkout HMAC signature AND the live payment state fetched
      // from Razorpay's API: a forged callback or an authorized-but-uncaptured payment must
      // never activate the clinic plan.
      const keyId = readTestKeyId();
      const keySecret = readKeySecret();
      if (
        !verifyRazorpayPaymentSignature(orderId, paymentId, signature, keySecret)
      ) {
        logger.warn("razorpay_verify_signature_invalid", {
          clinicId: String(member.clinicId),
          orderId,
        });
        throw new HttpsError(
          "permission-denied",
          "Payment verification failed.",
        );
      }

      // Confirm directly with Razorpay that this payment is captured for this exact order,
      // amount, and currency before activating.
      const paymentResp = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
        {
          method: "GET",
          headers: {
            Authorization:
              "Basic " + Buffer.from(keyId + ":" + keySecret).toString("base64"),
          },
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!paymentResp.ok) {
        logger.error("razorpay_payment_fetch_failed", {
          clinicId: String(member.clinicId),
          orderId,
          status: paymentResp.status,
        });
        throw new HttpsError("unavailable", "Unable to verify payment status.");
      }
      const rzpPayment = (await paymentResp.json()) as {
        id?: unknown;
        order_id?: unknown;
        status?: unknown;
        amount?: unknown;
        currency?: unknown;
      };
      if (
        rzpPayment?.id !== paymentId ||
        rzpPayment?.order_id !== orderId ||
        rzpPayment?.status !== "captured" ||
        rzpPayment?.amount !== CLINIC_PLAN_AMOUNT_PAISE ||
        rzpPayment?.currency !== CLINIC_PLAN_CURRENCY
      ) {
        logger.warn("razorpay_payment_not_captured", {
          clinicId: String(member.clinicId),
          orderId,
          paymentStatus:
            typeof rzpPayment?.status === "string" ? rzpPayment.status : "unknown",
        });
        throw new HttpsError(
          "failed-precondition",
          "Payment has not been captured.",
        );
      }

      const activation = await activateClinicPlan(
        db,
        orderId,
        paymentId,
        rzpPayment.amount,
        rzpPayment.currency,
      );
      if (activation.outcome === "not_found" || activation.outcome === "mismatch") {
        logger.warn("razorpay_payment_activation_rejected", {
          clinicId: String(member.clinicId),
          orderId,
          outcome: activation.outcome,
        });
        throw new HttpsError("failed-precondition", "Unable to activate plan.");
      }
      return {
        ok: true,
        planStatus: "active",
        validUntil: activation.validUntil,
        alreadyPaid: activation.outcome === "already_paid",
      };
    },
  );

  const manageClinicMember = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "write", 20);
    const { action, uid: targetUid } = parse(memberSchema, r.data);
    // Block self-add/self-remove so an admin cannot delete their own admin membership row.
    if (targetUid === id)
      throw new HttpsError(
        "invalid-argument",
        "Cannot modify your own clinic membership.",
      );
    const db = getFirestore();
    const adminMember = (await db.doc(`members/${id}`).get()).data();
    if (!adminMember || adminMember.role !== "clinic_admin" || !adminMember.clinicId)
      throw new HttpsError(
        "permission-denied",
        "Clinic admin access is required.",
      );
    const clinicId = String(adminMember.clinicId);
    const targetRef = db.doc(`members/${targetUid}`);

    if (action === "add") {
      try {
        await getAuth().getUser(targetUid);
      } catch {
        throw new HttpsError("not-found", "Target user account not found.");
      }
      await db.runTransaction(async (tx) => {
        if ((await tx.get(targetRef)).exists)
          throw new HttpsError(
            "failed-precondition",
            "User already belongs to a clinic.",
          );
        // Enforce the 10-seat cap on practitioners only (clinic_admin does not consume a seat).
        const practitioners = await tx.get(
          db
            .collection("members")
            .where("clinicId", "==", clinicId)
            .where("role", "==", "practitioner"),
        );
        if (practitioners.size >= MAX_PRACTITIONERS)
          throw new HttpsError(
            "failed-precondition",
            "Maximum of 10 practitioners per clinic reached.",
          );
        tx.create(targetRef, { clinicId, role: "practitioner" });
      });
      await mergePractitionerClaim(targetUid, true);
      return { ok: true };
    }

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(targetRef);
      const target = snap.data();
      if (!snap.exists || !target || target.clinicId !== clinicId)
        throw new HttpsError("not-found", "Practitioner not found in clinic.");
      if (target.role !== "practitioner")
        throw new HttpsError(
          "failed-precondition",
          "Only practitioner members can be removed.",
        );
      tx.delete(targetRef);
    });
    await mergePractitionerClaim(targetUid, false);
    return { ok: true };
  });

  // Asynchronous Razorpay backup confirmation endpoint.
  // BEFORE GOING LIVE: Register https://<region>-<project-id>.cloudfunctions.net/razorpayWebhook
  // (asia-south1 by default) in the live Razorpay Dashboard for the "payment.captured" event
  // and store the live webhook secret in RAZORPAY_WEBHOOK_SECRET.
  const razorpayWebhook = onRequest(
    {
      region: options.region,
      maxInstances: 5,
      secrets: [razorpayKeyId, razorpayKeySecret, razorpayWebhookSecret],
    },
    async (req, res) => {
      if (req.method !== "POST") {
        res.status(405).end();
        return;
      }
      let webhookSecret: string;
      try {
        assertAllowedRazorpayKey(razorpayKeyId.value());
        webhookSecret = razorpayWebhookSecret.value();
      } catch {
        logger.error("razorpay_webhook_config_invalid");
        res.status(500).json({ error: "Payment configuration unavailable." });
        return;
      }
      if (!webhookSecret) {
        logger.error("razorpay_webhook_config_invalid", {
          reason: "missing_webhook_secret",
        });
        res.status(500).json({ error: "Payment configuration unavailable." });
        return;
      }

      // Hash the untouched rawBody bytes because JSON re-serialization can alter key order or
      // whitespace and invalidate Razorpay's HMAC-SHA256 signature.
      const signature = req.get("x-razorpay-signature") ?? "";
      if (
        !req.rawBody ||
        !verifyRazorpayWebhookSignature(req.rawBody, signature, webhookSecret)
      ) {
        logger.warn("razorpay_webhook_signature_invalid");
        res.status(401).json({ error: "Invalid signature." });
        return;
      }

      let body: {
        event?: unknown;
        payload?: {
          payment?: {
            entity?: {
              id?: unknown;
              order_id?: unknown;
              amount?: unknown;
              currency?: unknown;
            };
          };
        };
      };
      try {
        body = JSON.parse(req.rawBody.toString("utf8"));
      } catch {
        logger.warn("razorpay_webhook_malformed_json");
        res.status(400).json({ error: "Malformed payload." });
        return;
      }

      if (body?.event !== "payment.captured") {
        res.status(200).json({ ok: true, ignored: true });
        return;
      }
      const entity = body?.payload?.payment?.entity;
      // Reject captured payments whose amount or currency does not match the annual plan so
      // partial or foreign-currency payments cannot unlock full-year access.
      if (
        typeof entity?.order_id !== "string" ||
        typeof entity?.id !== "string" ||
        entity.amount !== CLINIC_PLAN_AMOUNT_PAISE ||
        entity.currency !== CLINIC_PLAN_CURRENCY
      ) {
        logger.warn("razorpay_webhook_invalid_amount_or_currency");
        res.status(400).json({ error: "Invalid payment amount or currency." });
        return;
      }

      try {
        const db = getFirestore();
        let reconcileClinicId: string | undefined;
        // If our DB write failed after Razorpay created the order, look up the order on
        // Razorpay and recover clinicId from notes instead of silently dropping a valid payment.
        const existingPayment = await db.doc(`payments/${entity.order_id}`).get();
        if (!existingPayment.exists) {
          const keyId = readTestKeyId();
          const keySecret = readKeySecret();
          const orderResp = await fetch(
            `https://api.razorpay.com/v1/orders/${encodeURIComponent(entity.order_id)}`,
            {
              method: "GET",
              headers: {
                Authorization:
                  "Basic " +
                  Buffer.from(keyId + ":" + keySecret).toString("base64"),
              },
              redirect: "error",
              signal: AbortSignal.timeout(15000),
            },
          );
          // Return 200 on unknown/non-matching orders so Razorpay stops retrying irrelevant
          // events; return 500 only on transient errors so Razorpay retries automatically.
          if (orderResp.status === 404 || orderResp.status === 400) {
            res.status(200).json({ ok: true });
            return;
          }
          if (!orderResp.ok) {
            logger.error("razorpay_webhook_reconcile_failed", {
              orderId: entity.order_id,
              status: orderResp.status,
            });
            res.status(500).json({ error: "Temporary failure." });
            return;
          }
          const order = (await orderResp.json()) as {
            id?: unknown;
            amount?: unknown;
            currency?: unknown;
            notes?: { clinicId?: unknown };
          };
          if (
            order?.id !== entity.order_id ||
            order?.amount !== CLINIC_PLAN_AMOUNT_PAISE ||
            order?.currency !== CLINIC_PLAN_CURRENCY ||
            typeof order?.notes?.clinicId !== "string" ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(order.notes.clinicId)
          ) {
            res.status(200).json({ ok: true });
            return;
          }
          reconcileClinicId = order.notes.clinicId;
        }
        await activateClinicPlan(
          db,
          entity.order_id,
          entity.id,
          entity.amount,
          entity.currency,
          reconcileClinicId,
        );
        res.status(200).json({ ok: true });
      } catch (err) {
        logger.error("razorpay_webhook_exception", {
          errorName: err instanceof Error ? err.name : "UnknownError",
        });
        res.status(500).json({ error: "Temporary failure." });
      }
    },
  );

  return {
    createClinic,
    getClinicOverview,
    createClinicOrder,
    verifyClinicPayment,
    manageClinicMember,
    razorpayWebhook,
  };
}
