import { test, expect } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * E2E-Test: Runde 4 – Exporte, Import & Datenhaltung
 * (Punkte 15, 16, 17, 18, 22, 23, 24, 45)
 *
 *   - 17: XLSX-Export (GET /api/export.xlsx und /api/export?format=xlsx)
 *   - 18: PDF-Berichte (Tage/Wochen, ?token=-Auth für window.open)
 *   - 22: XLSX-Import (Export-Rundgang: export.xlsx → Personen-Import)
 *   - 23: Import-Dry-Run (Vorschau speichert nichts) + UI-Vorschau
 *   - 24: Manuelles Backup (POST /api/backup/run), Aufbewahrung, healthz
 *   - 45: Integritätsprüfung (POST /api/integrity/check)
 *   - 15/16: Nextcloud-Upload gegen Mock-WebDAV + settings-Reset
 *   - UI: Dashboard-Buttons (XLSX, Tages-/Wochenbericht), Health-Footer
 *
 * Namensfenster ist zeitbasiert (gleiches Muster wie die anderen Specs).
 */

const API = 'http://localhost:8000/api';
import { E2E_USER, E2E_PASS } from './credentials';
import { ensureFirstUser } from './helpers';

const base = 800000 + (Math.floor(Date.now() / 1000) % 100_000);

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

async function putSettings(request: APIRequestContext, token: string, settings: Record<string, unknown>) {
  const res = await request.put(`${API}/settings`, {
    headers: authHeaders(token),
    data: { settings },
  });
  expect(res.status(), `PUT /settings: ${JSON.stringify(await res.json().catch(() => null))}`).toBe(200);
}

// ---------------------------------------------------------------------------
// Mock-WebDAV-Server (Nextcloud-Sink) für die Upload-Tests
// ---------------------------------------------------------------------------

let webdav: Server;
let webdavPort = 0;
const webdavPuts: { url: string; auth: string; size: number }[] = [];

test.beforeAll(async ({ request }) => {
  await ensureFirstUser(request);
  await new Promise<void>((resolve, reject) => {
    webdav = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        if (req.method === 'PUT') {
          webdavPuts.push({
            url: req.url || '',
            auth: (req.headers.authorization as string) || '',
            size: body.length,
          });
        }
        res.writeHead(req.method === 'PROPFIND' ? 207 : 201, { 'Content-Type': 'application/xml' });
        res.end('<d:response xmlns:d="DAV:"/>');
      });
    });
    webdav.once('error', reject);
    webdav.listen(0, '127.0.0.1', () => {
      webdavPort = (webdav.address() as AddressInfo).port;
      resolve();
    });
  });
});

test.afterAll(() => {
  webdav?.close();
});

test.afterEach(async ({ request }) => {
  // Nextcloud-Konfiguration zurücksetzen (Test-Isolation)
  try {
    const token = await apiLogin(request);
    await putSettings(request, token, {
      'nextcloud.enabled': false,
      'nextcloud.url': null,
      'nextcloud.folder': null,
      'nextcloud.token': null,
    });
  } catch { /* Login kann mangels Server fehlen – nicht kritisch */ }
});

// ---------------------------------------------------------------------------
// API-Tests
// ---------------------------------------------------------------------------

test('XLSX-Export liefert eine gültige Office-Datei (Punkt 17)', async ({ request }) => {
  const token = await apiLogin(request);
  const res = await request.get(`${API}/export.xlsx`, { headers: authHeaders(token) });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('spreadsheetml');
  const buf = Buffer.from(await res.body());
  // ZIP-Magie: XLSX ist ein ZIP-Container
  expect(buf.subarray(0, 4).toString('hex')).toBe('504b0304');

  // Auch über den allgemeinen Export-Endpunkt (/api/export?format=xlsx)
  const res2 = await request.get(`${API}/export?format=xlsx`, { headers: authHeaders(token) });
  expect(res2.status()).toBe(200);
  const buf2 = Buffer.from(await res2.body());
  expect(buf2.subarray(0, 4).toString('hex')).toBe('504b0304');
});

test('PDF-Berichte: Tages- und Wochenbericht (Punkt 18)', async ({ request }) => {
  const token = await apiLogin(request);
  for (const kind of ['daily', 'weekly']) {
    const res = await request.get(`${API}/reports/${kind}.pdf`, { headers: authHeaders(token) });
    expect(res.status(), `${kind}.pdf`).toBe(200);
    expect(res.headers()['content-type']).toContain('application/pdf');
    const buf = Buffer.from(await res.body());
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    // Mit ?token=-Auth (für window.open aus dem UI)
    const res2 = await request.get(`${API}/reports/${kind}.pdf?token=${token}`);
    expect(res2.status(), `${kind}.pdf?token=`).toBe(200);
  }
  // Ungültiger Token → 401
  const bad = await request.get(`${API}/reports/daily.pdf?token=quatsch`);
  expect(bad.status()).toBe(401);
});

test('Import-Dry-Run prüft ohne zu speichern (Punkte 22/23)', async ({ request }) => {
  const token = await apiLogin(request);
  const csv = [
    'Nachname;Vorname;Geb.-Datum;E-Mail',
    `E2E4-Dry-${base};Test;01.02.1990;e2e4@example.org`,
    `;-Leerzeile;,`,
    `E2E4-Dry2-${base};`,
  ].join('\n');

  // Dry-Run: liefert Vorschau {total, valid, invalid, preview}
  const res = await request.post(`${API}/persons/import?dry_run=1`, {
    headers: authHeaders(token),
    multipart: { file: { name: 'e2e.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf-8') } },
  });
  expect(res.status()).toBe(200);
  const preview: any = await res.json();
  expect(preview.total).toBe(3);
  expect(preview.valid).toBe(2);
  expect(preview.invalid.length).toBe(1);
  expect(preview.invalid[0].zeile).toBe(3); // Zeile ohne Nachname
  expect(preview.preview.some((r: any) => r.nachname === `E2E4-Dry-${base}`)).toBeTruthy();

  // Nach Dry-Run darf nichts gespeichert sein
  const persons = await (await request.get(`${API}/persons`, { headers: authHeaders(token) })).json();
  expect(persons.some((p: any) => p.surname === `E2E4-Dry-${base}`)).toBeFalsy();

  // Echter Import legt die gültigen Zeilen an (XLSX-Erkennung greift nicht)
  const real = await request.post(`${API}/persons/import`, {
    headers: authHeaders(token),
    multipart: { file: { name: 'e2e.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf-8') } },
  });
  expect(real.status()).toBe(200);
  const after = await (await request.get(`${API}/persons`, { headers: authHeaders(token) })).json();
  expect(after.some((p: any) => p.surname === `E2E4-Dry-${base}`)).toBeTruthy();
  expect(after.some((p: any) => p.surname === `E2E4-Dry2-${base}`)).toBeTruthy();
});

test('XLSX-Import: Export-Rundgang (Punkt 22)', async ({ request }) => {
  const token = await apiLogin(request);
  // Eigenen XLSX-Export mit neuer Person erzeugen und zurück importieren
  const csv = `Nachname;Vorname\nE2E4-Xlsx-${base};Xlsx-Person`;
  const up = await request.post(`${API}/persons/import`, {
    headers: authHeaders(token),
    multipart: { file: { name: 'src.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf-8') } },
  });
  expect(up.status()).toBe(200);

  const res = await request.get(`${API}/export.xlsx`, { headers: authHeaders(token) });
  expect(res.status()).toBe(200);
  const xlsx = Buffer.from(await res.body());

  // XLSX ohne Nachnamen-Spalte → 400 (schöner Fehler statt Crash)
  const dry = await request.post(`${API}/persons/import?dry_run=1`, {
    headers: authHeaders(token),
    multipart: { file: { name: 'export.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx } },
  });
  expect(dry.status()).toBe(200); // Personen-Blatt hat Nachname-Spalte → Vorschau klappt
  const preview: any = await dry.json();
  expect(preview.total).toBeGreaterThan(0);
});

test('Manuelles Backup + Integrität + healthz (Punkte 24/45/49)', async ({ request }) => {
  const token = await apiLogin(request);

  const bak = await request.post(`${API}/backup/run`, { headers: authHeaders(token) });
  expect(bak.status()).toBe(200);
  const info: any = await bak.json();
  expect(info.path).toContain('backups');
  expect(info.retention_days).toBeGreaterThan(0);

  const integ = await request.post(`${API}/integrity/check`, { headers: authHeaders(token) });
  expect(integ.status()).toBe(200);
  const check: any = await integ.json();
  expect(check.ok).toBeTruthy();

  const health = await (await request.get('http://localhost:8000/healthz')).json();
  expect(health.db).toBe('ok');
  expect(health.last_backup, 'healthz last_backup fehlt nach manuellem Backup').toBeTruthy();
});

test('Nextcloud-Upload gegen Mock-WebDAV (Punkte 15/16)', async ({ request }) => {
  test.skip(webdavPort === 0, 'Mock-WebDAV läuft nicht');
  const token = await apiLogin(request);
  // Konfiguration auf den Mock-Server zeigen
  await putSettings(request, token, {
    'nextcloud.enabled': true,
    'nextcloud.url': `http://127.0.0.1:${webdavPort}/remote.php/dav/files/e2e`,
    'nextcloud.folder': '/drehkreuz-e2e',
    'nextcloud.token': `e2e-token-${base}`,
  });
  // Der Upload-Endpunkt erwartet lokale Export-Dateien; der Scheduler schreibt
  // sie erst nach 30 min Idle – für den Test schnell eine Platzhalter-Datei anlegen.
  const exportDir = path.resolve(__dirname, '..', '..', 'backend', 'export');
  mkdirSync(exportDir, { recursive: true });
  const jsonFile = path.join(exportDir, 'export.json');
  writeFileSync(jsonFile, JSON.stringify([{ number: 'e2e', status: 'verfügbar' }]), 'utf-8');
  webdavPuts.length = 0;

  const res = await request.post(`${API}/nextcloud/upload`, { headers: authHeaders(token) });
  expect(res.status(), `Upload: ${JSON.stringify(await res.json().catch(() => null))}`).toBe(200);
  const body: any = await res.json();
  expect(body.files.length).toBeGreaterThan(0);

  // Mock-Server hat PUTs mit Bearer-Token gesehen
  await new Promise((r) => setTimeout(r, 200));
  expect(webdavPuts.length).toBeGreaterThan(0);
  expect(webdavPuts.every((p) => p.auth === `Bearer e2e-token-${base}`)).toBeTruthy();
  expect(webdavPuts.some((p) => p.url.includes('/drehkreuz-e2e/'))).toBeTruthy();
});

// ---------------------------------------------------------------------------
// UI-Tests
// ---------------------------------------------------------------------------

test('Dashboard: XLSX- und PDF-Export-Buttons + Health-Footer', async ({ page }) => {
  await page.goto('/login');
  await page.fill('#username', E2E_USER);
  await page.fill('#password', E2E_PASS);
  await page.click('#login-button');
  await page.waitForURL('**/dashboard');

  await expect(page.locator('#export-xlsx-button')).toBeVisible();
  await expect(page.locator('#report-daily-button')).toBeVisible();
  await expect(page.locator('#report-weekly-button')).toBeVisible();

  // XLSX-Download löst einen Download aus
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('#export-xlsx-button'),
  ]);
  expect(download.suggestedFilename()).toBe('export.xlsx');

  // Health-Footer zeigt Backup-Status
  await page.reload();
  await page.waitForURL('**/dashboard');
  const footer = page.locator('#dashboard-health');
  await expect(footer).toContainText(/Backup/i);
});

test('Import-Seite: Vorschau-Button zeigt Zusammenfassung (Punkt 23)', async ({ page }) => {
  await page.goto('/login');
  await page.fill('#username', E2E_USER);
  await page.fill('#password', E2E_PASS);
  await page.click('#login-button');
  await page.waitForURL(/dashboard|people/);
  await page.goto('/people/import');

  await expect(page.locator('#import-file')).toBeVisible();
  await expect(page.locator('#import-preview-button')).toBeVisible();

  // Datei auswählen und Vorschau starten
  const csv = `Nachname;Vorname\nE2E4-UI-${base};UI-Person\n;Leer,`;
  await page.setInputFiles('#import-file', {
    name: 'e2e-ui.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv, 'utf-8'),
  });
  await page.click('#import-preview-button');
  const preview = page.locator('#import-preview');
  await expect(preview).toBeVisible({ timeout: 15000 });
  await expect(preview).toContainText('2 Zeilen gesamt');
  await expect(preview).toContainText('1 gültig');
  await expect(preview).toContainText('1 ungültig');
});