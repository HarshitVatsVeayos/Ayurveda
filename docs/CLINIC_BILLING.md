# Clinic Billing & DPDPA Consent Guide

This document describes the clinic subscription billing layer (Razorpay on Firebase Cloud Functions + Firestore) and DPDPA consent history implemented in VEAYOS.

## 1. Data Model

### Server-only Clinic Collections (`firestore.rules` denies all client reads/writes)

- `clinics/{clinicId}`
  - `name` (`string`): Clinic display name.
  - `adminUid` (`string`): Firebase Auth UID of the user who created the clinic.
  - `planStatus` (`"active" | "inactive"`): Current plan flag.
  - `validUntil` (`string`): ISO-8601 expiry timestamp (both `planStatus === "active"` and `validUntil > now` are enforced on the server).
  - `createdAt` (`string`): ISO-8601 creation timestamp.
- `members/{uid}`
  - `clinicId` (`string`): ID of the clinic this user belongs to (one clinic per UID).
  - `role` (`"clinic_admin" | "practitioner"`): Clinic role.
- `payments/{orderId}`
  - `clinicId` (`string`): Clinic that owns the Razorpay order.
  - `amountPaise` (`number`): Order amount in paise (`599900` = ₹5,999).
  - `currency` (`string`): `"INR"`.
  - `status` (`"created" | "paid"`): Payment lifecycle state.
  - `paymentId` (`string | null`): Razorpay `pay_*` ID once captured.
  - `createdAt` (`string`): ISO-8601 order creation timestamp.

### Consent Audit Subcollection

- `users/{uid}/consents/{eventId}` (owners can read via `firestore.rules`; writes are server-only)
  - `purpose` (`"storage" | "practitioner_sharing" | "medgemma" | "bedrock"`): DPDPA purpose changed.
  - `action` (`"granted" | "withdrawn"`): Direction of the change.
  - `noticeVersion` (`string`): Version tag from `CONSENT_NOTICES` in `shared/consent.ts`.
  - `recordedAt` (`Timestamp`): Server-generated timestamp (`FieldValue.serverTimestamp()`).

---

## 2. Payment Flow Step by Step

1. **Create Clinic (`createClinic`):** A signed-in user submits a clinic name. In a Firestore transaction, the server creates `clinics/{clinicId}` (`planStatus: "inactive"`) and `members/{uid}` (`role: "clinic_admin"`), then merges `{ practitioner: true }` into the user's Auth custom claims. If the claim merge fails transiently after Firestore commits, retrying `createClinic` detects the existing doc without the claim and completes the claim merge safely. The client refreshes its ID token (`onRoleRefresh`).
2. **Create Razorpay Order (`createClinicOrder`):** The clinic admin clicks **Pay 5,999 per year (test)** (or **Renew +365 days**). The server verifies `clinic_admin` membership and `rzp_test_` key mode (`assertAllowedRazorpayKey`), calls Razorpay `POST /v1/orders` with authoritative amount (`599900`), currency (`"INR"`), and `notes.clinicId`, records `payments/{orderId}` (`status: "created"`), and returns `{ orderId, amountPaise, currency, keyId, clinicName }`.
3. **Razorpay Checkout Modal (`src/ClinicBilling.tsx`):** The frontend loads `https://checkout.razorpay.com/v1/checkout.js` on demand and opens Checkout with the server-generated `orderId` and publishable `keyId`.
4. **Checkout Verification (`verifyClinicPayment`):** When Checkout returns `{ razorpay_order_id, razorpay_payment_id, razorpay_signature }`, the frontend sends them to `verifyClinicPayment`. The server verifies clinic admin ownership, checks the `HMAC-SHA256(order_id|payment_id)` signature in constant time (`timingSafeEqual`), fetches `GET /v1/payments/{paymentId}` from Razorpay requiring `status === "captured"`, matching `order_id`, `599900` paise, and `"INR"`, and calls `activateClinicPlan`.
5. **Webhook Confirmation (`razorpayWebhook`):** Razorpay also sends `payment.captured` asynchronously. The webhook endpoint hashes the exact `req.rawBody` bytes with `RAZORPAY_WEBHOOK_SECRET` in constant time, enforces `599900` paise and `"INR"`, reconciles missing `payments/{orderId}` docs via `GET /v1/orders/{order_id}` (`notes.clinicId`), and calls `activateClinicPlan`. It returns `200` for unknown/already-processed orders and `5xx` only for temporary failures.
6. **Idempotent Plan Activation (`activateClinicPlan`):** Inside a Firestore transaction, if `payments/{orderId}.status === "paid"`, the transaction returns `already_paid` without double-extending. Otherwise it updates `payments/{orderId}` to `"paid"` and sets `clinics/{clinicId}.planStatus` to `"active"`, extending `validUntil` by 365 days from the existing expiry (if active) or from now (if inactive/expired).

---

## 3. Roles and Permissions

| Role | Who has it | What they can do | Restrictions |
| :--- | :--- | :--- | :--- |
| **Clinic Admin** (`clinic_admin`) | Creator of `clinics/{clinicId}`; also receives `practitioner` custom claim | Create a clinic, create/verify Razorpay orders, view clinic member UIDs/roles and payment history, add/remove up to **10** `practitioner` seats (`manageClinicMember`), list/review shared patients and call `askAssistant` once clinic plan is active | Does not count toward the 10-practitioner seat cap; cannot self-remove; cannot delete account while administering an **active** clinic |
| **Practitioner** (`practitioner`) | Added by a `clinic_admin` in `manageClinicMember` (`members/{uid}` + `practitioner: true` claim) | View read-only clinic name and plan status in **Clinic & billing**; call `listPatients`, `reviewAssessment`, and `askAssistant` (with active clinic plan and own AI/storage consent) | Cannot create orders, view payment history/member list, or manage clinic members; loses access immediately in Firestore checks when removed or when clinic expires |
| **Patient / Ordinary User** | Any signed-in user without a `practitioner` role/claim | Manage own profile, grant or one-click withdraw DPDPA consents (`storage`, `practitioner_sharing`, `medgemma`/`bedrock`), submit assessments/check-ins/menus, use Reference Library (`listReferences`), export data (`exportData`), and delete account (`deleteAccount`) | Denied (`permission-denied`) from `askAssistant`, `listPatients`, `reviewAssessment`, and all clinic admin actions; withdrawing `storage` consent also clears `practitionerId` |

---

## 4. Running Locally with Secrets

Create a local secrets file at `functions/.secret.local` (already ignored by `.gitignore`; **never** commit values or paste them into source/logs) containing the Razorpay secret names:

- `RAZORPAY_KEY_ID` — Razorpay Key ID (must start with `rzp_test_` in test mode)
- `RAZORPAY_KEY_SECRET` — Razorpay Key Secret
- `RAZORPAY_WEBHOOK_SECRET` — Razorpay Webhook Secret

Start the local Firebase emulators (Auth, Firestore, Functions) and Vite dev server:

```bash
npm run dev:local
```

Then open `http://127.0.0.1:5199`. Device-only mode continues to work without Firebase or Razorpay secrets, and hides the **Clinic & billing** view.

---

## 5. Running Tests

- **Frontend TypeScript check & production bundle:**
  ```bash
  npm run build
  ```
- **Shared domain & consent unit tests:**
  ```bash
  npm test
  ```
- **Cloud Functions build & unit tests (helpers, auth, clinic billing, consent, retrieval, Bedrock):**
  ```bash
  npm --prefix functions test
  ```
- **Firebase emulator integration suite (Auth, Firestore rules/indexes, Functions, two-clinic isolation):**
  ```bash
  npm run test:firebase
  ```
- **Playwright browser end-to-end tests:**
  ```bash
  npm run test:e2e
  ```

---

## 6. Before Going Live Checklist

1. **Key prefix (`functions/src/clinic-helpers.ts`):** Update `REQUIRED_RAZORPAY_KEY_PREFIX` from `"rzp_test_"` to `"rzp_live_"` so live deployments reject test keys.
2. **Plan price & currency (`functions/src/clinic-helpers.ts`):** Confirm `CLINIC_PLAN_AMOUNT_PAISE` (`599900`) and `CLINIC_PLAN_CURRENCY` (`"INR"`).
3. **Production secrets:** Store live `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in Firebase Secret Manager (never in code or `.env` files).
4. **Webhook URL:** Register `https://<region>-<project-id>.cloudfunctions.net/razorpayWebhook` (default region `asia-south1`) in the live Razorpay Dashboard for the `payment.captured` event.
5. **Firestore rules & indexes:** Deploy both `firestore.rules` and `firestore.indexes.json` (`users` composite index on `profile.practitionerId` + `profile.consent`) before releasing.
6. **UI labels (`src/ClinicBilling.tsx`):** Update test-mode checkout text (`"Pay 5,999 per year (test)"` and Checkout `description`) for production pricing copy.
