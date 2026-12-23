// Unit tests for shared DPDPA consent notice versions and pure consent state transitions.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CONSENT_NOTICES,
  CONSENT_PURPOSES,
  consentTransitions,
} from "../shared/consent.ts";
import { emptyProfile } from "../shared/domain.ts";

test("consentTransitions records only actual grants and withdrawals", () => {
  assert.deepEqual(
    consentTransitions(undefined, {
      ...emptyProfile,
      consent: true,
      practitionerId: "prac-1",
      medGemmaConsent: true,
      bedrockConsent: false,
    }),
    [
      { purpose: "storage", action: "granted" },
      { purpose: "practitioner_sharing", action: "granted" },
      { purpose: "medgemma", action: "granted" },
    ],
  );

  // Unrelated profile edits emit no consent events.
  const current = {
    ...emptyProfile,
    consent: true,
    practitionerId: "prac-1",
    medGemmaConsent: true,
  };
  assert.deepEqual(
    consentTransitions(current, { ...current, name: "Updated", allergies: "nuts" }),
    [],
  );

  // Changing practitioner withdraws the old sharing consent and grants the new one.
  assert.deepEqual(
    consentTransitions(current, { ...current, practitionerId: "prac-2" }),
    [
      { purpose: "practitioner_sharing", action: "withdrawn" },
      { purpose: "practitioner_sharing", action: "granted" },
    ],
  );

  // Withdrawing all consents emits withdrawals only for previously granted purposes.
  assert.deepEqual(
    consentTransitions(current, {
      ...current,
      consent: false,
      practitionerId: "",
      medGemmaConsent: false,
    }),
    [
      { purpose: "storage", action: "withdrawn" },
      { purpose: "practitioner_sharing", action: "withdrawn" },
      { purpose: "medgemma", action: "withdrawn" },
    ],
  );

  for (const purpose of CONSENT_PURPOSES) {
    assert.ok(CONSENT_NOTICES[purpose].version.length > 0);
    assert.ok(CONSENT_NOTICES[purpose].label.length > 0);
  }
});
