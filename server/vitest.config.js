// File ->> Server/vitest.config.js 


import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    env: { ZOHO_ENABLED: "false", NODE_ENV: "test", RESEND_API_KEY: "" },
    hookTimeout: 120000,
    testTimeout: 60000,
  },
});