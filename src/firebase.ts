import { emulators as workspacePorts } from "../firebase.json";
import { emulators as testPorts } from "../firebase.test.json";
import { initializeApp } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { getFirestore, connectFirestoreEmulator } from "firebase/firestore";
import {
  getFunctions,
  connectFunctionsEmulator,
  httpsCallable,
} from "firebase/functions";
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
} from "firebase/app-check";
// Only public web configuration belongs here. The backend obtains temporary AWS credentials.
const env = import.meta.env;
// This launcher intentionally has no LLM credentials. It uses real local
// Firebase services and keeps the reference library usable without MedGemma.
export const localWorkspace =
  env.VITE_LOCAL_WORKSPACE === "true" &&
  env.VITE_USE_EMULATORS === "true" &&
  ["demo-veayos", "demo-veayos-test"].includes(env.VITE_FIREBASE_PROJECT_ID);
// An incomplete web configuration leaves the app in device-only mode.
export const configured = Boolean(
  env.VITE_FIREBASE_API_KEY &&
  env.VITE_FIREBASE_PROJECT_ID &&
  env.VITE_FIREBASE_APP_ID &&
  env.VITE_FIREBASE_AUTH_DOMAIN,
);
const app = configured
  ? initializeApp({
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      appId: env.VITE_FIREBASE_APP_ID,
    })
  : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
export const functions = app
  ? getFunctions(app, env.VITE_FUNCTIONS_REGION || "asia-south1")
  : null;
// Production callables enforce App Check independently of Firebase sign-in.
if (app && env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY)
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(
      env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY,
    ),
    isTokenAutoRefreshEnabled: true,
  });
if (env.VITE_USE_EMULATORS === "true" && auth && db && functions) {
  // Read the same port assignments as the CLI, including isolated tests.
  const ports =
    localWorkspace && env.VITE_FIREBASE_PROJECT_ID === "demo-veayos-test"
      ? testPorts
      : workspacePorts;
  connectAuthEmulator(auth, "http://127.0.0.1:" + ports.auth.port);
  connectFirestoreEmulator(db, "127.0.0.1", ports.firestore.port);
  connectFunctionsEmulator(functions, "127.0.0.1", ports.functions.port);
}
// The emulator can spend up to three minutes loading the local model. Other operations
// use the Firebase SDK's default timeout.
export async function call<T>(name: string, data: unknown = {}): Promise<T> {
  if (!functions) throw new Error("Firebase is not configured.");
  return (
    await httpsCallable<unknown, T>(
      functions,
      name,
      name === "askAssistant" ? { timeout: 185000 } : undefined,
    )(data)
  ).data;
}
