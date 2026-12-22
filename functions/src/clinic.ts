import { getAuth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import {
  onCall,
  onRequest,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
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

const memberSchema = z.object({
  action: z.enum(["add", "remove"]),
  uid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
}).strict();

function readTestKeyId() {
  const keyId = razorpayKeyId.value();
  try {
    assertAllowedRazorpayKey(keyId);
  } catch {
    throw new HttpsError("failed-precondition", "Payment configuration unavailable.");
  }
  return keyId;
}

function readKeySecret() {
  const secret = razorpayKeySecret.value();
  if (!secret)
    throw new HttpsError("failed-precondition", "Payment configuration unavailable.");
  return secret;
}

async function mergePractitionerClaim(targetUid: string, enabled: boolean) {
  const auth = getAuth();
  const user = await auth.getUser(targetUid);
  await auth.setCustomUserClaims(targetUid, {
    ...(user.customClaims ?? {}),
    practitioner: enabled,
  });
}

// Verify clinic membership and active plan directly from Firestore so removed
// practitioners lose access immediately without waiting for token expiry.
export async function requireActiveClinicForPractitioner(
  db: Firestore,
  practitionerUid: string,
) {
  const member = (await db.doc(`members/${practitionerUid}`).get()).data();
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
  const clinic = (await db.doc(`clinics/${member.clinicId}`).get()).data();
  if (!isClinicPlanActive(clinic))
    throw new HttpsError(
      "failed-precondition",
      "An active clinic plan is required.",
    );
  return { clinicId: member.clinicId, role: member.role as ClinicRole };
}

export async function requireActiveClinicForPatient(
  db: Firestore,
  practitionerId: string | undefined,
) {
  if (!practitionerId)
    throw new HttpsError(
      "failed-precondition",
      "Link a practitioner from an active clinic in your profile first.",
    );
  const member = (await db.doc(`members/${practitionerId}`).get()).data();
  if (
    !member ||
    (member.role !== "clinic_admin" && member.role !== "practitioner") ||
    typeof member.clinicId !== "string" ||
    !member.clinicId
  )
    throw new HttpsError(
      "failed-precondition",
      "Linked practitioner does not belong to an active clinic.",
    );
  const clinic = (await db.doc(`clinics/${member.clinicId}`).get()).data();
  if (!isClinicPlanActive(clinic))
    throw new HttpsError(
      "failed-precondition",
      "The linked clinic plan is not active.",
    );
}

export async function activateClinicPlan(
  db: Firestore,
  orderId: string,
  paymentId: string,
  expectedAmount?: number,
  expectedCurrency?: string,
) {
  const paymentRef = db.doc(`payments/${orderId}`);
  return db.runTransaction(async (tx) => {
    const paymentSnap = await tx.get(paymentRef);
    const payment = paymentSnap.data();
    if (!paymentSnap.exists || !payment)
      return { outcome: "not_found" as const, validUntil: "" };

    const clinicRef = db.doc(`clinics/${payment.clinicId}`);
    const clinicSnap = await tx.get(clinicRef);
    const clinic = clinicSnap.data();
    if (!clinicSnap.exists || !clinic)
      return { outcome: "not_found" as const, validUntil: "" };

    if (payment.status === "paid")
      return {
        outcome: "already_paid" as const,
        validUntil: String(clinic.validUntil ?? ""),
      };

    if (
      payment.amountPaise !== CLINIC_PLAN_AMOUNT_PAISE ||
      payment.currency !== CLINIC_PLAN_CURRENCY ||
      (expectedAmount !== undefined && expectedAmount !== CLINIC_PLAN_AMOUNT_PAISE) ||
      (expectedCurrency !== undefined && expectedCurrency !== CLINIC_PLAN_CURRENCY)
    )
      return { outcome: "mismatch" as const, validUntil: "" };

    const nextValidUntil = extendValidUntil(clinic.planStatus, clinic.validUntil);
    tx.update(paymentRef, { status: "paid", paymentId });
    tx.update(clinicRef, { planStatus: "active", validUntil: nextValidUntil });
    return { outcome: "activated" as const, validUntil: nextValidUntil };
  });
}

export function createClinicHandlers({ options, uid, parse, limit }: Deps) {
  const createClinic = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "write", 20);
    const { name } = parse(clinicNameSchema, r.data);
    const db = getFirestore();
    const createdAt = new Date().toISOString();
    const clinicRef = db.collection("clinics").doc();
    const memberRef = db.doc(`members/${id}`);
    await db.runTransaction(async (tx) => {
      if ((await tx.get(memberRef)).exists)
        throw new HttpsError(
          "failed-precondition",
          "Account already belongs to a clinic.",
        );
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
    });
    await mergePractitionerClaim(id, true);
    return {
      clinicId: clinicRef.id,
      name,
      adminUid: id,
      planStatus: "inactive",
      validUntil: "",
      createdAt,
    };
  });

  const getClinicOverview = onCall(options, async (r) => {
    const id = uid(r);
    await limit(id, "clinic", 30);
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
      db.collection("members").where("clinicId", "==", member.clinicId).get(),
      db
        .collection("payments")
        .where("clinicId", "==", member.clinicId)
        .limit(50)
        .get(),
    ]);
    // Expose only uid and role for clinic members; never query or return emails.
    const members = membersSnap.docs.map((d) => ({
      uid: d.id,
      role: String(d.data().role),
    }));
    const payments = paymentsSnap.docs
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
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20);
    return { clinic: summary, role: "clinic_admin", members, payments };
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
      if (!response.ok)
        throw new HttpsError("unavailable", "Unable to create payment order.");
      const created = (await response.json()) as { id?: unknown };
      if (typeof created?.id !== "string" || !/^order_[A-Za-z0-9]+$/.test(created.id))
        throw new HttpsError("unavailable", "Unable to create payment order.");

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

      readTestKeyId();
      const keySecret = readKeySecret();
      if (
        !verifyRazorpayPaymentSignature(orderId, paymentId, signature, keySecret)
      )
        throw new HttpsError(
          "permission-denied",
          "Payment verification failed.",
        );

      const activation = await activateClinicPlan(db, orderId, paymentId);
      if (activation.outcome === "not_found" || activation.outcome === "mismatch")
        throw new HttpsError("failed-precondition", "Unable to activate plan.");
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

  const razorpayWebhook = onRequest(
    {
      region: options.region,
      maxInstances: 5,
      secrets: [razorpayKeyId, razorpayWebhookSecret],
    },
    async (req, res) => {
      if (req.method !== "POST") {
        res.status(405).end();
        return;
      }
      let webhookSecret = "";
      try {
        assertAllowedRazorpayKey(razorpayKeyId.value());
        webhookSecret = razorpayWebhookSecret.value();
      } catch {
        res.status(500).json({ error: "Payment configuration unavailable." });
        return;
      }
      if (!webhookSecret) {
        res.status(500).json({ error: "Payment configuration unavailable." });
        return;
      }

      const signature = req.get("x-razorpay-signature") ?? "";
      if (
        !req.rawBody ||
        !verifyRazorpayWebhookSignature(req.rawBody, signature, webhookSecret)
      ) {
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
        res.status(400).json({ error: "Malformed payload." });
        return;
      }

      if (body?.event !== "payment.captured") {
        res.status(200).json({ ok: true, ignored: true });
        return;
      }
      const entity = body?.payload?.payment?.entity;
      if (
        typeof entity?.order_id !== "string" ||
        typeof entity?.id !== "string"
      ) {
        res.status(200).json({ ok: true, ignored: true });
        return;
      }

      try {
        await activateClinicPlan(
          getFirestore(),
          entity.order_id,
          entity.id,
          typeof entity.amount === "number" ? entity.amount : undefined,
          typeof entity.currency === "string" ? entity.currency : undefined,
        );
        res.status(200).json({ ok: true });
      } catch {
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
