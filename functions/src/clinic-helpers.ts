// Pure, Firebase-free clinic billing helpers (key validation, Razorpay HMAC signature
// checks, and 365-day plan date math) so unit tests run directly without emulators.
import { createHmac, timingSafeEqual } from "node:crypto";

// BEFORE GOING LIVE: Change this prefix from "rzp_test_" to "rzp_live_" so production rejects test keys.
export const REQUIRED_RAZORPAY_KEY_PREFIX = "rzp_test_";
// BEFORE GOING LIVE: Confirm or update the annual clinic plan price (paise) and currency ("INR").
export const CLINIC_PLAN_AMOUNT_PAISE = 599900;
export const CLINIC_PLAN_CURRENCY = "INR";
export const CLINIC_PLAN_DAYS = 365;
export const MAX_PRACTITIONERS = 10;

export type ClinicPlanState = {
  planStatus?: string;
  validUntil?: string;
};

// Enforce the expected Razorpay key prefix at runtime so live keys cannot slip into
// test environments and test keys cannot silently activate plans once configured for live.
export function assertAllowedRazorpayKey(keyId: string) {
  if (!keyId || !keyId.startsWith(REQUIRED_RAZORPAY_KEY_PREFIX))
    throw new Error("Disallowed Razorpay key mode.");
}

// Compare HMAC digests in constant time so an attacker cannot infer correct signature
// bytes by measuring response timing differences. Length mismatch is checked first because
// timingSafeEqual throws on buffers of different lengths.
function timingSafeHexMatch(expected: Buffer, signatureHex: string) {
  if (!/^[0-9a-f]+$/i.test(signatureHex) || signatureHex.length % 2 !== 0)
    return false;
  const provided = Buffer.from(signatureHex, "hex");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(expected, provided);
}

// Razorpay Checkout signs "order_id|payment_id" with the key secret.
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

// Razorpay webhooks sign the exact raw UTF-8 request body with the webhook secret.
export function verifyRazorpayWebhookSignature(
  rawBody: Buffer | string,
  signatureHex: string,
  webhookSecret: string,
) {
  if (!rawBody || !webhookSecret) return false;
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest();
  return timingSafeHexMatch(expected, signatureHex);
}

// Renewing an already-active plan stacks 365 days onto its remaining expiry so clinics
// are never penalized for renewing early; inactive or expired plans start from now.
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

// Check both planStatus and validUntil on the server because expired plans remain marked
// "active" in Firestore until renewed or deactivated.
export function isClinicPlanActive(
  clinic: ClinicPlanState | undefined,
  nowMs = Date.now(),
) {
  if (!clinic || clinic.planStatus !== "active" || !clinic.validUntil)
    return false;
  const expiresAt = Date.parse(clinic.validUntil);
  return Number.isFinite(expiresAt) && expiresAt > nowMs;
}
