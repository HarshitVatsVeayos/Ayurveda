// A fresh local origin and isolated browser profile keep QA records out of user storage.
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 60000,
  use: { baseURL: "http://127.0.0.1:5198", channel: "chrome", headless: true },
  webServer: {
    command: "npm run dev -- --port 5198 --strictPort",
    url: "http://127.0.0.1:5198",
    reuseExistingServer: false,
    // Clear inherited Firebase settings so device-only tests cannot connect to a project
    // configured on the developer's machine.
    env: {
      VITE_FIREBASE_API_KEY: "",
      VITE_FIREBASE_PROJECT_ID: "",
      VITE_FIREBASE_AUTH_DOMAIN: "",
      VITE_FIREBASE_APP_ID: "",
    },
  },
});
