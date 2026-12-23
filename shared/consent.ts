// Shared DPDPA consent purposes, notice versions, and pure state-transition logic used
// by both the UI and Cloud Functions so consent history events stay consistent.
import type { Profile } from "./domain.ts";

export const CONSENT_PURPOSES = [
  "storage",
  "practitioner_sharing",
  "medgemma",
  "bedrock",
] as const;

export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export type ConsentAction = "granted" | "withdrawn";

// Notice version strings are stored on every users/{uid}/consents/{eventId} record so
// audits know which notice text a user agreed to or withdrew at that timestamp.
export const CONSENT_NOTICES: Record<
  ConsentPurpose,
  { version: string; label: string }
> = {
  storage: {
    version: "dpdpa-storage-v1",
    label: "Personal profile and records storage",
  },
  practitioner_sharing: {
    version: "dpdpa-sharing-v1",
    label: "Practitioner sharing",
  },
  medgemma: {
    version: "dpdpa-medgemma-v1",
    label: "Local MedGemma AI",
  },
  bedrock: {
    version: "dpdpa-bedrock-v1",
    label: "Amazon Bedrock AI",
  },
};

export type ConsentEvent = {
  id: string;
  purpose: ConsentPurpose;
  action: ConsentAction;
  noticeVersion: string;
  recordedAt: string;
};

// Compare previous and next profile flags so routine profile edits (name, diet, etc.)
// do not emit duplicate consent audit records; only actual changes are logged.
export function consentTransitions(
  prev: Partial<Profile> | undefined,
  next: Partial<Profile>,
): { purpose: ConsentPurpose; action: ConsentAction }[] {
  const events: { purpose: ConsentPurpose; action: ConsentAction }[] = [];
  const check = (purpose: ConsentPurpose, before: boolean, after: boolean) => {
    if (before !== after)
      events.push({ purpose, action: after ? "granted" : "withdrawn" });
  };
  check("storage", Boolean(prev?.consent), Boolean(next.consent));

  const prevPrac = (prev?.practitionerId ?? "").trim();
  const nextPrac = (next.practitionerId ?? "").trim();
  if (prevPrac !== nextPrac) {
    if (prevPrac)
      events.push({ purpose: "practitioner_sharing", action: "withdrawn" });
    if (nextPrac)
      events.push({ purpose: "practitioner_sharing", action: "granted" });
  }

  check("medgemma", Boolean(prev?.medGemmaConsent), Boolean(next.medGemmaConsent));
  check("bedrock", Boolean(prev?.bedrockConsent), Boolean(next.bedrockConsent));
  return events;
}
