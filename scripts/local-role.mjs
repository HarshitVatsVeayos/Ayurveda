// A local operator can assign test roles without exposing role-granting code
// in the browser or in any deployable function.
import { createRequire } from "node:module";
const [uid, role] = process.argv.slice(2);
if (
  !/^[A-Za-z0-9_-]{1,128}$/.test(uid ?? "") ||
  !["practitioner", "admin", "both", "patient"].includes(role)
)
  throw Error(
    "Usage: npm run local:role -- USER_ID practitioner|admin|both|patient",
  );
// Never accept an arbitrary host from the calling process.
const automated = process.env.GCLOUD_PROJECT === "demo-veayos-test";
process.env.FIREBASE_AUTH_EMULATOR_HOST = automated
  ? "127.0.0.1:19099"
  : "127.0.0.1:9099";
const require = createRequire(
  new URL("../functions/package.json", import.meta.url),
);
const admin = require("firebase-admin/app");
const { getAuth: adminAuth } = require("firebase-admin/auth");
const app = admin.initializeApp({
  projectId: automated ? "demo-veayos-test" : "demo-veayos",
});
try {
  // Preserve unrelated claims when changing either test role. Existing sessions refresh
  // these permissions on the next token issuance.
  const user = await adminAuth(app).getUser(uid);
  await adminAuth(app).setCustomUserClaims(user.uid, {
    ...user.customClaims,
    practitioner: ["both", "practitioner"].includes(role),
    admin: ["both", "admin"].includes(role),
  });
  console.log(
    "Updated local role. Sign out and sign back in to refresh permissions.",
  );
} finally {
  await admin.deleteApp(app);
}
