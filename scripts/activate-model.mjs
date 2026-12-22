// This activation path applies only to the optional 26-item classifier.
import { readFile, copyFile, mkdir } from "node:fs/promises";
const path = process.argv[2];
if (!path)
  throw new Error(
    "Usage: node scripts/activate-model.mjs /path/to/reviewed/model.json",
  );
// These checks catch obvious format mismatches. Review the evaluation and verify parity
// before copying a candidate into the build.
const model = JSON.parse(await readFile(path, "utf8"));
if (
  !model.version ||
  model.features?.length !== 26 ||
  model.trees?.length !== 100
)
  throw new Error("Unexpected model artifact.");
await mkdir("functions/models", { recursive: true });
await copyFile(path, "functions/models/model.json");
console.log(
  "Model copied. Run npm run build:functions to package it, then deploy after reviewing evaluation.json.",
);
