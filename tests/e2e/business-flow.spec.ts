import { test, expect, Page } from '@playwright/test';

/**
 * E2E-Geschäftsflow – Drehkreuz-Armbändchen (seriell, SQLite)
 *
 *   1. Nummernkreis über Einstellungen -> Nummernkreise anlegen (legt Bänder an)
 *   2. Dashboard: Band AUSGEBEN (ISSUE) mit Person
 *   3. Status im Dashboard prüfen + per API (JWT) gegenprüfen
 *   4. Band ZURÜCKNEHMEN (RETURN)
 *   5. Status erneut prüfen (Dashboard + API)
 *   6. Deutsche UI-Texte + Mobile-Layout (390px)
 *
 * Jeder Test bekommt einen frischen Browser-Context (localStorage leer),
 * daher sichert ensureLoggedIn() pro Test über die UI den Anmelden-Zustand.
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin';

/**
 * Legt bei first_setup den Admin über den UI-Setup-Screen an und meldet
 * anschließend über die Login-Seite an. Liefert den JWT zurück.
 */
async function ensureLoggedIn(page: Page): Promise<string> {
  await page.goto('/');

  // First-Setup: auf der Login-Seite erscheint nur der Setup-Link
  const setupLink = page.locator('#setup-link');
  if (await setupLink.isVisible().catch(() => false)) {
    await setupLink.click();
    await expect(page).toHaveURL(/\/setup/, { timeout: 5_000 });
    await page.fill('#setup-username', E2E_USER);
    await page.fill('#setup-password', E2E_PASS);
    await page.click('#setup-button');
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
  }

  // Bereits angemeldet? Dann direkt weiter.
  const loggedIn = page.getByText('Sie sind bereits eingeloggt');
  if (await loggedIn.isVisible().catch(() => false)) {
    await page.getByRole('link', { name: 'Zum Dashboard' }).click();
  } else {
    await page.locator('#username').fill(E2E_USER);
    await page.locator('#password').fill(E2E_PASS);
    await page.locator('#password').press('Enter');
  }
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 10_000 });

  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  expect(token, 'Kein Token im localStorage').toBeTruthy();
  return token;
}

test.describe('Geschäftsflow Nummernkreis -> ISSUE -> RETURN', () => {
  test.describe.configure({ mode: 'serial' });

  test('UI-Login führt ins Dashboard', async ({ page }) => {
    const token = await ensureLoggedIn(page);
    await expect(page.getByRole('heading', { name: 'Drehkreuz-Armbändchen' }).first()).toBeVisible();
    expect(token).toBeTruthy();
  });

  test('Nummernkreis anlegen, Band ausgeben und zurückgeben', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };
    // Kollisionsarmes, zeitabhängiges Startfenster (wechselnd alle 100 ms)
    const start = 100000 + (Math.floor(Date.now() / 100) % 300000);
    const end = start + 2;

    // 1) Nummernkreis über die UI (legt auch die Bänder an)
    await page.goto('/settings');
    await page.fill('#range-start', String(start));
    await page.fill('#range-end', String(end));
    await page.click('#range-create-button');
    await expect(page.locator('td', { hasText: String(start) }).first()).toBeVisible({ timeout: 15_000 });

    // 2) Dashboard lädt die neu angelegten Bänder
    await page.goto('/dashboard');
    const rowFor = (n: number) =>
      page.locator('tr', { has: page.locator(`td:text-is("${n}")`) }).first();
    await expect(rowFor(start)).toBeVisible({ timeout: 15_000 });

    // 3) Band AUSGEBEN (ISSUE)
    const person = `Testperson-${start}`;
    await rowFor(start).getByRole('button', { name: 'Ausgeben' }).click();
    await expect(page.locator('#issue-person')).toBeVisible();
    await page.fill('#issue-person', person);
    await page.click('#issue-save-button');
    await expect(rowFor(start).getByText('Ausgegeben')).toBeVisible({ timeout: 10_000 });
    await expect(rowFor(start).getByText(person)).toBeVisible();

    // API-Gegenprüfung
    const bands1: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    const issuedBand = bands1.find((b) => b.number === start);
    expect(issuedBand, 'API: Band fehlt').toBeTruthy();
    expect(issuedBand.issued, 'API: Band sollte ausgegeben sein').toBe(true);
    expect(issuedBand.person_name).toBe(person);
    expect(issuedBand.issued_date, 'API: issued_date fehlt').toBeTruthy();

    // 4) Band ZURÜCKNEHMEN (RETURN)
    await rowFor(start).getByRole('button', { name: 'Zurücknehmen' }).click();
    await expect(page.locator('#return-save-button')).toBeVisible();
    await page.click('#return-save-button');
    await expect(rowFor(start).getByText('Verfügbar')).toBeVisible({ timeout: 10_000 });

    const bands2: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    const retBand = bands2.find((b) => b.number === start);
    expect(retBand.issued, 'API: Band sollte verfügbar sein').toBe(false);
    expect(retBand.person_name).toBeNull();
    expect(retBand.returned_date, 'API: returned_date fehlt').toBeTruthy();

    // 5) Deutsche UI-Texte (Dashboard + Bänderliste)
    await expect(page.getByRole('heading', { name: 'Drehkreuz-Armbändchen' }).first()).toBeVisible();
    await page.goto('/bands');
    await expect(page.getByRole('heading', { name: 'Armbändchen' }).first()).toBeVisible();
    await expect(page.getByText('Ausgabe-Datum').first()).toBeVisible();
    await expect(page.getByText('Rückgabe-Datum').first()).toBeVisible();

    // 6) Mobile-Layout (390px): Hamburger sichtbar, Sidebar eingeklappt, kein hor. Overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard');
    await expect(page.locator('#menu-toggle')).toBeVisible();
    const sidebarBox = await page.locator('#sidebar').boundingBox();
    if (sidebarBox) {
      expect(sidebarBox.x, 'Sidebar überschneidet den Inhalt auf Mobile').toBeLessThan(0);
    }
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, 'Horizontaler Overflow auf Mobile').toBeLessThanOrEqual(391);
  });
});
