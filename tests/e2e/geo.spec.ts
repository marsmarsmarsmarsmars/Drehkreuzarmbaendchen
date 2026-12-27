import { test, expect, Page, APIRequestContext } from '@playwright/test';

/**
 * E2E-Test: Geo-Referenzdaten PLZ/Ort/Vorwahl (opt-in)
 *
 *   1. POST /api/geo/sync (Admin) lädt beide Quellen (BNetzA OZRNB + GeoNames)
 *   2. GET /api/geo/status: Admin-only (403 für Nicht-Admin), Zählungen > 0
 *   3. PLZ-Format: < 5 Ziffern -> 400 (funktioniert ohne Sync)
 *   4. Unbekannte PLZ -> 400 (nach Sync)
 *   5. PLZ/Ort-Missmatch -> 400 (nach Sync)
 *   6. Gültiges Paar -> 200; Vorwahl-Missmatch -> nur Warnung (200)
 *   7. GET /api/geo/plz-suggest: PLZ-Präfix + Ort-Teiltreffer
 *   8. UI: Personen-Formular hat PLZ/Ort-Felder + Datalist; Warnungs-Banner
 *   9. UI: Einstellungen → Tab „PLZ/Ort/Vorwahl" mit Sync-Button
 *
 * Nummernkreis-frei: es werden nur Personen angelegt (am Ende gelöscht).
 * Ohne Netzwerk (Sync 502) werden die sync-abhängigen Tests übersprungen.
 */

const API = 'http://localhost:8000/api';
import { E2E_USER, E2E_PASS } from './credentials';
import { ensureFirstUser } from './helpers';

const base = 900000 + (Math.floor(Date.now() / 1000) % 90000) * 10;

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

async function apiLogin(request: APIRequestContext, username: string, password: string): Promise<string> {
  const res = await request.post(`${API}/login`, {
    form: { username, password },
  });
  expect(res.status(), 'Login fehlgeschlagen').toBe(200);
  const body = await res.json();
  expect(body.access_token, 'Kein Token im Login-Response').toBeTruthy();
  return body.access_token;
}

// Wird in beforeAll gesetzt: hat der manuelle Sync geklappt?
let syncOk = false;
const createdPersonIds: number[] = [];

test.describe('Geo-Referenzdaten: PLZ/Ort/Vorwahl (opt-in)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ request }) => {
    await ensureFirstUser(request);
    const token = await apiLogin(request, E2E_USER, E2E_PASS);
    const res = await request.post(`${API}/geo/sync`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // 200 = Erfolg; 502 = keine Quelle erreichbar (Netzwerk fehlt) -> Deps skippen
    syncOk = res.status() === 200;
    if (syncOk) {
      const body: any = await res.json();
      expect(body.area_codes, 'Vorwahlen fehlen nach Sync').toBeGreaterThan(1000);
      expect(body.plz_orte, 'PLZ-Einträge fehlen nach Sync').toBeGreaterThan(1000);
      expect(body.errors.length, 'Sync-Fehler: ' + JSON.stringify(body.errors)).toBe(0);
    }
  });

  test.afterAll(async ({ request }) => {
    // Angelegte Testpersonen wieder entfernen (DB sauber halten)
    if (createdPersonIds.length === 0) return;
    const res = await request.post(`${API}/login`, {
      form: { username: E2E_USER, password: E2E_PASS },
    });
    if (res.status() !== 200) return;
    const body: any = await res.json();
    const headers = { Authorization: `Bearer ${body.access_token}` };
    for (const id of createdPersonIds) {
      await request.delete(`${API}/persons/${id}`, { headers });
    }
  });

  test('1. Sync lädt beide Quellen (BNetzA OZRNB + GeoNames)', async ({ request }) => {
    test.skip(!syncOk, 'Sync fehlgeschlagen (kein Netzwerk?) – sync-abhängige Tests übersprungen');
    const token = await apiLogin(request, E2E_USER, E2E_PASS);
    const res = await request.get(`${API}/geo/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.area_codes).toBeGreaterThan(1000);
    expect(body.plz_orte).toBeGreaterThan(1000);
    expect(body.interval_days).toBeGreaterThan(0);
    expect(body.sources.length).toBe(2);
    for (const src of body.sources) {
      expect(src.fingerprint, `Fingerprint fehlt: ${src.key}`).toBeTruthy();
      expect(src.url, `URL fehlt: ${src.key}`).toContain('https://');
    }
  });

  test('2. GET /api/geo/status und /sync sind Admin-only (403 für Nicht-Admin)', async ({ page, request }) => {
    const adminToken = await ensureLoggedIn(page);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // Nicht-Admin anlegen
    const res = await request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: `geo-gast-${base}`, password: 'geopass', role: 'user' },
    });
    expect([200, 201], 'Nicht-Admin-Anlage fehlgeschlagen').toContain(res.status());
    const guest: any = await res.json();

    try {
      const guestToken = await apiLogin(request, `geo-gast-${base}`, 'geopass');
      const guestHeaders = { Authorization: `Bearer ${guestToken}` };

      const statusRes = await request.get(`${API}/geo/status`, { headers: guestHeaders });
      expect(statusRes.status(), 'geo/status sollte 403 für Nicht-Admin liefern').toBe(403);

      const syncRes = await request.post(`${API}/geo/sync`, { headers: guestHeaders });
      expect(syncRes.status(), 'geo/sync sollte 403 für Nicht-Admin liefern').toBe(403);

      // plz-suggest ist für eingeloggte Nutzer erlaubt (nicht admin-pflichtig)
      const suggestRes = await request.get(`${API}/geo/plz-suggest?q=101`, { headers: guestHeaders });
      expect(suggestRes.status()).toBe(200);
    } finally {
      await request.delete(`${API}/users/${guest.id}`, { headers: adminHeaders });
    }
  });

  test('3. PLZ-Format: zu kurz -> 400 (auch ohne Sync)', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    const bad = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `GeoE2E-${base}`, plz: '123' },
    });
    expect(bad.status(), 'PLZ-Format sollte 400 liefern').toBe(400);
    const badBody: any = await bad.json();
    expect(String(badBody.detail)).toContain('Postleitzahl');

    // Gültiges Format wird akzeptiert (Existenz-Prüfung nur nach Sync)
    const good = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `GeoE2E-${base}`, plz: '10115', ort: 'Berlin' },
    });
    expect(good.status(), 'Gültiges PLZ/Ort-Paar sollte 200 liefern').toBe(200);
    const goodBody: any = await good.json();
    createdPersonIds.push(goodBody.id);
    expect(goodBody.plz).toBe('10115');
    expect(goodBody.ort).toBe('Berlin');
    expect(Array.isArray(goodBody.warnings)).toBe(true);
  });

  test('4. Unbekannte PLZ -> 400', async ({ page, request }) => {
    test.skip(!syncOk, 'Sync fehlgeschlagen – sync-abhängige Tests übersprungen');
    const token = await ensureLoggedIn(page);
    const res = await request.post(`${API}/persons`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { surname: `GeoE2E-${base}`, plz: '88888' },
    });
    expect(res.status(), 'Unbekannte PLZ sollte 400 liefern').toBe(400);
    const body: any = await res.json();
    expect(String(body.detail)).toContain('88888');
  });

  test('5. PLZ/Ort-Missmatch -> 400', async ({ page, request }) => {
    test.skip(!syncOk, 'Sync fehlgeschlagen – sync-abhängige Tests übersprungen');
    const token = await ensureLoggedIn(page);
    const res = await request.post(`${API}/persons`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { surname: `GeoE2E-${base}`, plz: '10115', ort: 'Hamburg' },
    });
    expect(res.status(), 'PLZ/Ort-Missmatch sollte 400 liefern').toBe(400);
    const body: any = await res.json();
    expect(String(body.detail)).toContain('Hamburg');
  });

  test('6. Vorwahl-Missmatch ist nur Warnung (200), Mobilfunk keine Warnung', async ({ page, request }) => {
    test.skip(!syncOk, 'Sync fehlgeschlagen – sync-abhängige Tests übersprungen');
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Münchner Vorwahl (089) + Berliner Ort -> Warnung, aber 200
    const res = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `GeoE2E-${base}`, phone: '089 1234567', plz: '10115', ort: 'Berlin' },
    });
    expect(res.status(), 'Vorwahl-Missmatch sollte nur warnen (200)').toBe(200);
    const body: any = await res.json();
    createdPersonIds.push(body.id);
    expect(body.warnings.length, 'Vorwahl-Warnung fehlt').toBeGreaterThan(0);
    expect(String(body.warnings[0])).toContain('089');
    expect(String(body.warnings[0])).toContain('München');

    // Mobilfunk (0170) hat keine Ortsvorwahl -> keine Warnung
    const resMob = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `GeoE2E-${base}`, phone: '0170 1234567', plz: '10115', ort: 'Berlin' },
    });
    expect(resMob.status()).toBe(200);
    const bodyMob: any = await resMob.json();
    createdPersonIds.push(bodyMob.id);
    expect(bodyMob.warnings.length, 'Mobilfunk sollte keine Warnung haben').toBe(0);
  });

  test('7. plz-suggest: PLZ-Präfix und Ort-Teiltreffer', async ({ page, request }) => {
    test.skip(!syncOk, 'Sync fehlgeschlagen – sync-abhängige Tests übersprungen');
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    const byPlz = await request.get(`${API}/geo/plz-suggest?q=101`, { headers });
    expect(byPlz.status()).toBe(200);
    const plzHits: any[] = await byPlz.json();
    expect(plzHits.length, 'PLZ-Präfix 101 sollte Treffer liefern').toBeGreaterThan(0);
    for (const hit of plzHits) {
      expect(hit.plz).toMatch(/^\d{5}$/);
      expect(hit.ort).toBeTruthy();
    }

    const byOrt = await request.get(`${API}/geo/plz-suggest?q=berlin`, { headers });
    expect(byOrt.status()).toBe(200);
    const ortHits: any[] = await byOrt.json();
    expect(ortHits.length, 'Ort „berlin“ sollte Treffer liefern').toBeGreaterThan(0);

    // Leere Anfrage -> leere Liste
    const empty = await request.get(`${API}/geo/plz-suggest?q=`, { headers });
    expect(empty.status()).toBe(200);
    expect((await empty.json()).length).toBe(0);
  });

  test('8. UI: Personen-Formular mit PLZ/Ort + Datalist + Warnungs-Banner', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    await page.goto('/people/create');
    await expect(page.locator('#person-plz')).toBeVisible();
    await expect(page.locator('#person-ort')).toBeVisible();

    await page.fill('#person-name', `GeoUI-${base}`);
    await page.fill('#person-phone', '089 1234567'); // Münchner Vorwahl
    await page.fill('#person-plz', '10115');
    await page.fill('#person-ort', 'Berlin');

    // Datalist-Vorschläge (nur wenn Sync funktioniert hat)
    if (syncOk) {
      await expect
        .poll(async () => page.locator('#person-ort-options option').count(), { timeout: 5_000 })
        .toBeGreaterThan(0);
    }

    await page.click('#person-save-button');
    await expect(page).toHaveURL(/\/people$/, { timeout: 10_000 });

    // Warnungs-Banner: Vorwahl 089 (München) passt nicht zu Ort Berlin
    if (syncOk) {
      await expect(page.getByText('Hinweise')).toBeVisible();
      await expect(page.getByText(/Vorwahl 089/)).toBeVisible();
    }

    // Person ist in der Tabelle mit PLZ/Ort angelegt (API-Check)
    const persons: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    const created = persons.find((p) => p.surname === `GeoUI-${base}`);
    expect(created, 'Person nach UI-Anlage fehlt').toBeTruthy();
    createdPersonIds.push(created.id);
    if (syncOk) {
      expect(created.plz).toBe('10115');
      expect(created.ort).toBe('Berlin');
    }

    // Aufräumen über API (nach allen Assertions)
    await request.delete(`${API}/persons/${created.id}`, { headers });
  });

  test('9. UI: Einstellungen → Tab „PLZ/Ort/Vorwahl" mit Sync-Button', async ({ page }) => {
    await ensureLoggedIn(page);
    await page.goto('/settings');

    const tab = page.locator('#tab-geo');
    await expect(tab).toBeVisible();
    await tab.click();

    // Checkbox + Intervall-Feld + Statuspanel mit Sync-Button
    // (fieldId ersetzt alle Nicht-Alphanumeriken, auch "_" -> "-")
    await expect(page.locator('#setting-geo-sync-enabled')).toBeVisible();
    await expect(page.locator('#setting-geo-interval-days')).toBeVisible();
    await expect(page.locator('#geo-sync-button')).toBeVisible();

    // Statusanzeige: Zählungen + Quellen mit Attribution
    await expect(page.getByText(/Vorwahlen:/)).toBeVisible();
    await expect(page.getByText(/GeoNames/).first()).toBeVisible();
    await expect(page.getByText(/CC BY 4.0/).first()).toBeVisible();
  });
});
