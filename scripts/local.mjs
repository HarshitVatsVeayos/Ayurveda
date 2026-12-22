// Start an isolated Auth/Firestore/Functions project. Demo IDs prevent accidental
// selection of a linked cloud project. Persist only the manually launched workspace.
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
const serviceTest = process.argv.includes("--services");
const test = serviceTest || process.argv.includes("--test");
// Keep test accounts out of the interactive workspace, even when both are running.
const projectId = test ? "demo-veayos-test" : "demo-veayos";
const db = ".firebase/veayos-local";
// Give Vite public demo identifiers only. The frontend uses both emulator flags and the
// project ID to identify the local provider.
const settings = {
  ...process.env,
  VITE_FIREBASE_API_KEY: "local-only",
  VITE_FIREBASE_APP_ID: "demo-local",
  VITE_FIREBASE_PROJECT_ID: projectId,
  VITE_FIREBASE_AUTH_DOMAIN: "localhost",
  VITE_FUNCTIONS_REGION: "asia-south1",
  VITE_USE_EMULATORS: "true",
  VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: "",
  VITE_LOCAL_WORKSPACE: "true",
};
// Homebrew does not always link Java into the system search path.
if (existsSync("/opt/homebrew/opt/openjdk/bin/java"))
  settings.PATH = "/opt/homebrew/opt/openjdk/bin:" + settings.PATH;
const args = [
  "emulators:exec",
  "--project",
  projectId,
  "--only",
  "auth,firestore,functions",
];
if (test) args.push("--config", "firebase.test.json");
// Only the interactive workspace imports and exports state. Automated accounts must never
// enter a user's development workspace.
if (!test) {
  if (existsSync(db + "/firebase-export-metadata.json"))
    args.push("--import", db);
  args.push("--export-on-exit", db);
}
args.push(
  serviceTest
    ? "node --experimental-strip-types scripts/test-emulators.mjs" +
        (process.argv.includes("--live-medgemma") ? " --live-medgemma" : "")
    : test
      ? "npx --no-install playwright test --config playwright.local.config.ts"
      : "npm run dev -- --port 5199 --strictPort",
);
const options = { env: settings, stdio: "inherit" };
// Windows needs a shell to run firebase.cmd. Quote arguments containing spaces.
const child =
  process.platform === "win32"
    ? spawn(
        ["firebase", ...args.map((a) => (a.includes(" ") ? `"${a}"` : a))].join(" "),
        { ...options, shell: true },
      )
    : spawn("firebase", args, options);
child.on("error", () => {
  console.error(
    "Install the Firebase CLI and Java to run the local workspace.",
  );
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
// The interactive terminal also signals the child. Stay alive for its export.
process.on("SIGINT", () => {});
