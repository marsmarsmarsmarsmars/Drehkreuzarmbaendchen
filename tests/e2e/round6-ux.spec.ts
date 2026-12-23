import { test, expect, Page } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';

/**
 * E2E-Test: Runde 6 – UX-Verbesserungen
 * (Punkte 34, 36, 37, 38, 39, 40, 42)
 *
 *   - 34: GET /api/search (gruppen: personen/bändchen/ereignisse) + UI-Suche
 *   - 36: POST /api/undo (eigene Aktion, 5-Min-Fenster) + Undo-Snackbar
 *   - 37: POST /api/bands/{id}/wrong-band (Begründung Pflicht) + Dialog
 *   - 38: Theme-Toggle (auto/hell/dunkel) setzt `html.dark`
 *   - 39: Tastaturkürzel (?, /, Esc) + Overlay
 *   - 40: Empty-State im Audit-Log bei leerer Filterung
 *
 * Nummernfenster: 3_000_000er-Bereich ( kollidiert nicht mit anderen Specs).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Nummern-/Namensfenster, wechselt pro Lauf.
const base = 3_000_000 + (Math.floor(Date.now() / 1000) % 500_000);
const SURNAMES = [
  `R6Suche-${base}`,
  `R6Korrektur-${base}`,
  `R6Ziel-${base}`,
];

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

/** Legt ein Nummernkreis-Fenster mit n Bändchen an und liefert die Nummern. */
let rangeCounter = 0;
async function createBands(request: APIRequestContext, token: string, count: number): Promise<number[]> {
  const headers = authHeaders(token);
  rangeCounter += 1;
  const rangeRes = await request.post(`${API}/ranges`, {
    headers,
    data: { name: `R6-Kreis-${base}-${rangeCounter}-${Date.now()}`, range_start: base, range_end: base + count - 1 },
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
    .map((b) => b.number)
    .sort((a, b) => a - b);
}

/** Sucht eine Bändchen-Zeile in der Tabelle und liefert die Actions-Zelle. */
function bandRow(page: Page, number: number) {
  return page.locator('tr').filter({ has: page.getByText(String(number), { exact: true }) });
}

test.describe('Runde 6: UX-Verbesserungen', () => {
  test.describe.configure({ mode: 'serial' });

  // ------------------------------------------------------------------
  // API: globale Suche (Punkt 34)
  // ------------------------------------------------------------------
  test('1. GET /api/search liefert gruppierte Treffer', async ({ request }) => {
    const token = await apiLogin(request);
    const headers = authHeaders(token);

    // Person mit eindeutiger Nachname anlegen
    const personRes = await request.post(`${API}/persons`, {
      headers,
      data: { surname: SURNAMES[0], given_name: 'Sucht', email: `r6-${base}@example.com` },
    });
    expect(personRes.status()).toBe(200);
    const person: any = await personRes.json();
    expect(person.id).toBeGreaterThan(0);

    // Bändchen anlegen
    const numbers = await createBands(request, token, 3);
    expect(numbers.length).toBe(3);

    // Suche nach Nachname der Person
    const res = await request.get(`${API}/search?q=${encodeURIComponent(SURNAMES[0])}`, { headers });
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.q).toBe(SURNAMES[0]);
    expect(Array.isArray(body.persons)).toBe(true);
    expect(Array.isArray(body.bands)).toBe(true);
    expect(Array.isArray(body.events)).toBe(true);
    expect(body.persons.some((p: any) => p.id === person.id), 'Person muss gefunden werden').toBe(true);

    // Suche nach Bändchen-Nummer
    const res2 = await request.get(`${API}/search?q=${numbers[0]}`, { headers });
    expect(res2.status()).toBe(200);
    const body2: any = await res2.json();
    expect(body2.bands.some((b: any) => b.number === numbers[0]), 'Bändchen muss gefunden werden').toBe(true);

    // Unbekannter Begriff → leere Gruppen, aber 200
    const res3 = await request.get(`${API}/search?q= gibt-es-nicht-${base}`, { headers });
    expect(res3.status()).toBe(200);
    const body3: any = await res3.json();
    expect(body3.persons.length + body3.bands.length).toBe(0);
  });

  test('2. Suche: ohne Token 401, selfservice 403', async ({ request }) => {
    // Ohne Token
    const res = await request.get(`${API}/search?q=test`);
    expect(res.status()).toBe(401);

    // Selfservice-Benutzer anlegen und Suche versuchen
    const adminToken = await apiLogin(request);
    const username = `e2e-r6-ss-${base}`;
    const createRes = await request.post(`${API}/users`, {
      headers: authHeaders(adminToken),
      data: { username, password: 'e2epass', role: 'selfservice' },
    });
    expect([200, 201]).toContain(createRes.status());

    const ssToken = await apiLogin(request, username, 'e2epass');
    const res2 = await request.get(`${API}/search?q=test`, { headers: authHeaders(ssToken) });
    expect(res2.status()).toBe(403);
  });

  // ------------------------------------------------------------------
  // API: Undo (Punkt 36)
  // ------------------------------------------------------------------
  test('3. POST /api/undo: eigene Ausgabe rückgängig, Doppel-Undo 409', async ({ request }) => {
    const token = await apiLogin(request);
    const headers = authHeaders(token);

    const [number] = await createBands(request, token, 1);

    // Bändchen-ID ermitteln und ausgeben
    const listRes = await request.get(`${API}/bands`, { headers });
    const bands: any[] = await listRes.json();
    const band = bands.find((b) => b.number === number);
    expect(band, `Bändchen ${number} fehlt`).toBeTruthy();
    expect(band.status).toBe('verfügbar');

    const issueRes = await request.post(`${API}/bands/${band.id}/issue`, {
      headers,
      data: { person_name: SURNAMES[1] },
    });
    expect(issueRes.status()).toBe(200);
    const issue: any = await issueRes.json();
    expect(issue.audit_id, 'issue-Antwort muss audit_id tragen').toBeTruthy();

    // Status jetzt ausgegeben
    const afterIssue = await request.get(`${API}/bands/${band.id}`, { headers });
    expect((await afterIssue.json()).status).toBe('ausgegeben');

    // Undo → Band wieder verfügbar
    const undoRes = await request.post(`${API}/undo`, {
      headers,
      data: { action_id: issue.audit_id },
    });
    expect(undoRes.status()).toBe(200);
    const undoBody: any = await undoRes.json();
    expect(undoBody.undone).toBe('band.issue');

    const afterUndo = await request.get(`${API}/bands/${band.id}`, { headers });
    expect((await afterUndo.json()).status).toBe('verfügbar');

    // Doppel-Undo → 409
    const doubleRes = await request.post(`${API}/undo`, {
      headers,
      data: { action_id: issue.audit_id },
    });
    expect(doubleRes.status()).toBe(409);

    // Undo-Logeintrag existiert (admin-filterbar)
    const auditRes = await request.get(`${API}/audit-log?action=undo&limit=50`, { headers });
    expect(auditRes.status()).toBe(200);
    const auditPage: any = await auditRes.json();
    expect(
      auditPage.items.some((e: any) => e.action === 'undo' && e.entity_id === issue.audit_id),
      'Undo muss im Audit-Log stehen'
    ).toBe(true);
  });

  // ------------------------------------------------------------------
  // API: falsches Bändchen (Punkt 37)
  // ------------------------------------------------------------------
  test('4. wrong-band: Begründung Pflicht, Korrektur wandelt Bändchen', async ({ request }) => {
    const token = await apiLogin(request);
    const headers = authHeaders(token);

    const numbers = await createBands(request, token, 2);
    expect(numbers.length).toBe(2);

    const listRes = await request.get(`${API}/bands`, { headers });
    const bands: any[] = await listRes.json();
    const wrongBand = bands.find((b) => b.number === numbers[0]);
    const correctBand = bands.find((b) => b.number === numbers[1]);
    expect(wrongBand && correctBand).toBeTruthy();

    // Falsches Bändchen ausgeben
    const issueRes = await request.post(`${API}/bands/${wrongBand.id}/issue`, {
      headers,
      data: { person_name: SURNAMES[2] },
    });
    expect(issueRes.status()).toBe(200);

    // Leere Begründung → 400
    const emptyRes = await request.post(`${API}/bands/${wrongBand.id}/wrong-band`, {
      headers,
      data: { correct_band_id: correctBand.id, reason: '   ' },
    });
    expect(emptyRes.status()).toBe(400);
    const emptyBody: any = await emptyRes.json();
    expect(String(emptyBody.detail).length).toBeGreaterThan(0);

    // Korrekte Korrektur
    const fixRes = await request.post(`${API}/bands/${wrongBand.id}/wrong-band`, {
      headers,
      data: { correct_band_id: correctBand.id, reason: 'Falsches Armband ausgegeben' },
    });
    expect(fixRes.status()).toBe(200);

    // Altes Band verfügbar, neues ausgegeben (gleiche Person)
    const afterWrong = await request.get(`${API}/bands/${wrongBand.id}`, { headers });
    expect((await afterWrong.json()).status).toBe('verfügbar');
    const afterCorrect = await request.get(`${API}/bands/${correctBand.id}`, { headers });
    const correctAfter: any = await afterCorrect.json();
    expect(correctAfter.status).toBe('ausgegeben');

    // Audit-Eintrag band.wrong_band mit Begründung
    const auditRes = await request.get(`${API}/audit-log?action=band.wrong_band&limit=50`, { headers });
    expect(auditRes.status()).toBe(200);
    const auditPage: any = await auditRes.json();
    const entry = auditPage.items.find((e: any) => e.action === 'band.wrong_band' && e.entity_id === wrongBand.id);
    expect(entry, 'wrong-band muss im Audit-Log stehen').toBeTruthy();
  });

  // ------------------------------------------------------------------
  // UI: Suche, Undo-Snackbar, Theme, Hotkeys, Empty-State
  // ------------------------------------------------------------------
  test('5. UI: globale Suche zeigt Treffer und navigiert zur Person', async ({ page }) => {
    const token = await ensureLoggedIn(page);

    // Eigener, eindeutiger Nachname (Test 1 nutzt bereits SURNAMES[0])
    const navSurname = `R6Nav-${base}`;
    const res = await page.context().request.post(`${API}/persons`, {
      headers: authHeaders(token),
      data: { surname: navSurname, given_name: 'Sucht' },
    });
    expect(res.status()).toBe(200);
    const person: any = await res.json();

    await page.goto('/bands');
    await expect(page.locator('#global-search')).toBeVisible();

    // Suchen tippen → Dropdown mit Gruppentiteln
    await page.locator('#global-search').fill(navSurname);
    await expect(page.getByText('Personen', { exact: true }).first()).toBeVisible({ timeout: 5_000 });

    // Klick auf den Personentreffer → Personen-Bearbeitung
    await page.getByRole('button').filter({ hasText: navSurname }).first().click();
    await expect(page).toHaveURL(new RegExp(`/people/${person.id}/edit`), { timeout: 5_000 });
  });

  test('6. UI: Undo-Snackbar nach Ausgabe', async ({ page }) => {
    await ensureLoggedIn(page);
    const token = await page.evaluate(() => localStorage.getItem('access_token'));

    // Verfügbares Bändchen mit eindeutiger Nummer anlegen
    const [number] = await createBands(page.context().request, token!, 1);

    await page.goto('/bands');
    const row = bandRow(page, number);
    await expect(row).toBeVisible({ timeout: 5_000 });

    // Über die Ausgabe auslösen und speichern
    await row.getByRole('button', { name: 'Ausgeben' }).click();
    await expect(page.locator('#issue-person')).toBeVisible();
    await page.locator('#issue-person').fill(`R6Nutzer-${base}`);
    await page.locator('#issue-save-button').click();

    // Snackbar erscheint
    await expect(page.locator('#undo-snackbar')).toBeVisible({ timeout: 5_000 });

    // Undo klicken → Bändchen wieder verfügbar
    await page.locator('#undo-button').click();
    await expect(page.locator('#undo-snackbar')).toBeHidden({ timeout: 5_000 });
    await expect(row).toContainText('Verfügbar', { timeout: 5_000 });
  });

  test('7. UI: Theme-Toggle durchläuft auto/hell/dunkel', async ({ page }) => {
    await ensureLoggedIn(page);
    await page.goto('/bands');

    const toggle = page.locator('#theme-toggle');
    await expect(toggle).toBeVisible();

    // Startzustand: auto (Headless ist hell → kein dark)
    await expect(toggle).toHaveAttribute('aria-label', /Auto/);
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false);

    // 1. Klick → hell
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-label', /Hell/);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light');
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false);

    // 2. Klick → dunkel (setzt html.dark)
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-label', /Dunkel/);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);

    // 3. Klick → zurück auf auto
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-label', /Auto/);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('auto');
  });

  test('8. UI: Hotkeys ? und / und Esc', async ({ page }) => {
    await ensureLoggedIn(page);
    await page.goto('/bands');
    // Fokus aus einem Textfeld holen
    await page.locator('h2').first().click();

    // ? öffnet das Kürzel-Overlay
    await page.keyboard.press('?');
    await expect(page.locator('#shortcuts-overlay')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('#shortcuts-overlay').getByText('Tastaturkürzel')).toBeVisible();

    // Esc schließt es wieder
    await page.keyboard.press('Escape');
    await expect(page.locator('#shortcuts-overlay')).toBeHidden({ timeout: 5_000 });

    // / fokussiert das Suchfeld
    await page.keyboard.press('/');
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.id === 'global-search'), {
        timeout: 5_000,
      })
      .toBe(true);
  });

  test('9. UI: Empty-State im Audit-Log bei leerer Filterung', async ({ page }) => {
    await ensureLoggedIn(page);
    await page.goto('/audit');

    // Unmöglichkeit filtern → Empty-State
    await page.locator('#audit-filter-action').fill(`gibt-es-nicht-${base}`);
    await page.locator('#audit-filter-button').click();

    await expect(page.locator('#audit-empty')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('#audit-empty')).toContainText('Keine Einträge gefunden');
  });
});
