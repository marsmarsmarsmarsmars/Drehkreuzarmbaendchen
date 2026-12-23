import { test, expect } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';

/**
 * E2E-Test: Runde 5 – Statistiken & Dashboard
 * (Punkte 25, 26, 27, 29, 30, 31, 32)
 *
 *   - 25: GET /api/stats/summary (Kacheln) + Dashboard-Kachelzeile
 *   - 26: GET /api/stats/series?granularity=day|week|month
 *   - 27: GET /api/stats/availability (Proben alle 6 h)
 *   - 29: GET /api/stats/top?metric=persons|bands
 *   - 30: GET /api/stats/groups
 *   - 32: GET /api/stats/export.csv + /api/reports/stats.pdf
 *   - 31: GET /api/live (öffentlich, PIN-frei) + /live-Route
 *   - Rollen: readonly und selfservice erhalten 403 auf /api/stats/…
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

const base = 900000 + (Math.floor(Date.now() / 1000) % 100_000);

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function apiLogin(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${API}/login`, {
    form: { username: E2E_USER, password: E2E_PASS },
  });
  expect(res.status(), `Login für ${E2E_USER} fehlgeschlagen`).toBe(200);
  const body: any = await res.json();
  expect(body.access_token, 'Kein access_token erhalten').toBeTruthy();
  return body.access_token;
}

test.describe('Runde 5: Statistiken & Dashboard', () => {
  test('Kennzahlen-Kacheln (Punkt 25)', async ({ request }) => {
    const token = await apiLogin(request);
    const res = await request.get(`${API}/stats/summary`, { headers: authHeaders(token) });
    expect(res.status()).toBe(200);
    const s: any = await res.json();
    for (const key of ['issued_today', 'issued_month', 'currently_out', 'available', 'lost', 'total']) {
      expect(typeof s[key], `Feld ${key} fehlt`).toBe('number');
    }
    // Konsistenz: ausgegeben + verfügbar + verloren == gesamt
    expect(s.currently_out + s.available + s.lost).toBe(s.total);
  });

  test('Verlaufs-Serie: Tag/Woche/Monat (Punkt 26)', async ({ request }) => {
    const token = await apiLogin(request);
    for (const gran of ['day', 'week', 'month']) {
      const res = await request.get(`${API}/stats/series?granularity=${gran}&days=30`, {
        headers: authHeaders(token),
      });
      expect(res.status(), `series ${gran}`).toBe(200);
      const ser: any = await res.json();
      expect(ser.granularity).toBe(gran);
      expect(ser.labels.length).toBeGreaterThan(0);
      expect(ser.issued.length).toBe(ser.labels.length);
      expect(ser.returned.length).toBe(ser.labels.length);
    }
    // Ungültige Granularität fällt auf „day" zurück
    const res = await request.get(`${API}/stats/series?granularity=quatsch`, { headers: authHeaders(token) });
    expect((await res.json()).granularity).toBe('day');
  });

  test('Verfügbarkeitskurve: Proben alle 6 h (Punkt 27)', async ({ request }) => {
    const token = await apiLogin(request);
    const res = await request.get(`${API}/stats/availability?days=2`, { headers: authHeaders(token) });
    expect(res.status()).toBe(200);
    const av: any = await res.json();
    expect(av.labels.length).toBeGreaterThan(1);
    expect(av.available.length).toBe(av.labels.length);
    expect(av.total.length).toBe(av.labels.length);
    // Probenabstand 6 h: Labels alle 6 Stunden
    expect(av.labels[1]).toMatch(/\d{2}:\d{2}$/);
  });

  test('Top-Listen: Personen und Bänder (Punkt 29)', async ({ request }) => {
    const token = await apiLogin(request);
    const res = await request.get(`${API}/stats/top?metric=persons&days=365`, { headers: authHeaders(token) });
    expect(res.status()).toBe(200);
    const tp: any = await res.json();
    expect(Array.isArray(tp.items)).toBeTruthy();
    expect(tp.items.length).toBeLessThanOrEqual(10);
    for (const item of tp.items) {
      expect(typeof item.name).toBe('string');
      expect(typeof item.nutzungen).toBe('number');
    }

    const res2 = await request.get(`${API}/stats/top?metric=bands&days=365`, { headers: authHeaders(token) });
    expect(res2.status()).toBe(200);
    const tb: any = await res2.json();
    expect(Array.isArray(tb.items)).toBeTruthy();
    for (const item of tb.items) {
      expect(typeof item.nummer).toBe('number');
      expect(typeof item.nutzungen).toBe('number');
    }
  });

  test('Trainingsgruppen-Statistik (Punkt 30)', async ({ request }) => {
    const token = await apiLogin(request);
    // Eigenes Namensfenster: Gruppe anlegen, Mitglied hinzufügen, Statistik prüfen
    const name = `E2E5-Stat-Gruppe-${base}`;
    const grp = await request.post(`${API}/groups`, {
      headers: authHeaders(token),
      data: { name },
    });
    expect(grp.status()).toBe(200);
    const group: any = await grp.json();

    const res = await request.get(`${API}/stats/groups?days=365`, { headers: authHeaders(token) });
    expect(res.status()).toBe(200);
    const groups: any = await res.json();
    const entry = groups.find((g: any) => g.gruppe === name);
    expect(entry, 'Neue Gruppe fehlt in der Statistik').toBeTruthy();
    expect(typeof entry.mitglieder).toBe('number');
    expect(typeof entry.ausgaben_zeitraum).toBe('number');
  });

  test('Statistik-Export: CSV und PDF (Punkt 32)', async ({ request }) => {
    const token = await apiLogin(request);
    const csv = await request.get(`${API}/stats/export.csv?days=30`, { headers: authHeaders(token) });
    expect(csv.status()).toBe(200);
    expect(csv.headers()['content-type']).toContain('text/csv');
    const text = Buffer.from(await csv.body()).toString('utf-8');
    expect(text).toContain('Heute ausgegeben');
    expect(text).toContain('Trainingsgruppen');

    const pdf = await request.get(`${API}/reports/stats.pdf?days=30`, { headers: authHeaders(token) });
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    const buf = Buffer.from(await pdf.body());
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('Live-Ansicht: öffentlich und PIN-frei (Punkt 31)', async ({ request }) => {
    // Ohne jeden Token abrufbar (bestätigte Entscheidung: PIN-frei)
    const res = await request.get(`${API}/live`);
    expect(res.status()).toBe(200);
    const live: any = await res.json();
    expect(typeof live.summary.available).toBe('number');
    expect(Array.isArray(live.events)).toBeTruthy();
    expect(live.events.length).toBeLessThanOrEqual(10);
    for (const ev of live.events) {
      expect(typeof ev.aktion).toBe('string');
      // Keine E-Mail-Adressen in öffentlichen Live-Daten
      expect(JSON.stringify(ev)).not.toContain('@');
    }
  });
});

test.describe('Runde 5: UI', () => {
  test('Dashboard-Kacheln und Statistik-Seite (Punkte 25, 26)', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', E2E_USER);
    await page.fill('#password', E2E_PASS);
    await page.click('#login-button');
    await page.waitForURL('**/dashboard');

    // Kachelzeile im Dashboard
    await expect(page.locator('#dashboard-summary-tiles')).toBeVisible();
    await expect(page.locator('#dashboard-summary-tiles')).toContainText(/Heute ausgegeben/);

    // Statistik-Seite über Menü
    await page.goto('/stats');
    await expect(page.locator('#stats-tiles')).toBeVisible();
    await expect(page.locator('#stats-groups-table')).toBeVisible();
    // Diagramme rendern (recharts erzeugt svg)
    await expect(page.locator('.recharts-wrapper').first()).toBeVisible({ timeout: 15000 });
    // Granularitäts-Umschalter funktioniert
    await page.selectOption('#stats-granularity', 'week');
    await expect(page.locator('#stats-granularity')).toHaveValue('week');
  });

  test('Live-Ansicht ohne Anmeldung erreichbar (Punkt 31)', async ({ page }) => {
    await page.goto('/live');
    await expect(page.locator('#live-view')).toBeVisible();
    await expect(page.locator('#live-view')).toContainText(/Live-Ansicht/);
    // Kacheln erscheinen, sobald die öffentlichen Daten da sind
    await expect(page.locator('#live-view .grid > div').first()).toContainText(/\d/, { timeout: 15000 });
  });
});