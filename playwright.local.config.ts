// The launcher supplies the demo project and all emulator endpoints.
import { defineConfig } from "@playwright/test";
// Refuse to start outside the disposable project. These tests create accounts and grant a
// local practitioner role.
if (
  process.env.VITE_LOCAL_WORKSPACE !== "true" ||
  process.env.GCLOUD_PROJECT !== "demo-veayos-test"
)
  throw Error("Use npm run test:local");
const origin = "http://127.0.0.1:5200";
export default defineConfig({
  testDir: "./integration",
  workers: 1,
  timeout: 150000,
  // A callable may start a new emulator worker on its first browser request.
  expect: { timeout: 25000 },
  use: { baseURL: origin, channel: "chrome", headless: true },
  webServer: {
    command: "npm run dev -- --port 5200 --strictPort",
    url: origin,
    reuseExistingServer: false,
  },
});
