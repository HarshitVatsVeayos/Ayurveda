# VEAYOS (Prakriti Studio) — Status Summary & Local Verification Guide

This document summarizes what has been built and verified to date, what remains for leadership/company decisions before live launch, and exact instructions for cloning from GitHub and manually verifying every feature and structured log locally.

---

## 1. Project Status Summary

### A. Assigned Scope (Initial SaaS Spec + Technical Review P1 & P2)
1. **SaaS Foundation:** Multi-user auth & roles, DPDPA per-user isolation + consent tracking, LLM integration (Amazon Bedrock / local MedGemma) with cost control, and clinic billing (**₹5,999/year via Razorpay**, test mode first, with AWS migration planned later).
2. **Priority 1 (Production Readiness):** Error/quota monitoring & logging, Node 22 alignment, GitHub Actions CI/CD (+ linting), Firebase Hosting CSP/security/caching headers, backups & retention policies, live billing config, and clinical/legal sign-off.
3. **Priority 2 (Maintainability & Scale):** Split `src/App.tsx`, add routing/lazy loading and shrink initial bundle size, add cursor pagination (`listPatients`, `payments`, `exportData`), split backend modules, accessibility/keyboard polish, practitioner–patient invitation flow, and run all automated suites in CI.

### B. Completed & Verified
- **Clinic SaaS Billing (Razorpay Test Mode):**
  - Server-only Firestore collections (`clinics/{clinicId}`, `members/{uid}`, `payments/{orderId}`), all client reads/writes denied in `firestore.rules`.
  - Server-authoritative ₹5,999/year (`599900` paise, `INR`) Checkout flow (`createClinicOrder`), constant-time HMAC signature + Razorpay live payment `"captured"` verification (`verifyClinicPayment`), idempotent `payment.captured` webhook + missing-order reconciliation (`razorpayWebhook`), and +365-day renewal stacking (`extendValidUntil`).
  - `10`-practitioner seat cap (`manageClinicMember`) + `clinic_admin` also holds `practitioner` access. Active clinic plan enforced server-side on `listPatients`, `reviewAssessment`, `askAssistant`, and `createPatientInvite`.
- **DPDPA Privacy, Consent & Security Hardening:**
  - Append-only consent audit trail (`users/{uid}/consents/{eventId}` with `purpose`, `action`, `noticeVersion`, `FieldValue.serverTimestamp()`).
  - One-click withdrawal (`withdrawConsent`); withdrawing `storage` consent automatically clears `practitionerId` and blocks practitioner access and AI use immediately while keeping `exportData` and `deleteAccount` functional.
  - Active clinic admins are blocked from `deleteAccount` until clinic ownership/plan is handled; deleting a practitioner frees their `members/{uid}` seat.
  - Visible plain-text contact `"Privacy and grievance contact: contact@veayos.com"` in the **Consent and privacy** card and footer.
- **Patient ↔ Practitioner Invitation System (Option A Live, Option B in Comments):**
  - Active Option A (`functions/src/invites.ts`): active-clinic practitioner generates single-use 7-day code (`createPatientInvite`), patient accepts (`acceptPatientInvite`, including `/?invite=CODE` prefill) which atomically links `practitionerId` and writes a DPDPA `"practitioner_sharing"` `"granted"` event, and practitioner can cancel unused codes (`revokePatientInvite`).
  - Direct unilateral `practitionerId` assignment via `saveProfile` is blocked (`permission-denied`); clearing (`""`) or preserving an already-accepted link stays allowed.
  - Alternative Option B (patient requests → practitioner approves) is preserved in comments in `functions/src/invites.ts` and `src/pages/ProfilePage.tsx`.
- **Bedrock Daily Quotas & Safe Structured Logging:**
  - Budget-aware configurable caps in `functions/src/bedrock.ts`: `25`/practitioner/day (`BEDROCK_USER_DAILY_CAP`), `100`/clinic/day (`BEDROCK_CLINIC_DAILY_CAP`), and `500`/project/day (`BEDROCK_PROJECT_DAILY_CAP`), preserving `16 KiB` input / `96` output token bounds and `maxAttempts: 1`.
  - Structured `firebase-functions/logger` error/warning events across `bedrock.ts`, `index.ts`, `clinic.ts`, and `invites.ts` (`ask_assistant_failed`, `bedrock_quota_blocked`, `rate_limit_exceeded`, `patient_invite_rejected`, and Razorpay config/signature/capture/webhook events) with zero secrets, request bodies, prompts, or health data logged.
- **Node 22, GitHub CI, ESLint & Hosting Security:**
  - Pinned Node 22 via `.nvmrc`, `.node-version`, and `package.json` `engines`.
  - Added ESLint (`eslint.config.mjs`, `npm run lint`) and GitHub Actions CI (`.github/workflows/ci.yml`) running lint, build, shared unit tests, functions unit tests, production `npm audit`, Firebase emulator tests, Playwright E2E, and local two-browser integration tests.
  - Configured `Content-Security-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, and `Cache-Control` rules in `firebase.json`.
- **Priority 2 Refactor, Lazy Loading, Pagination & Accessibility:**
  - Split `src/App.tsx` into modular shell + lazy-loaded pages and components (`src/pages/*`, `src/components/*`), with `History` `popstate` navigation, `Escape`/auto-focus `AuthModal`, and keyboard `.skip-link` to `#main-content`.
  - Added `vite.config.ts` `manualChunks`, reducing the initial JS entry bundle (`dist/assets/index-*.js`) from **`882.08 kB`** down to **`46.74 kB`** (`16.59 kB` gzip).
  - Split `functions/src/index.ts` into `functions/src/patient.ts`, `functions/src/practitioner.ts`, `functions/src/clinic.ts`, and `functions/src/invites.ts`.
  - Added cursor pagination to `listPatients` (`Load more patients`), `getClinicOverview` payments (`Load more payments`), and `exportData` subcollections.

### C. Remaining (Company / Abhinav / Legal / AWS Migration Decisions)
1. **Live Billing & Finance Policies:** Razorpay live account KYC, production secrets (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`), switching `REQUIRED_RAZORPAY_KEY_PREFIX` in `functions/src/clinic-helpers.ts` to `"rzp_live_"`, GST rate/billing details, invoice PDF generation, refund policy (`refund.processed` webhook), and renewal notifications. *(Intentionally deferred: test keys only for now.)*
2. **AWS Migration, Backups & Monitoring Alerts:** Full AWS migration (Cognito, API Gateway + Lambda, DynamoDB, S3 + CloudFront, CloudWatch/AWS Budgets alerts, and database backup policy). *(GCP Firestore backups/alerts deferred until AWS migration.)*
3. **Clinical & Legal Approval (Before Real Patients):** Validate BPI/Prakriti questionnaire wording and health claims/disclaimers; publish formal Privacy Policy, Terms of Service, retention wording (manual deletion only via `deleteAccount`), and DPDPA breach-handling SOP.
4. **Optional Product Decision:** Decide whether `Clinic & billing` (**Clinic Admin → Practitioner** additions) should remain UID-based or also switch to email/link invites.

---

## 2. Running Locally from GitHub (Setup on a Fresh Machine)

### Prerequisites
- **Node.js 22 LTS** (`>=22.18.0 <23`, matching `.nvmrc`)
- **Java JDK 25+** (required by `firebase-tools` emulators)
- **Firebase CLI:** `npm install -g firebase-tools`
- **Google Chrome / Chromium** (and for Playwright tests: `npx playwright install chromium`)

### Clone & Install
```bash
git clone https://github.com/HarshitVatsVeayos/Ayurveda.git
cd Ayurveda
# If package.json is inside an inner Ayurvedic-Veayos-main folder, cd into that folder first.
npm ci
npm --prefix functions ci
```

### Optional: Razorpay Test Secrets (For Testing Checkout Locally)
Create an ignored file at `functions/.secret.local` (never commit values) with these three secret names:
```dotenv
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
```
> **Note:** If you do not have Razorpay test keys yet, you can still verify every flow locally by activating a created clinic in the Firebase Emulator UI (explained in Check 3 below).

### Start the Local Workspace
```bash
npm run dev:local
```
- App URL: `http://127.0.0.1:5199`
- **Firebase Emulator UI URL:** Look at the terminal output when `npm run dev:local` starts (for example `http://127.0.0.1:4000` or the port printed next to `View Emulator UI at ...`).
- Stop with `Ctrl+C`. Local emulator state persists inside `.firebase/veayos-local`.

---

## 3. Automated Test Suite Verification

Run these commands from the project root (`package.json` folder):

```bash
npm run lint                  # ESLint across frontend, shared, functions, scripts, and tests
npm run build                 # TypeScript check + production Vite bundle (check index-*.js ~46.7 kB)
npm test                      # Shared TypeScript domain, BPI, ML, library, and consent unit tests
npm --prefix functions test   # Functions build + all 41 backend unit tests (auth, clinic, invites, pagination, logging, bedrock, retrieval)
npm run test:firebase         # Auth + Firestore rules/indexes + Functions emulator integration suite (including two-clinic isolation)
npm run test:e2e              # Playwright device-only browser tests (10 specs including mobile)
npm run test:local            # Two-browser Playwright + Firebase emulator integration test
```

---

## 4. Manual Verification Checklist (Browser + Terminal Logs)

Use **synthetic test data only**. Open **two separate browser contexts**:
- **Window A (Normal Chrome):** Clinic Admin / Practitioner (`doctor1@example.test`)
- **Window B (Incognito / Private Window):** Patient (`patient1@example.test`)

### Check 1 — Patient Sign-Up, Isolation, Contact Info & Blocked Direct Linking
1. Open `http://127.0.0.1:5199` in **Window B** -> sign up as `patient1@example.test`.
2. Go to **Profile & settings**:
   - Fill Name, Age (`18+`), check Storage consent -> click **Save profile**.
   - **Verify:**
     - There is **no** manual `Practitioner user ID` text box; instead a **Practitioner invite** card appears.
     - `"Privacy and grievance contact: contact@veayos.com"` is visible in **Consent and privacy** AND in the **app footer**.
3. Check the left navigation bar in **Window B**:
   - **Verify:** **`AI companion` is NOT shown**; only **`Reference library`** appears.
   - Open **Reference library**, search `"sleep"` -> local Sanskrit passages appear.
4. Go to **My assessment**, complete all 21 items, click **See my scores** -> verify record appears in **My records**.

### Check 2 — Clinic Creation, Custom Claims & Unpaid Plan Gate
1. Open `http://127.0.0.1:5199` in **Window A** -> sign up as `doctor1@example.test`.
2. Go to **Clinic & billing** -> enter `"Test Wellness Clinic"` -> click **Create clinic**.
3. **Sign out and sign back in** as `doctor1@example.test`.
   - **Verify:** **Practitioner** and **AI companion** now appear in the sidebar.
   - Open **Clinic & billing** -> plan shows **`INACTIVE`**.
4. Go to **Practitioner** -> click **Generate invite code**.
   - **Verify:** Blocked with friendly message (`Your clinic plan is inactive or expired. Ask your clinic admin to activate or renew the plan in Clinic & billing.`).

### Check 3 — Plan Activation (Razorpay Test Mode or Emulator UI) & Payment History
- **Path A (With `rzp_test_` secrets in `functions/.secret.local`):**
  1. In **Window A → Clinic & billing**, click **Pay 5,999 per year (test)**.
  2. Complete payment in Razorpay Checkout test modal.
  3. **Verify:** Status switches to **`ACTIVE`** (+365 days), button changes to **Renew +365 days**, and **Payment history** shows the `paid` order (`₹5,999`).
  4. *(Optional failure test)* Start Checkout again and click **Simulate failure** / close modal -> verify clear error banner and expiry stays unchanged.
- **Path B (Without Razorpay secrets):**
  1. Open the **Firebase Emulator UI** printed in your `npm run dev:local` terminal -> open **Firestore** -> `clinics/{clinicId}`.
  2. Set `planStatus` to `"active"` and `validUntil` to `"2028-01-01T00:00:00.000Z"`.
  3. Refresh **Window A → Clinic & billing** -> verify status shows **`ACTIVE`**.

### Check 4 — Patient ↔ Practitioner Invites & Clinical Review Propagation
1. In **Window A → Practitioner**:
   - Click **Generate invite code** -> confirm a 10-character code, expiry date, and `/?invite=CODE` link appear.
   - Click **Generate invite code** again if testing revocation -> click **Revoke invite** on a spare code, keep one active code.
2. In **Window B (Patient) → Profile & settings**:
   - Enter the active code in **Practitioner invite** (or visit `http://127.0.0.1:5199/?invite=CODE`) -> click **Accept invite**.
   - **Verify:** Notice shows `"Practitioner sharing enabled."`, card shows `Linked practitioner: <doctor1_uid>`, and **Consent history** logs `Practitioner sharing · granted`.
   - *(Replay check)* Sign up another patient (`patient2@example.test`) in a 3rd window and try reusing the same code -> **Verify:** Rejected as invalid/used.
3. In **Window A → Practitioner**:
   - Click **Practitioner** in the sidebar -> **Verify:** `patient1` and their assessment appear (while `patient2` does not).
   - Fill review (`Follow-up needed`, note, meal plan, follow-up day) -> click **Save review**.
4. In **Window B → My records / Dashboard / Diet & lifestyle**:
   - **Verify:** Review feedback, meal guidance, and calendar `.ics` follow-up reminder appear.

### Check 5 — Practitioner-Only AI Companion
1. In **Window A (Doctor)** -> **Profile & settings**, save profile with Storage consent + AI consent checkbox checked.
2. Open **AI companion**, check **"Send questions to MedGemma for cited passages"**, and send `"zzzzqqqq"`.
   - **Verify:** Works for the active-clinic practitioner (returns `"No matching passage found..."` without calling an external model); if local Ollama + `medgemma1.5:4b` is running, `"sleep"` returns grounded citations.

### Check 6 — DPDPA Consent Withdrawal, Export & Account Deletion
1. In **Window B (Patient) → Profile & settings → Consent and privacy**:
   - Click **Withdraw storage consent**.
   - **Verify:** Both `Storage` and `Practitioner sharing` switch to `WITHDRAWN`, `Linked practitioner` disappears, and **Consent history** records both `withdrawn` entries.
2. Refresh **Window A → Practitioner**:
   - **Verify:** `patient1` immediately disappears (`No shared patients yet.`).
3. In **Window B → Your data, your choice**:
   - Click **Export my data** -> **Verify:** JSON downloads with `profile.consent: false`, `profile.practitionerId: ""`, and full `consents` log.
   - Click **Delete account and records** -> **Verify:** Account and subcollections delete cleanly.
4. In **Window A (Active `clinic_admin`) → Your data, your choice**:
   - Try **Delete account and records** -> **Verify:** Blocked (`Cannot delete account while administering an active clinic.`).

### Check 7 — Clinic Practitioner Seat Management & Immediate Removal
1. Sign up `doctor2@example.test` in **Window B**, copy their **User ID** from **Profile & settings**.
2. In **Window A → Clinic & billing → Practitioners (0 / 10)**, paste `doctor2`'s UID -> **Add practitioner**.
3. Sign `doctor2` out and back in -> **Verify:** Sees read-only clinic plan (`ACTIVE`) and **Practitioner** / **AI companion**.
4. In **Window A**, click **Remove** next to `doctor2`.
5. In **Window B**, click **Practitioner** or send an AI message -> **Verify:** Immediately blocked (`permission-denied` / friendly clinic membership message) even before signing out.

### Check 8 — Verify Structured Logging Safety in Terminal (`npm run dev:local`)
Trigger each error below and watch the **Functions logs** in the `npm run dev:local` terminal:
1. Submit a bogus invite code (`BADCODE9`) in **Practitioner invite → Accept invite**:
   - **Expected log:** `{"reason":"invalid_or_used","severity":"WARNING","message":"patient_invite_rejected"}`
   - **Verify:** Neither the invite code nor patient data appears in logs.
2. Without Razorpay secrets configured in `functions/.secret.local`, click **Pay 5,999 per year (test)** in **Clinic & billing**:
   - **Expected log:** `{"reason":"disallowed_key_mode","severity":"ERROR","message":"Error: razorpay_config_invalid ..."}`
   - **Verify:** No key ID or secret value appears in logs.
3. With Ollama stopped, send a question with AI enabled in **AI companion**:
   - **Expected log:** `{"provider":"medgemma","errorName":"Error","severity":"ERROR","message":"Error: ask_assistant_failed ..."}`
   - **Verify:** Neither the user's question nor health profile appears in logs.

### Check 9 — Routing, Keyboard Accessibility & Bundle Size
1. **Skip link & Escape modal:** Press `Tab` on page load -> **"Skip to main content"** appears and jumps to `#main-content`. Click profile button when signed out to open the Sign-in dialog -> email input auto-focuses; press `Escape` -> dialog closes.
2. **Browser Back/Forward:** Visit `Dashboard` -> `My records` -> `Profile & settings`, then press Browser Back -> returns smoothly to `My records`.
3. **Hosting Headers & Bundle Verification:**
   - Open `firebase.json` -> confirm `Content-Security-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, and `Cache-Control` rules are present.
   - Run `npm run build` -> confirm `dist/assets/index-*.js` is ~`46.7 kB` (with page routes split into separate lazy chunks).
