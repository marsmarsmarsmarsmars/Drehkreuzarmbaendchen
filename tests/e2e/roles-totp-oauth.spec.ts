import { test, expect, Page } from '@playwright/test';
import { createServer } from 'node:http';
import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';

/**
 * E2E-Test: Runde 2 – Sicherheit & Rollen (Punkte 10, 9, 8)
 *
 *   1. Rollen: readonly liest nur, staff schreibt Tresen-Workflows
 *   2. Legacy-Rolle "user" wird zu "staff" normalisiert
 *   3. UI: Nutzer-Anlage bietet drei Rollen an
 *   4. TOTP: Admin-Pflicht erzwingt Einrichtung beim Login (API-Flow)
 *   5. UI: UsersList zeigt 2FA-Status, Admin kann 2FA deaktivieren
 *   6. OAuth/OIDC: Mock-IdP – Login lege einen Mitarbeiter (staff) an
 *   7. OAuth/OIDC: Admin-Identen-Liste macht den OAuth-User zum Admin
 *
 * Der Mock-IdP (Punkt 8) ist ein lokaler HTTP-Server mit RS256-Signatur –
 * die backend-seitige Prüfung (oidc.py, reines Python) wird gegeneinander
 * verifiziert. TOTP-Codes werden im Test selbst berechnet (HMAC-SHA1).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Namensfenster: wechselt alle Sekunden (gleiches Muster wie settings-audit)
const base = 500000 + (Math.floor(Date.now() / 1000) % 200000) * 10;
const READONLY_USERNAME = `e2e-r2-ro-${base}`;
const STAFF_USERNAME = `e2e-r2-staff-${base}`;
const LEGACY_USERNAME = `e2e-r2-legacy-${base}`;
const TEST_PASSWORD = 'e2epass';
const OAUTH_USERNAME = `e2e-oauth-${base}`;
const OAUTH_SUB = `e2e-sub-${base}`;
const OAUTH_EMAIL = `e2e-oauth-${base}@example.org`;

// ---------------------------------------------------------------------------
// TOTP-Code berechnen (RFC 6238, HMAC-SHA1, 30-Sekreten-Schritt)
// ---------------------------------------------------------------------------

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpCode(secret: string, at: number = Date.now()): string {
  const key = base32Decode(secret);
  const counter = Math.floor(at / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(0, 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      (hmac[offset + 1] << 16) |
      (hmac[offset + 2] << 8) |
      hmac[offset + 3]) % 1_000_000;
  return code.toString().padStart(6, '0');
}

// ---------------------------------------------------------------------------
// Mock-OIDC-Provider (Punkt 8): Discovery, JWKS, /authorize, /token
// ---------------------------------------------------------------------------

function b64url(input: Buffer | string): string {
  return Buffer.from(input as any).toString('base64url');
}

type MockIdp = { base: string; server: HttpServer; stop: () => Promise<void> };

function startMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubJwk = publicKey.export({ format: 'jwk' }) as { n?: string; e?: string };
  let issuerBase = '';

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', `http://localhost`);
    issuerBase = `http://localhost:${(server.address() as AddressInfo).port}`;

    if (url.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer: issuerBase,
          jwks_uri: `${issuerBase}/jwks`,
          authorization_endpoint: `${issuerBase}/authorize`,
          token_endpoint: `${issuerBase}/token`,
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256'],
        }),
      );
      return;
    }
    if (url.pathname === '/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          keys: [
            {
              kty: 'RSA',
              use: 'sig',
              alg: 'RS256',
              kid: 'e2e-key',
              n: pubJwk.n,
              e: pubJwk.e,
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === '/authorize') {
      // simulation: sofortige Genehmigung, Code + State werden zurückgegeben
      const redirectUri = url.searchParams.get('redirect_uri') || '';
      const state = url.searchParams.get('state') || '';
      const target = redirectUri + (redirectUri.includes('?') ? '&' : '?') +
        `code=e2e-auth-code&state=${encodeURIComponent(state)}`;
      res.writeHead(302, { Location: target });
      res.end();
      return;
    }
    if (url.pathname === '/token') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const form = new URLSearchParams(body);
        const clientId = form.get('client_id') || 'unknown';
        const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'e2e-key' }));
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          sub: OAUTH_SUB,
          iss: issuerBase,
          aud: clientId,
          exp: now + 300,
          iat: now,
          preferred_username: OAUTH_USERNAME,
          email: OAUTH_EMAIL,
          name: 'E2E OAuth Nutzer',
        };
        const payload = b64url(JSON.stringify(claims));
        const signer = createSign('sha256');
        signer.update(`${header}.${payload}`);
        const sig = signer.sign(privateKey).toString('base64url');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: 'e2e-mock-access-token',
            token_type: 'Bearer',
            id_token: `${header}.${payload}.${sig}`,
          }),
        );
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        base: `http://localhost:${port}`,
        server,
        stop: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Login-Helfer
// ---------------------------------------------------------------------------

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

/** Admin-Login über die API; wirft, wenn unexpected Antwort kommt. */
async function apiLoginFetch(username: string, password: string): Promise<string> {
  const res = await fetch(`${API}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }).toString(),
  });
  expect(res.status, 'API-Login fehlgeschlagen').toBe(200);
  const body: any = await res.json();
  expect(body.access_token, 'Kein Token in der API-Antwort').toBeTruthy();
  return body.access_token;
}

/** Browser-Session verwerfen (best effort – localStorage kann während einer
 * laufenden Navigation vorübergehend unzugänglich sein). */
async function clearBrowserSession(page: Page): Promise<void> {
  try {
    await page.evaluate(() => localStorage.clear());
  } catch {
    // Cleanup ist nicht kritisch: der nächste Test meldet sich eh frisch an
  }
}

test.describe('Runde 2: Rollen, TOTP-Zwei-Faktor, OAuth/OIDC', () => {
  test.describe.configure({ mode: 'serial' });

  let mockIdp: MockIdp | null = null;
  let adminTotpSecret: string | null = null;

  test.afterAll(async () => {
    // Sandbox wiederherstellen: 2FA-Pflicht aus, OIDC-Konfiguration leer,
    // Testnutzer entfernen. Funktioniert auch, wenn ein Test mitten drin
    // scheitert (TOTP-Setup-Flow wird dabei durchlaufen).
    try {
      const loginRes = await fetch(`${API}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: E2E_USER, password: E2E_PASS }).toString(),
      });
      const body: any = await loginRes.json();
      let token = body.access_token;
      if (!token && body.pending_token) {
        // 2FA-Pflicht aktiv: Einrichtungs-Flow durchlaufen, dann wieder löschen
        const startRes = await fetch(`${API}/totp/enroll/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pending_token: body.pending_token }),
        });
        const enroll: any = await startRes.json();
        const confirmRes = await fetch(`${API}/totp/enroll/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pending_token: body.pending_token,
            secret: enroll.secret,
            code: totpCode(enroll.secret),
          }),
        });
        token = (await confirmRes.json()).access_token;
      }
      if (token) {
        const headers = { Authorization: `Bearer ${token}` };
        // Admin-TOTP (falls vorhanden) deaktivieren
        const usersRes = await fetch(`${API}/users`, { headers });
        if (usersRes.ok) {
          const users: any[] = await usersRes.json();
          const admin = users.find((u) => u.username === E2E_USER);
          if (admin?.totp_enabled) {
            await fetch(`${API}/users/${admin.id}/totp/disable`, { method: 'POST', headers });
          }
          // Testnutzer aufräumen
          for (const name of [READONLY_USERNAME, STAFF_USERNAME, LEGACY_USERNAME, OAUTH_USERNAME]) {
            const victim = users.find((u) => u.username === name);
            if (victim) await fetch(`${API}/users/${victim.id}`, { method: 'DELETE', headers });
          }
        }
        // Settings zurücksetzen (2FA-Pflicht aus, OIDC leer)
        await fetch(`${API}/settings`, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            settings: {
              'security.totp_admin_required': null,
              'oidc.issuer': null,
              'oidc.client_id': null,
              'oidc.client_secret': null,
              'oidc.scopes': null,
              'oidc.redirect_uri': null,
              'oidc.admin_idents': null,
            },
          }),
        });
      }
    } catch {
      // Cleanup ist best effort
    }
    if (mockIdp) await mockIdp.stop();
  });

  test('1. Rollen: readonly liest nur, staff schreibt Tresen-Workflows', async ({ page, request }) => {
    const adminToken = await ensureLoggedIn(page);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // readonly + staff anlegen
    const roRes = await request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: READONLY_USERNAME, password: TEST_PASSWORD, role: 'readonly' },
    });
    expect([200, 201]).toContain(roRes.status());
    const roUser: any = await roRes.json();
    expect(roUser.role).toBe('readonly');

    const staffRes = await request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: STAFF_USERNAME, password: TEST_PASSWORD, role: 'staff' },
    });
    expect([200, 201]).toContain(staffRes.status());
    const staffUser: any = await staffRes.json();
    expect(staffUser.role).toBe('staff');

    try {
      // --- readonly: lesen ja, schreiben nein ---
      const roLogin = await request.post(`${API}/login`, {
        form: { username: READONLY_USERNAME, password: TEST_PASSWORD },
      });
      expect(roLogin.status()).toBe(200);
      const roToken = (await roLogin.json()).access_token;
      const roHeaders = { Authorization: `Bearer ${roToken}` };

      expect((await request.get(`${API}/persons`, { headers: roHeaders })).status()).toBe(200);
      expect((await request.get(`${API}/bands`, { headers: roHeaders })).status()).toBe(200);
      expect((await request.post(`${API}/persons`, { headers: roHeaders, data: { surname: 'Rolesonly' } })).status()).toBe(403);
      expect((await request.post(`${API}/bands/999999/issue`, { headers: roHeaders, data: {} })).status()).toBe(403);
      expect((await request.get(`${API}/users`, { headers: roHeaders })).status()).toBe(403);

      // --- staff: Tresen-Workflows ja, Admin-Bereiche nein ---
      const staffLogin = await request.post(`${API}/login`, {
        form: { username: STAFF_USERNAME, password: TEST_PASSWORD },
      });
      expect(staffLogin.status()).toBe(200);
      const staffToken = (await staffLogin.json()).access_token;
      const staffHeaders = { Authorization: `Bearer ${staffToken}` };

      // Person anlegen + bearbeiten
      const createRes = await request.post(`${API}/persons`, {
        headers: staffHeaders,
        data: { surname: `Staffmann-${base}`, given_name: 'Stef' },
      });
      expect([200, 201]).toContain(createRes.status());
      const newPerson: any = await createRes.json();
      expect((await request.put(`${API}/persons/${newPerson.id}`, { headers: staffHeaders, data: { surname: `Staffmann2-${base}` } })).status()).toBe(200);
      // Personen löschen bleibt Admin
      expect((await request.delete(`${API}/persons/${newPerson.id}`, { headers: staffHeaders })).status()).toBe(403);
      expect((await request.delete(`${API}/persons/${newPerson.id}`, { headers: adminHeaders })).status()).toBe(200);

      // CSV-Import (legacy DLRG-Spalten) darf auch staff
      const csv = [
        'DLRG-Manager-ID;Vorname;Nachname',
        `E2E-R2-${base};Import;Staffeur-${base}`,
      ].join('\n');
      const importRes = await request.post(`${API}/persons/import`, {
        headers: staffHeaders,
        multipart: { file: { name: 'import.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf-8') } },
      });
      expect([200, 201]).toContain(importRes.status());
      // importierte Person wieder entfernen (admin)
      const persons: any[] = await (await request.get(`${API}/persons`, { headers: adminHeaders })).json();
      const imported = persons.find((p) => p.uid === `E2E-R2-${base}`);
      expect(imported, 'Importierte Person fehlt').toBeTruthy();
      expect((await request.delete(`${API}/persons/${imported.id}`, { headers: adminHeaders })).status()).toBe(200);

      // Admin-Bereiche bleiben für staff gesperrt
      expect((await request.get(`${API}/users`, { headers: staffHeaders })).status()).toBe(403);
      expect((await request.get(`${API}/settings`, { headers: staffHeaders })).status()).toBe(403);
      expect((await request.get(`${API}/audit-log`, { headers: staffHeaders })).status()).toBe(403);
    } finally {
      for (const name of [READONLY_USERNAME, STAFF_USERNAME]) {
        const users: any[] = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
        const victim = users.find((u) => u.username === name);
        if (victim) await request.delete(`${API}/users/${victim.id}`, { headers: adminHeaders });
      }
    }
  });

  test('2. Legacy-Rolle "user" wird zu "staff" normalisiert', async ({ page, request }) => {
    const adminToken = await ensureLoggedIn(page);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    const res = await request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: LEGACY_USERNAME, password: TEST_PASSWORD, role: 'user' },
    });
    expect([200, 201]).toContain(res.status());
    const created: any = await res.json();
    expect(created.role).toBe('staff', 'Legacy-Rolle muss zu staff normalisiert werden');

    try {
      // Legacy-User (= staff) darf Personen anlegen
      const login = await request.post(`${API}/login`, {
        form: { username: LEGACY_USERNAME, password: TEST_PASSWORD },
      });
      const token = (await login.json()).access_token;
      expect((await request.post(`${API}/persons`, { headers: { Authorization: `Bearer ${token}` }, data: { surname: 'Legacyeur' } })).status()).toBe(200);
    } finally {
      const users: any[] = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
      const victim = users.find((u) => u.username === LEGACY_USERNAME);
      expect(victim, 'Legacy-User fehlt in der User-Liste').toBeTruthy();
      expect(victim.role).toBe('staff');
      await request.delete(`${API}/users/${victim.id}`, { headers: adminHeaders });
    }
  });

  test('3. UI: Nutzer-Anlage bietet die drei Rollen an', async ({ page }) => {
    await ensureLoggedIn(page);
    await page.goto('/users/create');
    await expect(page.locator('#new-user-role')).toBeVisible();
    const options = await page.locator('#new-user-role option').allTextContents();
    expect(options).toContain('Mitarbeiter');
    expect(options).toContain('Nur-Lesen');
    expect(options).toContain('Admin');
  });

  test('4. TOTP: Admin-Pflicht erzwingt Einrichtung beim Login', async ({ page, request }) => {
    const adminToken = await ensureLoggedIn(page);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    try {
      // Pflicht aktivieren
      const putRes = await request.put(`${API}/settings`, {
        headers: adminHeaders,
        data: { settings: { 'security.totp_admin_required': true } },
      });
      expect(putRes.status()).toBe(200);

      // Login → totp_setup_required + pending_token
      const loginRes = await request.post(`${API}/login`, {
        form: { username: E2E_USER, password: E2E_PASS },
      });
      expect(loginRes.status()).toBe(200);
      const login: any = await loginRes.json();
      expect(login.totp_setup_required).toBe(true);
      expect(login.access_token, 'Bei TOTP-Pflicht darf kein volles Token kommen').toBeFalsy();
      const pending = login.pending_token;
      expect(pending).toBeTruthy();

      // Einrichtung starten → Secret + QR-SVG
      const startRes = await request.post(`${API}/totp/enroll/start`, {
        headers: { 'Content-Type': 'application/json' },
        data: { pending_token: pending },
      });
      expect(startRes.status()).toBe(200);
      const enroll: any = await startRes.json();
      expect(enroll.secret).toBeTruthy();
      expect(enroll.otpauth_uri).toContain('otpauth://totp/');
      expect(enroll.qr_svg).toContain('<svg');
      adminTotpSecret = enroll.secret

      // falscher Code bei der Einrichtung → 400 (Secret wird nicht gespeichert)
      const wrongCode = String((parseInt(totpCode(enroll.secret), 10) + 1) % 1_000_000).padStart(6, '0');
      const wrongConfirm = await request.post(`${API}/totp/enroll/confirm`, {
        data: { pending_token: pending, secret: enroll.secret, code: wrongCode },
      });
      expect(wrongConfirm.status()).toBe(400);

      // richtigen Code bestätigen → volles Token
      const confirmRes = await request.post(`${API}/totp/enroll/confirm`, {
        data: { pending_token: pending, secret: enroll.secret, code: totpCode(enroll.secret) },
      });
      expect(confirmRes.status()).toBe(200);
      const confirm: any = await confirmRes.json();
      expect(confirm.access_token).toBeTruthy();
      const meRes = await request.get(`${API}/me`, { headers: { Authorization: `Bearer ${confirm.access_token}` } });
      expect((await meRes.json()).username).toBe(E2E_USER);

      // Pending-Token ist kein vollwertiges Access-Token
      const pendingMe = await request.get(`${API}/me`, { headers: { Authorization: `Bearer ${pending}` } });
      expect(pendingMe.status()).toBe(401);

      // weiterer Login → totp_required (Code-Scan, keine Einrichtung)
      const login2Res = await request.post(`${API}/login`, {
        form: { username: E2E_USER, password: E2E_PASS },
      });
      const login2: any = await login2Res.json();
      expect(login2.totp_required).toBe(true);
      expect(login2.totp_setup_required).toBeFalsy();
      expect(login2.access_token).toBeFalsy();

      // falscher Code → 401 (jetzt existiert das Secret)
      const wrongCodeRes = await request.post(`${API}/login/totp`, {
        data: { pending_token: login2.pending_token, code: wrongCode },
      });
      expect(wrongCodeRes.status()).toBe(401);

      // richtigen Code → volles Token
      const codeLogin = await request.post(`${API}/login/totp`, {
        data: { pending_token: login2.pending_token, code: totpCode(enroll.secret) },
      });
      expect(codeLogin.status()).toBe(200);
      expect((await codeLogin.json()).access_token).toBeTruthy();
    } finally {
      // Pflicht wieder aus (Test 5 prüft die UI-Deaktivierung, danach Cleanup)
      await request.put(`${API}/settings`, {
        headers: adminHeaders,
        data: { settings: { 'security.totp_admin_required': null } },
      });
    }
  });

  test('5. UI: UsersList zeigt 2FA-Status und Admin kann 2FA deaktivieren', async ({ page, request }) => {
    // Hinweis: Test 4 hat das Admin-TOTP aktiviert (Setting wurde zurückgesetzt,
    // das Secret des Admin-Nutzers bleibt aber aktiv → Login verlangt Code).
    expect(adminTotpSecret, 'TOTP-Secret aus Test 4 fehlt').toBeTruthy();

    // UI-Login mit TOTP-Schritt
    await page.goto('/');
    await page.locator('#username').fill(E2E_USER);
    await page.locator('#password').fill(E2E_PASS);
    await page.locator('#password').press('Enter');
    await expect(page.locator('#totp-code')).toBeVisible({ timeout: 10_000 });
    await page.locator('#totp-code').fill(totpCode(adminTotpSecret!));
    await page.locator('#totp-submit-button').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 10_000 });

    // UsersList: 2FA-Status + Deaktivieren-Button
    await page.goto('/users');
    const adminRow = page.locator('tr', { has: page.getByText(E2E_USER, { exact: true }) }).first();
    await expect(adminRow.getByText('2FA aktiv')).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    await adminRow.getByRole('button', { name: '2FA deaktivieren' }).click();
    await expect(adminRow.getByText('2FA aktiv')).toHaveCount(0, { timeout: 5_000 });

    // Nach Deaktivierung: Passwort-Login ohne TOTP wieder möglich
    const login = await request.post(`${API}/login`, {
      form: { username: E2E_USER, password: E2E_PASS },
    });
    const body: any = await login.json();
    expect(body.access_token).toBeTruthy();
    expect(body.totp_required).toBeFalsy();
    adminTotpSecret = null;
  });

  test('6. OAuth/OIDC: Mock-IdP – Login legt einen Mitarbeiter (staff) an', async ({ page, request }) => {
    mockIdp = await startMockIdp();
    const adminToken = await apiLoginFetch(E2E_USER, E2E_PASS);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    try {
      // Vor der Konfiguration: keine Anbieter, kein Button
      const providersBefore = await (await request.get(`${API}/auth/oauth/providers`)).json();
      expect(providersBefore).toEqual([]);
      await page.goto('/login');
      await expect(page.locator('#oauth-buttons')).toHaveCount(0);

      // OIDC konfigurieren (Admin). redirect_uri bewusst explizit setzen:
      // Der Vite-Proxy (changeOrigin) verschleiert die Frontend-Origin, daher
      // leitet die Rückkehr sonst auf http://127.0.0.1:8000 um.
      const putRes = await request.put(`${API}/settings`, {
        headers: adminHeaders,
        data: {
          settings: {
            'oidc.enabled': true,
            'oidc.issuer': mockIdp.base,
            'oidc.client_id': 'e2e-client',
            'oidc.scopes': 'openid profile email',
            'oidc.redirect_uri': 'http://localhost:5173/api/auth/oauth/localhost/callback',
          },
        },
      });
      expect(putRes.status()).toBe(200);

      const providers = await (await request.get(`${API}/auth/oauth/providers`)).json();
      expect(providers.length).toBe(1);
      expect(providers[0].issuer).toBe(mockIdp.base);

      // UI: Login-Seite zeigt Button → Klick → Mock-IdP → zurück → Dashboard
      await page.goto('/login');
      const oauthButton = page.locator('[id^="oauth-button-"]');
      await expect(oauthButton).toHaveCount(1, { timeout: 5_000 });
      await oauthButton.click();
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });

      // Der OAuth-Nutzer existiert mit Rolle staff
      const users: any[] = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
      const oauthUser = users.find((u) => u.username === OAUTH_USERNAME);
      expect(oauthUser, 'OAuth-Nutzer fehlt in der User-Liste').toBeTruthy();
      expect(oauthUser.role).toBe('staff');
    } finally {
      // Browser-Session des OAuth-Nutzers verwerfen
      await clearBrowserSession(page);
    }
  });

  test('7. OAuth/OIDC: Admin-Identen-Liste macht den OAuth-Nutzer zum Admin', async ({ page, request }) => {
    expect(mockIdp, 'Mock-IdP aus Test 6 fehlt').toBeTruthy();
    const adminToken = await apiLoginFetch(E2E_USER, E2E_PASS);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // OAuth-Nutzer entfernen + Admin-Identen setzen
    let users: any[] = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
    const existing = users.find((u) => u.username === OAUTH_USERNAME);
    expect(existing, 'OAuth-Nutzer aus Test 6 fehlt').toBeTruthy();
    await request.delete(`${API}/users/${existing.id}`, { headers: adminHeaders });

    const putRes = await request.put(`${API}/settings`, {
      headers: adminHeaders,
      data: { settings: { 'oidc.admin_idents': OAUTH_USERNAME } },
    });
    expect(putRes.status()).toBe(200);

    // erneuter OAuth-Login → Nutzer wird Admin
    await page.goto('/login');
    const oauthButton = page.locator('[id^="oauth-button-"]');
    await expect(oauthButton).toHaveCount(1, { timeout: 5_000 });
    await oauthButton.click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });

    users = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
    const oauthUser = users.find((u) => u.username === OAUTH_USERNAME);
    expect(oauthUser, 'OAuth-Nutzer nach erneutem Login fehlt').toBeTruthy();
    expect(oauthUser.role).toBe('admin');

    // Aufräumen: Identén-Liste leeren, Browser-Session verwerfen
    await request.put(`${API}/settings`, {
      headers: adminHeaders,
      data: { settings: { 'oidc.admin_idents': null } },
    });
    await clearBrowserSession(page);
  });

  test('8. OAuth/OIDC: OAuth-Neuanlage wird Selbstbedienung, wenn der Account-Name als Person hinterlegt ist', async ({ page, request }) => {
    expect(mockIdp, 'Mock-IdP aus Test 6 fehlt').toBeTruthy();
    const adminToken = await apiLoginFetch(E2E_USER, E2E_PASS);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // Vorherigen OAuth-Nutzer (Rolle admin aus Test 7) entfernen und
    // Admin-Identen wieder leeren
    let users: any[] = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
    const existing = users.find((u) => u.username === OAUTH_USERNAME);
    if (existing) await request.delete(`${API}/users/${existing.id}`, { headers: adminHeaders });
    await request.put(`${API}/settings`, {
      headers: adminHeaders,
      data: { settings: { 'oidc.admin_idents': null } },
    });

    // Person mit passendem Account-Namen anlegen → OAuth-Neuanlage muss
    // die Rolle "selfservice" erhalten
    const personRes = await request.post(`${API}/persons`, {
      headers: adminHeaders,
      data: { surname: `OauthPerson-${base}`, given_name: 'Oauth', username: OAUTH_USERNAME, email: OAUTH_EMAIL },
    });
    expect([200, 201]).toContain(personRes.status());
    const person: any = await personRes.json();

    try {
      await page.goto('/login');
      const oauthButton = page.locator('[id^="oauth-button-"]');
      await expect(oauthButton).toHaveCount(1, { timeout: 5_000 });
      await oauthButton.click();
      await expect(page).toHaveURL(/\/(dashboard|selfservice)/, { timeout: 15_000 });

      users = await (await request.get(`${API}/users`, { headers: adminHeaders })).json();
      const oauthUser = users.find((u) => u.username === OAUTH_USERNAME);
      expect(oauthUser, 'OAuth-Nutzer nach erneutem Login fehlt').toBeTruthy();
      expect(oauthUser.role).toBe('selfservice');

      // Passwort-Login ist für das OAuth-Konto unmöglich (zufälliges
      // Passwort) – das Backend muss mit 401 antworten
      const pwRes = await request.post(`${API}/login`, {
        form: { username: OAUTH_USERNAME, password: 'definitiv-falsch' },
      });
      expect(pwRes.status(), 'OAuth-Konto darf sich nicht per Passwort anmelden').toBe(401);
    } finally {
      await request.delete(`${API}/persons/${person.id}`, { headers: adminHeaders });
      await clearBrowserSession(page);
    }
  });
});