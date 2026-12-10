import { defineConfig, devices } from '@playwright/test';

/**
 * E2E-Konfiguration für Drehkreuz-Armbändchen (läuft in der OpenCode-Sandbox, headless).
 *
 * Voraussetzung: backend/.venv existiert (siehe AGENTS.md -> "Backend starten").
 * Beide webServer-Blöcke haben reuseExistingServer: true – laufen Backend/Frontend
 * bereits (z. B. manuell in Terminals), werden sie wiederverwendet.
 */
export default defineConfig({
  testDir: './tests',

  // SQLite: keine parallelen Writer – Tests seriell
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  retries: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: './test-results',

  use: {
    headless: true,
    baseURL: 'http://localhost:5173',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: [
    {
      command: 'cd backend && .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000',
      url: 'http://localhost:8000/api/first-setup',
      reuseExistingServer: true,
      timeout: 60_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: 'cd client && npm run dev -- --host',
      url: 'http://localhost:5173',
      reuseExistingServer: true,
      timeout: 60_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
