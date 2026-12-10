import { test, expect } from '@playwright/test';

/**
 * E2E-Smoke-Test – Drehkreuz-Armbändchen
 * Läuft headless in der OpenCode-Sandbox (Chromium).
 *
 * Login-Zugangsdaten: per Umgebungsvariablen setzen
 *   E2E_USER / E2E_PASS  (Default: admin/admin)
 * Bei first_setup=true wird der Test-Admin erst via Setup-Screen angelegt,
 * da dann auf der Login-Seite nur der Link „Ersten Admin anlegen" gezeigt wird.
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin';

test.describe('Drehkreuz-Armbändchen', () => {
  test('API erreichbar, First-Setup-Status lesbar', async ({ request }) => {
    const res = await request.get(`${API}/first-setup`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(typeof body.first_setup).toBe('boolean');
  });

  test('Login-Seite lädt (deutsches UI)', async ({ page, request }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto('/');
    await expect(page.getByRole('heading').filter({ hasText: 'Anmelden' })).toBeVisible();

    const setup = await (await request.get(`${API}/first-setup`)).json();
    if (setup.first_setup) {
      // Noch kein Benutzer angelegt -> Setup-Link statt Login-Formular
      await expect(page.locator('#setup-link')).toBeVisible();
    } else {
      await expect(page.locator('#username')).toBeVisible();
      await expect(page.locator('#password')).toBeVisible();
    }
    expect(errors, `Seitenfehler: ${errors.join('; ')}`).toHaveLength(0);
  });

  test('Login führt ins Dashboard', async ({ page, request }) => {
    // Bei first_setup=true muss zuerst der Admin via UI angelegt werden
    let setup = await (await request.get(`${API}/first-setup`)).json();
    if (setup.first_setup) {
      await page.goto('/setup');
      await page.fill('#setup-username', E2E_USER);
      await page.fill('#setup-password', E2E_PASS);
      await page.click('#setup-button');
      await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
      setup = await (await request.get(`${API}/first-setup`)).json();
      expect(setup.first_setup, 'Admin-Setup fehlgeschlagen').toBe(false);
    }

    await page.goto('/');
    await page.locator('#username').fill(E2E_USER);
    await page.locator('#password').fill(E2E_PASS);
    await page.locator('#password').press('Enter');

    await expect(page).toHaveURL(/\/dashboard/, { timeout: 10_000 });
    await expect(page.getByText('Drehkreuz-Armbändchen').first()).toBeVisible();
  });
});
