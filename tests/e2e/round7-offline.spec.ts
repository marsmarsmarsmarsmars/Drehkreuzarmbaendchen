import { test, expect, Page } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';

/**
 * E2E-Test: Runde 7 – Offline-Modus (Punkt 35)
 *
 *   - Backend-Idempotenz: gleicher Idempotency-Key zweimal → identische
 *     Antwort, keine doppelte Ausgabe (Tabelle `idempotency_keys`, TTL 24 h).
 *   - UI: offline gebuchte Tresen-Aktionen landen in der Warteschlange
 *     (Banner „Offline – N Änderungen in Warteschlange") und werden beim
 *     nächsten Online-Moment automatisch synchronisiert.
 *   - Konflikte: serverseitig abgelehnte Sync-Einträge (z. B. Bändchen
 *     ist inzwischen ausgegeben) werden im Banner markiert und können
 *     verworfen werden.
 *   - Service Worker: GET-/api-Antworten offline lesbar (network-first,
 *     Cache-Fallback).
 *
 * Nummernfenster: 4_000_000er-Bereich ( kollidiert nicht mit anderen Specs).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Nummern-/Namensfenster, wechselt pro Lauf. Jeder Test bekommt ein
// eigenes, fest versetztes Fenster (4,0M / 4,2M / 4,4M), damit sich Tests
// innerhalb eines Laufs nicht in die Quere kommen (Kollisionsfreiheit zu
// anderen Specs: 500k/600k/700k/800k/900k/3M sind belegt).
const jitter = Math.floor(Date.now() / 1000) % 100_000;
const BASES: Record<number, number> = {
  1: 4_000_000 + jitter,
  2: 4_200_000 + jitter,
  3: 4_400_000 + jitter,
};

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function apiLogin(request: APIRequestContext, username = E2E_USER, password = E2E_PASS): Promise<string> {
  const res = await request.post(`${API}/login`, {
    form: { username, password },
  });
  expect(res.status(), 'Login fehlgeschlagen').toBe(200);
  const body = await res.json();
  expect(body.access_token, 'Kein Token im Login-Response').toBeTruthy();
  return body.access_token;
}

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

/** Legt ein Nummernkreis-Fenster mit n Bändchen an und liefert die IDs. */
let rangeCounter = 0;
async function createBands(request: APIRequestContext, token: string, count: number, base: number): Promise<number[]> {
  const headers = authHeaders(token);
  rangeCounter += 1;
  const rangeRes = await request.post(`${API}/ranges`, {
    headers,
    data: { name: `R7-Kreis-${base}-${rangeCounter}-${Date.now()}`, range_start: base, range_end: base + count - 1 },
  });
  expect(rangeRes.status()).toBe(200);
  const range: any = await rangeRes.json();

  const bandsRes = await request.post(`${API}/ranges/${range.id}/bands`, { headers });
  expect(bandsRes.status()).toBe(200);

  const listRes = await request.get(`${API}/bands`, { headers });
  expect(listRes.status()).toBe(200);
  const bands: any[] = await listRes.json();
  return bands
    .filter((b) => b.number >= base && b.number < base + count)
    .sort((a, b) => a.number - b.number)
    .map((b) => b.id);
}

/** Sucht eine Bändchen-Zeile in der Tabelle. */
function bandRow(page: Page, number: number) {
  return page.locator('tr').filter({ has: page.getByText(String(number), { exact: true }) });
}

/** Bucht ein Bändchen über den UI-Dialog (Ausgabe-Flow). */
async function issueViaUi(page: Page, number: number, personName: string) {
  const row = bandRow(page, number);
  await row.getByRole('button', { name: 'Ausgeben' }).click();
  await page.fill('#issue-person', personName);
  await page.click('#issue-save-button');
}

test.describe('Runde 7: Offline-Modus', () => {
  test.describe.configure({ mode: 'serial' });

  // ------------------------------------------------------------------
  // Backend: Idempotency-Key (keine Duplikate bei doppeltem Sync)
  // ------------------------------------------------------------------
  test('1. Idempotency-Key verhindert doppelte Ausgabe', async ({ request }) => {
    const base = BASES[1];
    const token = await apiLogin(request);
    const headers = authHeaders(token);
    const [bandId] = await createBands(request, token, 1, base);

    const idemKey = `e2e-r7-${base}-${Date.now()}`;
    const payload = { person_name: `R7Idem-${base}` };

    // Erste Ausgabe mit Schlüssel → 200.
    const res1 = await request.post(`${API}/bands/${bandId}/issue`, {
      headers: { ...headers, 'Idempotency-Key': idemKey },
      data: payload,
    });
    expect(res1.status()).toBe(200);
    const body1 = await res1.json();
    expect(body1.id, 'Issue-ID fehlt in der Antwort').toBeGreaterThan(0);
    expect(body1.band_id).toBe(bandId);

    // Zweiter Versuch mit gleichem Schlüssel → replayte Antwort, keine
    // erneute Aktion (Backend liefert die gespeicherte Antwort zurück).
    const res2 = await request.post(`${API}/bands/${bandId}/issue`, {
      headers: { ...headers, 'Idempotency-Key': idemKey },
      data: payload,
    });
    expect(res2.status()).toBe(200);
    const body2 = await res2.json();
    expect(body2, 'Replay-Antwort weicht ab').toEqual(body1);

    // Kein Duplikat: genau ein ISSUE-Ereignis für dieses Bändchen.
    const auditRes = await request.get(`${API}/audit-log?action=band.issue&limit=500`, { headers });
    expect(auditRes.status()).toBe(200);
    const audit: any = await auditRes.json();
    const issues = (audit.items || []).filter((e: any) => e.entity_id === bandId);
    expect(issues.length, 'Doppelte Ausgabe erzeugt – Idempotency wirkt nicht').toBe(1);

    // Ein drittes Mal ohne Schlüssel schlägt fehl (Bändchen ist ausgegeben).
    const res3 = await request.post(`${API}/bands/${bandId}/issue`, { headers, data: payload });
    expect(res3.status()).toBe(400);
  });

  // ------------------------------------------------------------------
  // UI: Offline-Warteschlange → Online-Sync
  // ------------------------------------------------------------------
  test('2. Offline gebuchte Ausgabe wird beim Online-Kommen synchronisiert', async ({ page, context, request }) => {
    const base = BASES[2];
    const token = await apiLogin(request);
    const [bandId] = await createBands(request, token, 1, base);
    const number = (await (await request.get(`${API}/bands/${bandId}`, { headers: authHeaders(token) })).json()).number;

    await ensureLoggedIn(page);
    await page.goto('/bands');
    await expect(bandRow(page, number)).toBeVisible({ timeout: 10_000 });

    // offline schalten → Ausgabe wird gebucht, landet aber in der Queue
    await context.setOffline(true);
    await issueViaUi(page, number, `R7Offline-${base}`);

    // Banner zeigt die Warteschlange
    const banner = page.locator('#offline-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('1');
    await expect(banner).toContainText('Warteschlange');

    // Server weiß noch nichts vom Offline-Buchen
    const beforeRes = await request.get(`${API}/bands/${bandId}`, { headers: authHeaders(token) });
    expect((await beforeRes.json()).status).toBe('verfügbar');

    // online → Sync-Worker sendet die Queue sofort
    await context.setOffline(false);
    await expect(banner).toBeHidden({ timeout: 15_000 });

    // Bändchen ist jetzt ausgegeben
    await expect
      .poll(async () => {
        const res = await request.get(`${API}/bands/${bandId}`, { headers: authHeaders(token) });
        return (await res.json()).status;
      }, { timeout: 15_000 })
      .toBe('ausgegeben');
  });

  // ------------------------------------------------------------------
  // UI: Konflikt-Markierung (Server-Stand gewinnt)
  // ------------------------------------------------------------------
  test('3. Doppelte Offline-Ausgabe → zweiter Eintrag wird als Konflikt markiert', async ({ page, context, request }) => {
    const base = BASES[3];
    const token = await apiLogin(request);
    const [bandId] = await createBands(request, token, 1, base);
    const number = (await (await request.get(`${API}/bands/${bandId}`, { headers: authHeaders(token) })).json()).number;

    await ensureLoggedIn(page);
    await page.goto('/bands');
    await expect(bandRow(page, number)).toBeVisible({ timeout: 10_000 });

    await context.setOffline(true);
    // Zweimal dasselbe Bändchen offline „ausgeben" (Tabelle zeigt noch
    // „Verfügbar", weil offline nichts am Server ändert)
    await issueViaUi(page, number, `R7Konflikt-${base}`);
    await issueViaUi(page, number, `R7Konflikt-${base}`);
    await expect(page.locator('#offline-banner')).toContainText('2', { timeout: 10_000 });

    // online → erster Eintrag wird akzeptiert, zweiter wird vom Server
    // abgelehnt (400 „Band ist nicht verfügbar") → Konflikt
    await context.setOffline(false);
    const toggle = page.locator('#offline-conflicts-toggle');
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    await expect(toggle).toContainText('1');

    // Konflikt Liste öffnen und verwerfen
    await toggle.click();
    const discard = page.getByRole('button', { name: 'Verwerfen' });
    await expect(discard).toHaveCount(1);
    await discard.click();

    // Banner ist weg (online, keine Pending-, keine Konflikte)
    await expect(page.locator('#offline-banner')).toBeHidden({ timeout: 10_000 });

    // Genau eine Ausgabe auf dem Server
    await expect
      .poll(async () => {
        const res = await request.get(`${API}/bands/${bandId}`, { headers: authHeaders(token) });
        return (await res.json()).status;
      }, { timeout: 15_000 })
      .toBe('ausgegeben');
    const auditRes = await request.get(`${API}/audit-log?action=band.issue&limit=500`, { headers: authHeaders(token) });
    const audit: any = await auditRes.json();
    const issues = (audit.items || []).filter((e: any) => e.entity_id === bandId);
    expect(issues.length).toBe(1);
  });

  // ------------------------------------------------------------------
  // Service Worker: GET-/api-Cache (offline lesbare Lesedaten)
  // ------------------------------------------------------------------
  test('4. Service Worker hält GET-Antworten offline bereit', async ({ page, context }) => {
    await ensureLoggedIn(page);
    await page.goto('/bands');
    await expect(page.locator('table').first()).toBeVisible({ timeout: 10_000 });

    // Auf Aktivierung des Service Workers warten (Registrierung läuft on load)
    await page.waitForFunction(
      () => navigator.serviceWorker?.controller !== null && navigator.serviceWorker?.controller !== undefined,
      undefined,
      { timeout: 15_000 },
    );

    // offline → Reload: App-Shell und gecachte API-Daten kommen aus dem Cache
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('table').first()).toBeVisible({ timeout: 15_000 });

    // Die Tabelle zeigt die gecachten Bändchen (network-first → Cache-Fallback)
    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 10_000 });
  });
});
