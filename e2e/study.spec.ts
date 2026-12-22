import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { prompts } from "../shared/prompts";
import model from "../shared/bpi-model";

test("standalone study files join without showing answers or predictions to reviewers", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await page.goto("/study.html");
  await page.getByText("Participant questionnaire").click();
  const code = await page.getByLabel("Study code").inputValue();
  expect(code).toMatch(/^BPI-[A-F0-9]{16}$/);
  // Read each real browser download back from disk. This checks the CSV bytes that a
  // coordinator would pass to the evaluator.
  const download = async (name: string) => {
    const next = page.waitForEvent("download");
    await page.getByRole("button", { name: /Download/ }).click();
    const path = info.outputPath(name + ".csv");
    await (await next).saveAs(path);
    return path;
  };
  await page.getByRole("checkbox").check();
  const questions = page.getByRole("group");
  await expect(questions).toHaveCount(21);
  // Validate all 63 label-to-code mappings independently of visual position.
  const ordering = () =>
    questions.evaluateAll((groups) =>
      groups.map((group) =>
        Array.from(group.querySelectorAll("input"), (node) => ({
          code: node.value,
          label: node.parentElement?.textContent?.trim(),
        })),
      ),
    );
  const initial = await ordering();
  let seed = BigInt("0x" + code.slice(4));
  for (let i = 0; i < 21; i++) {
    const expected = ["VPK", "VKP", "PVK", "PKV", "KVP", "KPV"][
      Number(seed % 6n)
    ];
    seed /= 6n;
    expect(initial[i].map((o) => o.code).join("")).toBe(expected);
    for (const opt of initial[i])
      expect(opt.label).toBe(prompts[i][1 + "VPK".indexOf(opt.code)]);
    await questions
      .nth(i)
      .getByRole("radio", {
        name: prompts[i][i < 13 ? 1 : i < 17 ? 2 : 3],
        exact: true,
      })
      .check();
  }
  expect(await ordering()).toEqual(initial);
  await expect(page.getByText("21 of 21 answered")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const file = await download("responses");
  expect(readFileSync(file, "utf8").trim().split("\r\n")).toEqual([
    ["participant_id", ...model.items].join(","),
    [code, ...("V".repeat(13) + "PPPPKKKK")].join(","),
  ]);
  await page.getByRole("button", { name: "Clear and start again" }).click();
  await expect(page.getByLabel("Study code")).not.toHaveValue(code);
  await expect(page.getByText("0 of 21 answered")).toBeVisible();
  const files = [file];
  for (const label of ["Vata", "Pitta"]) {
    await page.goto("/study.html?reference");
    await expect(page.getByLabel("Study code")).toHaveValue("");
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
    expect(
      await page
        .getByRole("radio")
        .evaluateAll((nodes) =>
          nodes.map((n) => (n as HTMLInputElement).value),
        ),
    ).toEqual(model.classes);
    await page.getByLabel("Study code").fill(code);
    await page.getByRole("checkbox").check();
    await page.getByRole("radio", { name: label, exact: true }).check();
    files.push(await download(label));
    expect(readFileSync(files.at(-1)!, "utf8").trim()).toBe(
      "participant_id,label\r\n" + code + "," + label,
    );
  }
  expect(
    requests.some((path) =>
      /firebase|bpi-model|evaluation|App\.tsx|records\.ts/.test(path),
    ),
  ).toBe(false);
  // The ML environment is optional for browser-only contributors.
  if (existsSync(".venv/bin/python")) {
    const report = JSON.parse(
      execFileSync(
        ".venv/bin/python",
        ["ml/validate.py", files[0], files[1], "--second", files[2]],
        { encoding: "utf8" },
      ),
    );
    expect(report.reviewer_breakdown.disagree.matched_first).toBe(1);
    expect(report.primary.agreement_all.rate).toBe(1);
    expect(report.second.agreement_all.rate).toBe(0);
    expect(JSON.stringify(report)).not.toContain(code);
  }
});
