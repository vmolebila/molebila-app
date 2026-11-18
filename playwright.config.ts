import { defineConfig, devices } from '@playwright/test';

export const APP_PORT = 3917;
export const MOCK_PORT = 3918;

export default defineConfig({
  testDir: 'e2e',
  // One worker: tests share the app's data folder and the mock's request log.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 7_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        // The GPU process crashes in some sandboxed macOS shells; software rendering is enough for tests.
        // Downloads stay inside the workspace.
        launchOptions: { args: ['--disable-gpu', '--in-process-gpu', '--disable-software-rasterizer'], downloadsPath: 'artifacts/downloads' },
      },
    },
  ],
  webServer: [
    {
      // Built app (see "pretest:e2e") on a dedicated port with a throwaway data folder inside the workspace.
      command: 'node e2e/start-app.mjs',
      url: `http://127.0.0.1:${APP_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      // Multi-user app (accounts) on its own port and data folder: see e2e/accounts.spec.ts.
      command: 'node e2e/start-accounts-app.mjs',
      url: `http://127.0.0.1:3927/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'node e2e/mock-server.mjs',
      url: `http://127.0.0.1:${MOCK_PORT}/__health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
