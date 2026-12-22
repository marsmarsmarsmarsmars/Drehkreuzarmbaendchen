import { test, expect, Page } from '@playwright/test';

/**
 * E2E-Test: Einstellungen, Audit-Log, Health-Check, Me/Logout (Runde 1)
 *
 *   1. /healthz ist öffentlich erreichbar (ohne Token)
 *   2. /api/me liefert Benutzername und Rolle
 *   3. GET /api/settings: flache Map, Secrets sind maskiert
 *   4. PUT /api/settings: Secret-Maskierung, leer = unverändert, null = leeren
 *   5. GET /api/audit-log: Filter action=login liefert nur Login-Einträge
 *   6. POST /api/logout: 200 + Audit-Eintrag
 *   7. Nicht-Admin erhält 403 für Settings und Audit-Log
 *   8. UI (Admin): /audit-Route rendert Filterleiste, Sidebar zeigt Eintrag
 *   9. UI (Nicht-Admin): /audit leitet um, Sidebar-Eintrag fehlt
 *
 * Nummerkreis-/Benutzername ist pro Lauf einzigartig (Zeitstempel-basiert).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Namensfenster: wechselt alle Sekunden
const base = 500000 + (Math.floor(Date.now() / 1000) % 200000) * 10;
const GUEST_USERNAME = `e2e-gast-${base}`;
const GUEST_PASSWORD = 'e2epass';

const SECRET_KEY = 'email.smtp_password';
const PLAIN_KEY = 'export.interval_minutes';

async function ensureLoggedIn(page: Page): Promise<string> {
  await page.goto('/');

  const setupLink = page.locator('#setup-link');
  if (await setupLink.isVisible().catch(() => false)) {
    await setupLink.click();
    await expect(page).toHaveURL(/\/setup/, { timeout: 5_000 });
    await page.fill('#setup-username', E2E_USER);
    await page.fill('#setup-password', E2E_PASS);
    await page.click('#setup-button');
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
  }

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

/** OAuth2-Formular-Login direkt über die API. */
async function apiLogin(request: any, username: string, password: string): Promise<string> {
  const res = await request.post(`${API}/login`, {
    form: { username, password },
  });
  expect(res.status(), 'Login fehlgeschlagen').toBe(200);
  const body = await res.json();
  expect(body.access_token, 'Kein Token im Login-Response').toBeTruthy();
  return body.access_token;
}

test.describe('Runde 1: Einstellungen, Audit-Log, Health-Check, Me/Logout', () => {
  test.describe.configure({ mode: 'serial' });

  test('1. /healthz ist öffentlich ohne Token erreichbar', async ({ request }) => {
    const res = await request.get('http://localhost:8000/healthz');
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.db).toBe('ok');
    expect(['running', 'stopped']).toContain(body.scheduler);
    expect(typeof body.version, 'Version fehlt').toBe('string');
    expect(body.version.length).toBeGreaterThan(0);
  });

  test('2. /api/me liefert Benutzername und Rolle', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const res = await request.get(`${API}/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.username).toBe(E2E_USER);
    expect(body.role).toBe('admin');
  });

  test('3. GET /api/settings liefert flache Map, Secrets sind maskiert', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    const res = await request.get(`${API}/settings`, { headers });
    expect(res.status()).toBe(200);
    const settings: any = await res.json();
    expect(typeof settings).toBe('object');
    expect(Array.isArray(settings), 'Settings müssen eine flache Map sein').toBe(false);

    // Kein Secret-Value darf im Klartext zurückkommen
    for (const [key, value] of Object.entries(settings)) {
      const lowered = key.toLowerCase();
      if (lowered.includes('password') || lowered.includes('token')) {
        expect(
          value === '***' || value === null,
          `Secret "${key}" ist nicht maskiert: ${JSON.stringify(value)}`
        ).toBe(true);
      }
    }
  });

  test('4. PUT /api/settings: Maskierung, leer = unverändert, null = leeren', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Secret setzen + normalen Wert mitliefern
    let res = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { [SECRET_KEY]: 'e2e-secret-123', [PLAIN_KEY]: '45' } },
    });
    expect(res.status(), 'PUT fehlgeschlagen').toBe(200);
    let settings: any = await res.json();
    expect(settings[SECRET_KEY], 'Secret im Response nicht maskiert').toBe('***');
    expect(settings[PLAIN_KEY]).toBe('45');

    // GET bestätigt: maskiert, Wert erhalten
    res = await request.get(`${API}/settings`, { headers });
    settings = await res.json();
    expect(settings[SECRET_KEY]).toBe('***');
    expect(settings[PLAIN_KEY]).toBe('45');

    // Secret leer lassen -> Wert bleibt unverändert
    res = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { [SECRET_KEY]: '' } },
    });
    expect(res.status()).toBe(200);
    settings = await res.json();
    expect(settings[SECRET_KEY], 'Leeres Secret hätte den Wert überschreiben dürfen').toBe('***');

    // Explicit null -> Secret leeren
    res = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { [SECRET_KEY]: null } },
    });
    expect(res.status()).toBe(200);
    settings = await res.json();
    expect(settings[SECRET_KEY], 'Secret wurde nicht geleert').toBeNull();

    // Aufräumen: Intervall zurück auf Standard (leerer Key = Default 30 min)
    res = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { [PLAIN_KEY]: null } },
    });
    expect(res.status()).toBe(200);

    // Audit-Log enthält die settings.update-Einträge
    res = await request.get(`${API}/audit-log?action=settings.update`, { headers });
    expect(res.status()).toBe(200);
    const pageBody: any = await res.json();
    expect(pageBody.total, 'Kein settings.update-Audit-Eintrag').toBeGreaterThan(0);
    expect(pageBody.items.every((i: any) => i.action === 'settings.update')).toBe(true);
  });

  test('5. Audit-Log: Filter action=login liefert nur Login-Einträge', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    const res = await request.get(`${API}/audit-log?action=login&limit=100`, { headers });
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.total, 'Keine Login-Einträge im Audit-Log').toBeGreaterThan(0);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((i: any) => i.action === 'login')).toBe(true);

    // Sortierung: Zeit absteigend
    const stamps = body.items.map((i: any) => new Date(i.ts).getTime());
    for (let i = 1; i < stamps.length; i++) {
      expect(stamps[i], 'Audit-Log ist nicht nach Zeit absteigend sortiert').toBeLessThanOrEqual(stamps[i - 1]);
    }

    // User-Filter: liefert nur Einträge des eingegebenen Benutzers
    const userRes = await request.get(`${API}/audit-log?action=login&user=${E2E_USER}&limit=100`, { headers });
    expect(userRes.status()).toBe(200);
    const userBody: any = await userRes.json();
    expect(userBody.items.every((i: any) => i.username === E2E_USER)).toBe(true);
  });

  test('6. POST /api/logout bestätigt Abmeldung und schreibt Audit-Eintrag', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    const res = await request.post(`${API}/logout`, { headers });
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.detail).toBe('Abgemeldet');

    // Audit-Log enthält den Logout-Eintrag
    const logRes = await request.get(`${API}/audit-log?action=logout&limit=10`, { headers });
    expect(logRes.status()).toBe(200);
    const logBody: any = await logRes.json();
    expect(logBody.total, 'Kein logout-Audit-Eintrag').toBeGreaterThan(0);
    expect(logBody.items.every((i: any) => i.action === 'logout')).toBe(true);
  });

  test('7. Nicht-Admin erhält 403 für Settings und Audit-Log', async ({ page, request }) => {
    const adminToken = await ensureLoggedIn(page);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // Test-Nicht-Admin anlegen (Legacy-Rolle "user" wird zu "staff" normalisiert, Punkt 10)
    const res = await request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: GUEST_USERNAME, password: GUEST_PASSWORD, role: 'user' },
    });
    expect([200, 201], 'Nicht-Admin-Anlage fehlgeschlagen').toContain(res.status());
    const guest: any = await res.json();
    expect(guest.username).toBe(GUEST_USERNAME);
    expect(guest.role).toBe('staff');

    try {
      const guestToken = await apiLogin(request, GUEST_USERNAME, GUEST_PASSWORD);
      const guestHeaders = { Authorization: `Bearer ${guestToken}` };

      // Nicht-Admin sieht eigenen Eintrag in /api/me
      const meRes = await request.get(`${API}/me`, { headers: guestHeaders });
      expect(meRes.status()).toBe(200);
      const me: any = await meRes.json();
      expect(me.username).toBe(GUEST_USERNAME);
      expect(me.role).toBe('staff');

      // Geschützte Admin-Endpoints -> 403
      const settingsRes = await request.get(`${API}/settings`, { headers: guestHeaders });
      expect(settingsRes.status(), 'Settings sollte 403 für Nicht-Admin liefern').toBe(403);

      const auditRes = await request.get(`${API}/audit-log`, { headers: guestHeaders });
      expect(auditRes.status(), 'Audit-Log sollte 403 für Nicht-Admin liefern').toBe(403);
    } finally {
      // Test-Nicht-Admin wieder entfernen
      await request.delete(`${API}/users/${guest.id}`, { headers: adminHeaders });
    }
  });

  test('8. UI (Admin): /audit rendert Filterleiste, Sidebar zeigt Eintrag', async ({ page }) => {
    await ensureLoggedIn(page);

    // Sidebar-Eintrag sichtbar
    const sidebarEntry = page.getByRole('link', { name: 'Audit-Log' });
    await expect(sidebarEntry.first()).toBeVisible();

    await page.goto('/audit');
    await expect(page).toHaveURL(/\/audit/, { timeout: 10_000 });
    await expect(page.getByRole('heading', { name: 'Audit-Log' }).first()).toBeVisible();
    await expect(page.locator('#audit-filter-button')).toBeVisible();
    await expect(page.locator('#audit-reset-button')).toBeVisible();
  });

  test('9. UI (Nicht-Admin): /audit leitet um, Sidebar-Eintrag fehlt', async ({ page }) => {
    // Nicht-Admin über API anlegen
    const adminToken = await ensureLoggedIn(page);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    const res = await page.request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: GUEST_USERNAME, password: GUEST_PASSWORD, role: 'user' },
    });
    expect([200, 201], 'Nicht-Admin-Anlage fehlgeschlagen').toContain(res.status());
    const guest: any = await res.json();

    try {
      // UI-Sitzung zurücksetzen und als Nicht-Admin einloggen
      await page.evaluate(() => localStorage.clear());
      await page.goto('/login');
      await page.locator('#username').fill(GUEST_USERNAME);
      await page.locator('#password').fill(GUEST_PASSWORD);
      await page.locator('#password').press('Enter');
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 10_000 });

      // Sidebar-Eintrag fehlt für Nicht-Admins
      await expect(page.getByRole('link', { name: 'Audit-Log' })).toHaveCount(0);

      // /audit leitet auf das Dashboard um
      await page.goto('/audit');
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 10_000 });
    } finally {
      await page.request.delete(`${API}/users/${guest.id}`, { headers: adminHeaders });
    }
  });
});
