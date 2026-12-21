import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const port = 4318;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests",
  forbidOnly: Boolean(process.env.CI),
  workers: 1,
  use: { baseURL },
  webServer: {
    command: "npm run dev",
    timeout: process.env.CI ? 120_000 : 60_000,
    url: `${baseURL}/api/workspace`,
    env: {
      SCIDOC_PORT: String(port),
      SCIDOC_WORKSPACE: resolve(".scidoc/test-workspace"),
      // AI connections: their own settings folder, and keys in memory rather than the real credential store.
      SCIDOC_AI_CONFIG_DIR: resolve(".scidoc/test-ai-config"),
      SCIDOC_AI_SECRET_STORE: "memory",
      // tests/ai-prices.spec.ts serves a fake price list here.
      SCIDOC_PRICE_LIST_URL: "http://127.0.0.1:4397/litellm.json",
      // tests/dictation.spec.ts serves a fake Hugging Face here.
      SCIDOC_HF_URL: "http://127.0.0.1:4398/hf",
    },
  },
});
