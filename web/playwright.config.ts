import { defineConfig, devices } from "@playwright/test";
// Against the containers: scripts/test-stack.sh starts them.
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  workers: 2,
  use: { baseURL: "http://localhost:18087", screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
});
