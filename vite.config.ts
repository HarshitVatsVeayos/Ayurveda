import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  // Build the study as a separate entry so reviewers do not initialize dashboard
  // services.
  build: { rollupOptions: { input: ["index.html", "study.html"] } },
  plugins: [react()],
  // The dev server must never expose private study inputs or emulator exports.
  server: {
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/.firebase/**",
        "**/.secret*",
        "**/ml/data/**",
        "**/ml/output/**",
        "**/*debug.log",
      ],
    },
  },
});
