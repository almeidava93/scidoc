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
    url: `${baseURL}/api/workspace`,
    env: {
      SCIDOC_PORT: String(port),
      SCIDOC_WORKSPACE: resolve(".scidoc/test-workspace"),
    },
  },
});
