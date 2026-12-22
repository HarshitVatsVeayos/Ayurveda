import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

// Follow the device-only workflow through a page reload and a real file download to
// exercise both persistence and report generation.
test("create, resume and persist a BPI assessment and download a report", async ({
  page,
}) => {
  await page.goto("/");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("New assessment");
  await click("Set up profile");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Test");
  await page.getByRole("spinbutton").fill("30");
  await page.getByRole("checkbox").check();
  await click("Save profile");
  await expect(page.getByText(/0 of 21 answered/)).toBeVisible();
  let n = 0;
  // 13/4/4 is a supported Vata count triple. No study participant is copied.
  for (let step = 0; step < 5; step++) {
    for (const group of await page.getByRole("group").all()) {
      await group
        .getByRole("radio")
        .nth(n < 13 ? 0 : n < 17 ? 1 : 2)
        .check();
      n++;
    }
    if (step === 0) {
      await click("Save draft");
      await expect(page.getByRole("status")).toContainText("Draft saved");
      await page.reload();
      await click("New assessment");
      await expect(page.getByText(/5 of 21 answered/)).toBeVisible();
    } else if (step < 4) await click("Continue");
  }
  await click("See my scores");
  await expect(page.getByText("61.9%")).toBeVisible();
  await page.reload();
  await click("My records");
  await expect(page.getByText("Vata questionnaire pattern")).toBeVisible();
  await expect(
    page.getByText(/11 training records had these totals/),
  ).toBeVisible();
  await expect(page.getByText(/Of 42 ways to change one answer/)).toBeVisible();
  const download = page.waitForEvent("download");
  await click("PDF report");
  const report = await download;
  expect(await report.failure()).toBeNull();
  // jsPDF writes these ASCII lines to uncompressed PDF content streams.
  const pdf = await readFile(await report.path(), "latin1");
  expect(pdf).toContain("11 training records had these totals");
  expect(pdf).toContain("Vata 13, Pitta 4, Kapha 4");
});
// Use the packaged chapter files so the browser exercises gzip decoding, filtering and
// citation links together.
test("browser loads real gzipped chapters, restricts sources and abstains", async ({
  page,
}) => {
  await page.goto("/");
  page.on("requestfailed", (r) => {
    if (r.url().includes("/library/")) console.error(r.url(), r.failure());
  });
  await page
    .getByRole("button", { name: "Reference library", exact: true })
    .click();
  await page.getByLabel("Search within").selectOption("0");
  await page.getByRole("button", { name: "Sleep", exact: true }).click();
  const citations = page.locator(".sources a");
  await expect(citations.first()).toHaveAttribute("href", /github.com.*#L\d+/);
  await expect(citations.first()).toContainText("Carakasaṃhitā");
  const tag = page.locator(".sense-note").first();
  await expect(tag).toContainText("Related term for “sleep”");
  await expect(tag.locator("a")).toContainText("bhūtadhātrī · sleep");
  await expect(page.locator(".sources")).toContainText(/nidr|svapn/i);
  await page.getByLabel("Your question").fill("xyzzzzzzz");
  await page.getByLabel("Send question").click();
  await expect(page.getByText(/No matching reference found/)).toBeVisible();
});

// Verify every glossary term against the bundled index, including transliteration variants.
test("Panchakarma glossary shows real passages on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await page.getByRole("button", { name: "Panchakarma", exact: true }).click();
  const cards = page.locator(".therapy-grid article");
  await expect(cards).toHaveCount(5);
  for (const card of await cards.all()) {
    await card.getByText("Find passages").click();
    await card.locator("summary").first().click();
    await expect(card.locator("p[lang=sa-Latn]").first()).toBeVisible();
    await expect(card.locator("a").first()).toHaveAttribute(
      "href",
      /github.com.*#L\d+$/,
    );
    await card.getByText("Hide passages").click();
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("weekly draft preserves manual entries, persists and respects restrictions", async ({
  page,
}) => {
  await page.goto("/");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Profile & settings");
  await page.getByLabel("Name", { exact: true }).fill("Menu QA");
  await page.getByRole("spinbutton").fill("25");
  await page.locator("[name=diet]").selectOption("Vegan");
  await page.locator("[name=consent]").check();
  await click("Save profile");
  await expect(page.getByText("Profile saved.")).toBeVisible();
  await click("Diet & lifestyle");
  await page.getByLabel("Tuesday").fill("Keep this");
  await click("Fill empty days");
  await expect(page.getByLabel("Monday")).toHaveValue(/Tofu/);
  await expect(page.getByLabel("Tuesday")).toHaveValue("Keep this");
  await click("Save meal plan");
  await expect(page.getByText("Your weekly meal plan is saved.")).toBeVisible();
  await page.reload();
  await click("Diet & lifestyle");
  await expect(page.getByLabel("Monday")).toHaveValue(/Tofu/);
  await click("Edit dietary preferences");
  await page.getByLabel("Food allergies").fill("Soy");
  await click("Save profile");
  await expect(page.getByText(/Automatic drafts are off/)).toBeVisible();
  await expect(page.getByText(/Hidden examples for Monday/)).toBeVisible();
  await expect(page.getByLabel("Monday")).toHaveValue("");
  await expect(page.getByLabel("Tuesday")).toHaveValue("Keep this");
  page.once("dialog", (d) => void d.dismiss());
  await click("Save meal plan");
  await page.reload();
  await click("Diet & lifestyle");
  await expect(page.getByText(/Hidden examples for Monday/)).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await click("Save meal plan");
  await expect(page.getByText("Your weekly meal plan is saved.")).toBeVisible();
  await expect(page.getByText(/Hidden examples/)).toHaveCount(0);
  await expect(page.getByLabel("Tuesday")).toHaveValue("Keep this");
  await expect(
    page.getByRole("button", { name: "Fill empty days" }),
  ).toHaveCount(0);
});

test("word meanings link to the cited line and Devanagari returns the same source", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Reference library", exact: true })
    .click();
  await page.getByRole("button", { name: "Digestion", exact: true }).click();
  const note = page.locator(".sense-note").first();
  await expect(note.locator("a")).toHaveAttribute("href", /#L\d+$/);
  await expect(note).toContainText("digestion");
  const sentence = await note.locator("p").innerText();
  const context = page.locator(".sources details").first();
  await context.locator("summary").click();
  await expect(context).toContainText(sentence);
  for (const q of ["निद्रा", "nidrā"]) {
    await page.getByLabel("Your question").fill(q);
    await page.getByLabel("Send question").click();
    await expect(page.locator(".message.assistant")).toHaveCount(
      q === "निद्रा" ? 2 : 3,
    );
  }
  const results = page.locator(".message.assistant .sources");
  expect(await results.nth(1).locator("a").first().getAttribute("href")).toBe(
    await results.nth(2).locator("a").first().getAttribute("href"),
  );
});

test("evaluation distinguishes app abstentions and unseen combinations on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await page
    .getByRole("button", { name: "Profile & settings", exact: true })
    .click();
  await page.getByText("How was this model evaluated?").click();
  const report = page.getByRole("region", { name: "Questionnaire evaluation" });
  await expect(report).toContainText("360 of 368 matched");
  await expect(report).toContainText("8 withheld");
  await report.getByText("View confusion matrix").click();
  await expect(
    report.getByRole("columnheader", { name: "Withheld" }),
  ).toBeVisible();
  await report.getByLabel("Evaluation method").selectOption("stress");
  await expect(report).toContainText("0 of 37 Sama");
  await expect(
    report.getByRole("meter", { name: "Sama recall" }),
  ).toHaveAttribute("value", "0");
  await report
    .getByText("Could a similar score combination fill the gap?")
    .click();
  await expect(report).toContainText("withheld 448");
  await expect(report).toContainText("4 had conflicting labels");
  await report.getByLabel("Evaluation method").selectOption("raw");
  await expect(report).toContainText("368 of 368 matched");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("legacy draft survives cancellation and can be cleared permanently", async ({
  page,
}) => {
  await page.goto("/");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("New assessment");
  await click("Set up profile");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Test");
  await page.getByRole("spinbutton").fill("30");
  await page.getByRole("checkbox").check();
  await click("Save profile");
  await page.locator(".assessment").getByRole("combobox").selectOption("old");
  await page.getByRole("radio").first().check();
  await click("Save draft");
  await expect(page.getByRole("status")).toContainText("Draft saved");
  await page.reload();
  await click("New assessment");
  await expect(page.getByText(/1 of 26 answered/)).toBeVisible();
  page.once("dialog", (d) => void d.dismiss());
  await click("Discard draft");
  await expect(page.getByRole("radio").first()).toBeChecked();
  page.once("dialog", (d) => void d.accept());
  await click("Discard draft");
  await expect(page.getByRole("status")).toContainText("Draft discarded");
  await page.reload();
  await click("New assessment");
  await expect(page.getByText(/0 of 21 answered/)).toBeVisible();
});

test("library excerpts on mobile expand to exact source text without AI", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await page
    .getByRole("button", { name: "Reference library", exact: true })
    .click();
  await page.getByLabel("Search within").selectOption("0");
  await page.getByLabel("Your question").fill("exercise");
  await page
    .getByRole("button", { name: "Send question", exact: true })
    .click();
  const preview = page.locator(".library-excerpts").first();
  await expect(preview).toBeVisible();
  const quote = await preview.locator("blockquote").first().innerText();
  const source = preview.locator("..").locator("details");
  await source.locator("summary").click();
  await expect(source).toContainText(quote);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

// Two pages share browser storage. Saving from the older form must respect a newer
// profile or menu committed by the other page.
test("a stale meal editor cannot overwrite a diet change or another tab's menu", async ({
  page,
  context,
}) => {
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto("/");
  await click("Profile & settings");
  await page.getByLabel("Name", { exact: true }).fill("Two tabs");
  await page.getByRole("spinbutton").fill("35");
  await page.locator("[name=consent]").check();
  await click("Save profile");
  await expect(page.getByText("Profile saved.")).toBeVisible();
  await click("Diet & lifestyle");
  await click("Fill empty days");
  const other = await context.newPage();
  await other.goto("/");
  const select = (name: string) =>
    other.getByRole("button", { name, exact: true }).click();
  await select("Profile & settings");
  await other.getByLabel("Food allergies").fill("Recorded restriction");
  await select("Save profile");
  await expect(other.getByText("Profile saved.")).toBeVisible();
  await click("Save meal plan");
  await expect(page.getByText(/Dietary preferences changed/)).toBeVisible();
  await select("Diet & lifestyle");
  await other.getByLabel("Monday").fill("Other tab entry");
  await select("Save meal plan");
  await expect(
    other.getByText("Your weekly meal plan is saved."),
  ).toBeVisible();
  await click("Save meal plan");
  await expect(page.getByText(/Your saved menu changed/)).toBeVisible();
  await page.reload();
  await click("Diet & lifestyle");
  await expect(page.getByLabel("Monday")).toHaveValue("Other tab entry");
  await expect(page.getByText(/Recorded restriction/)).toBeVisible();
});
