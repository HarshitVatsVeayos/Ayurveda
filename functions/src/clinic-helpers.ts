import { createHmac, timingSafeEqual } from "node:crypto";

// Change this prefix in one place when switching from Razorpay test mode to live keys.
export const REQUIRED_RAZORPAY_KEY_PREFIX = "rzp_test_";
export const CLINIC_PLAN_AMOUNT_PAISE = 599900;
export const CLINIC_PLAN_CURRENCY = "INR";
export const CLINIC_PLAN_DAYS = 365;
export const MAX_PRACTITIONERS = 10;

export type ClinicPlanState = {
  planStatus?: string;
  validUntil?: string;
};

export function assertAllowedRazorpayKey(keyId: string) {
  if (!keyId || !keyId.startsWith(REQUIRED_RAZORPAY_KEY_PREFIX))
    throw new Error("Disallowed Razorpay key mode.");
}

function timingSafeHexMatch(expected: Buffer, signatureHex: string) {
  if (!/^[0-9a-f]+$/i.test(signatureHex) || signatureHex.length % 2 !== 0)
    return false;
  const provided = Buffer.from(signatureHex, "hex");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(expected, provided);
}

export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signatureHex: string,
  keySecret: string,
) {
  if (!orderId || !paymentId || !keySecret) return false;
  const expected = createHmac("sha256", keySecret)
    .update(orderId + "|" + paymentId)
    .digest();
  return timingSafeHexMatch(expected, signatureHex);
}

export function verifyRazorpayWebhookSignature(
  rawBody: Buffer | string,
  signatureHex: string,
  webhookSecret: string,
) {
  if (!rawBody || !webhookSecret) return false;
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest();
  return timingSafeHexMatch(expected, signatureHex);
}

export function extendValidUntil(
  currentStatus: string | undefined,
  currentValidUntil: string | undefined,
  nowMs = Date.now(),
  days = CLINIC_PLAN_DAYS,
) {
  const parsed = currentValidUntil ? Date.parse(currentValidUntil) : NaN;
  const baseMs =
    currentStatus === "active" && Number.isFinite(parsed) && parsed > nowMs
      ? parsed
      : nowMs;
  return new Date(baseMs + days * 86_400_000).toISOString();
}

export function isClinicPlanActive(
  clinic: ClinicPlanState | undefined,
  nowMs = Date.now(),
) {
  if (!clinic || clinic.planStatus !== "active" || !clinic.validUntil)
    return false;
  const expiresAt = Date.parse(clinic.validUntil);
  return Number.isFinite(expiresAt) && expiresAt > nowMs;
}
