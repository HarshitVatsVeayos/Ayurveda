// Two isolated browsers use the real client, callable endpoints, and emulator rules.
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function account(
  p: Page,
  email: string,
  password: string,
  register = true,
) {
  await p.goto("/");
  await p.locator(".profile-btn").click();
  const dialog = p.getByRole("dialog");
  if (register) await dialog.getByText("New here? Create an account").click();
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(password);
  await button(p, register ? "Create account" : "Sign in").click();
  await expect(dialog).toBeHidden();
  await button(p, "Profile & settings").click();
  await expect(p.locator(".uid")).toBeVisible();
}
test("keyless patient assessment, sharing, review, weekly menu and revocation", async ({
  browser,
  page,
}) => {
  // Give the practitioner an independent browser context. Sharing and revocation must
  // propagate between two authenticated sessions.
  const practitioner = await browser.newPage();
  const password = crypto.randomUUID();
  await account(practitioner, "review@example.test", password);
  const id = (await practitioner.locator(".uid").innerText()).split(": ")[1];
  execFileSync(process.execPath, ["scripts/local-role.mjs", id, "both"]);
  const req = createRequire(new URL("../functions/package.json", import.meta.url));
  const adminApp = req("firebase-admin/app");
  const { getFirestore: adminDb } = req("firebase-admin/firestore");
  const seededApp = adminApp.initializeApp(
    { projectId: "demo-veayos-test" },
    "integration-seed",
  );
  try {
    const db = adminDb(seededApp);
    await db.doc("clinics/integration-clinic").set({
      name: "Integration Clinic",
      adminUid: id,
      planStatus: "active",
      validUntil: new Date(Date.now() + 365 * 86400000).toISOString(),
      createdAt: new Date().toISOString(),
    });
    await db.doc("members/" + id).set({
      clinicId: "integration-clinic",
      role: "clinic_admin",
    });
  } finally {
    await adminApp.deleteApp(seededApp);
  }
  await button(practitioner, "Sign out").click();
  await expect(practitioner.locator(".uid")).toHaveCount(0);
  await account(practitioner, "review@example.test", password, false);
  await expect(button(practitioner, "Practitioner")).toBeVisible();
  await expect(button(practitioner, "Knowledge admin")).toBeVisible();
  await account(page, "patient@example.test", crypto.randomUUID());
  await page.getByLabel("Name", { exact: true }).fill("Local participant");
  await page.getByLabel("Age", { exact: true }).fill("30");
  await page.locator("[name=consent]").check();
  await button(page, "Save profile").click();
  await expect(page.getByText("Profile saved.")).toBeVisible();
  await button(practitioner, "Practitioner").click();
  await button(practitioner, "Generate invite code").click();
  await expect(
    practitioner.getByText("Patient invite code generated."),
  ).toBeVisible();
  const inviteCode = await practitioner.locator(".clinic-row .uid").innerText();
  await button(page, "Profile & settings").click();
  await page.locator("[name=inviteCode]").fill(inviteCode);
  await button(page, "Accept invite").click();
  await expect(page.getByText("Practitioner sharing enabled.")).toBeVisible();
  await button(page, "My assessment").click();
  await expect(page.getByRole("group").first()).toBeVisible();
  let i = 0;
  for (let step = 0; step < 5; step++) {
    for (const group of await page.getByRole("group").all())
      await group
        .getByRole("radio")
        .nth(i++ % 3)
        .check();
    if (step === 0) {
      await button(page, "Save draft").click();
      await expect(page.getByText("Draft saved.")).toBeVisible();
      await page.reload();
      await button(page, "New assessment").click();
      await expect(
        page.getByText(/5 of 21 answered · Page 2 of 5/),
      ).toBeVisible();
    } else if (step < 4) await button(page, "Continue").click();
  }
  await button(page, "See my scores").click();
  await expect(page.getByText("Sama", { exact: true })).toBeVisible();
  await button(page, "New assessment").click();
  await expect(page.getByText(/0 of 21 answered/)).toBeVisible();
  await button(page, "Diet & lifestyle").click();
  await page.getByLabel("Monday").fill("Unsaved note");
  await button(page, "Fill empty days").click();
  await expect(page.getByLabel("Tuesday")).toHaveValue(/Breakfast/);
  await button(practitioner, "Practitioner").click();
  await expect(
    practitioner.getByText("Local participant", { exact: true }),
  ).toBeVisible();
  await expect(
    practitioner.getByText(/28 training records had these totals/),
  ).toBeVisible();
  await practitioner.locator("[name=note]").fill("Follow-up requested");
  await practitioner
    .locator("[name=dietPlan]")
    .fill("Review the weekly menu together");
  await practitioner.locator("[name=therapyPlan]").fill("Consultation pending");
  await practitioner.locator("[name=followUpDay]").fill("2030-01-25");
  await button(practitioner, "Save review").click();
  await expect(
    practitioner.getByText("Review saved with an audit entry."),
  ).toBeVisible();
  // A live practitioner update must invalidate pending examples, while a
  // manually entered note stays editable in the same mounted form.
  await expect(page.getByText(/Hidden examples for Tuesday/)).toBeVisible();
  await expect(page.getByLabel("Tuesday")).toHaveValue("");
  await expect(page.getByLabel("Monday")).toHaveValue("Unsaved note");
  page.once("dialog", (d) => void d.accept());
  await button(page, "Save meal plan").click();
  await expect(page.getByText("Your weekly meal plan is saved.")).toBeVisible();
  await button(page, "Dashboard").click();
  // Register the event before clicking so even a small calendar download cannot finish
  // before Playwright starts listening.
  const reminder = page.waitForEvent("download");
  await page.getByText("Download calendar reminder").click();
  expect((await reminder).suggestedFilename()).toBe("follow-up.ics");
  await button(page, "Diet & lifestyle").click();
  await expect(page.getByText("Review the weekly menu together")).toBeVisible();
  await expect(page.getByLabel("Monday")).toHaveValue("Unsaved note");
  await page.getByLabel("Monday").fill("Test menu");
  await button(page, "Save meal plan").click();
  await expect(page.getByText("Your weekly meal plan is saved.")).toBeVisible();
  await button(page, "Panchakarma").click();
  await expect(page.getByText("Consultation pending")).toBeVisible();
  await button(page, "Profile & settings").click();
  await button(page, "Disconnect practitioner").click();
  await expect(
    page.getByText("Practitioner sharing withdrawn."),
  ).toBeVisible();
  await button(practitioner, "Practitioner").click();
  await expect(practitioner.getByText("No shared patients yet.")).toBeVisible();
  await button(practitioner, "Knowledge admin").click();
  await practitioner.getByLabel("Reference ID").fill("localref");
  await practitioner
    .getByLabel("Title", { exact: true })
    .fill("Local reference");
  await practitioner
    .getByLabel("Source URL")
    .fill("https://example.test/reference");
  await practitioner
    .getByLabel("Reviewed excerpt")
    .fill("Classroom exercise zzzlocalproof for testing.");
  await practitioner.getByLabel("Approved for retrieval").check();
  await button(practitioner, "Save reference").click();
  await expect(practitioner.getByText("Reference saved.")).toBeVisible();
  // Non-practitioner patients see only the local Reference library (no AI companion).
  await expect(button(page, "AI companion")).toHaveCount(0);
  await button(page, "Reference library").click();
  await expect(
    page.getByLabel("Send questions to MedGemma", { exact: false }),
  ).toHaveCount(0);
  await page.getByLabel("Your question").fill("zzzlocalproof");
  await button(page, "Send question").click();
  await expect(page.locator(".sources a")).toContainText("Local reference");
  // Practitioners see the AI companion; no model is contacted for an empty search after opt-in.
  await button(practitioner, "Profile & settings").click();
  await practitioner.getByLabel("Name", { exact: true }).fill("Dr Reviewer");
  await practitioner.getByLabel("Age", { exact: true }).fill("40");
  await practitioner.locator("[name=consent]").check();
  await button(practitioner, "Save profile").click();
  await expect(practitioner.getByText("Profile saved.")).toBeVisible();
  await button(practitioner, "AI companion").click();
  await practitioner
    .getByLabel("Send questions to MedGemma", { exact: false })
    .check();
  await practitioner.getByLabel("Your question").fill("zzzzqqqq");
  await button(practitioner, "Send question").click();
  const consent = practitioner.locator("[name=medGemmaConsent]");
  await expect(consent).not.toBeChecked();
  await consent.check();
  await button(practitioner, "Save profile").click();
  await expect(practitioner.getByLabel("Your question")).toHaveValue(
    "zzzzqqqq",
  );
  await button(practitioner, "Send question").click();
  await expect(
    practitioner.getByText(/No matching passage found/),
  ).toBeVisible();
  await practitioner.close();
});
