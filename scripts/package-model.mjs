import { existsSync, copyFileSync, unlinkSync } from "node:fs";
// Remove a stale compiled copy if the optional legacy model was deactivated between
// builds.
const target = "lib/functions/src/model.json";
if (existsSync("models/model.json")) {
  copyFileSync("models/model.json", target);
  console.log("Packaged trained classifier.");
} else if (existsSync(target)) {
  unlinkSync(target);
}

// Keep the browser and the deployed function on the same corpus revision.
import { cpSync, readdirSync } from "node:fs";
// Retire only the old generated .gz copies after switching to .bin delivery.
if (existsSync("lib/library"))
  for (const file of readdirSync("lib/library")) {
    if (/^(index|[0-9]+)\.gz$/.test(file)) unlinkSync("lib/library/" + file);
  }
cpSync("../public/library", "lib/library", { recursive: true });

copyFileSync("../shared/catalog.json", "lib/library/catalog.json");
