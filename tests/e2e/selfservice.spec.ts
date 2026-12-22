import { test, expect, Page } from '@playwright/test';

/**
 * E2E-Test: Rolle „selfservice“ (Selbstbedienung)
 *
 *   1. API: selfservice sieht nur die eigene Person / eigene Bändchen,
 *      fremde Personen 403, Export 403, Schreib-Aktionen 403
 *   2. UI: Login landet auf /selfservice, Sidebar zeigt nur „Mein Band“,
 *      Personeneintrag + eigenes Bändchen sichtbar
 *   3. UI: nicht verknüpfter selfservice-Nutzer sieht Hinweis
 *
 * Verknüpfung Person↔User erfolgt über den Account-Namen:
 * Person.username == User.username (case-insensitive, Backend-Filter).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

const base = 600000 + (Math.floor(Date.now() / 1000) % 100000) * 10;
const SS_USERNAME = `e2e-ss-${base}`;
const SS2_USERNAME = `e2e-ss2-${base}`;
const TEST_PASSWORD = 'e2epass';

async function apiLoginFetch(username: string, password: string): Promise<string> {
  const res = await fetch(`${API}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }).toString(),
  });
  expect(res.status, `Login ${username} fehlgeschlagen`).toBe(200);
  const body: any = await res.json();
  expect(body.access_token, 'Kein Token').toBeTruthy();
  return body.access_token;
}

test.describe('Rolle selfservice (Selbstbedienung)', () => {
  test.describe.configure({ mode: 'serial' });

  let ssUserId: number | null = null;
  let ownPersonId: number | null = null;
  let otherPersonId: number | null = null;
  let ownBandId: number | null = null;
  let otherBandId: number | null = null;

  test.afterAll(async () => {
    // Testnutzer entfernen (Bänder/Personen bleiben wie bei anderen Specs liegen)
    try {
      const token = await apiLoginFetch(E2E_USER, E2E_PASS);
      const headers = { Authorization: `Bearer ${token}` };
      const users: any[] = await (await fetch(`${API}/users`, { headers })).json();
      for (const name of [SS_USERNAME, SS2_USERNAME]) {
        const victim = users.find((u) => u.username === name);
        if (victim) await fetch(`${API}/users/${victim.id}`, { method: 'DELETE', headers });
      }
    } catch {
      // best effort
    }
  });

  test('1. API: selfservice sieht nur sich selbst', async ({ request }) => {
    const adminToken = await apiLoginFetch(E2E_USER, E2E_PASS);
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // selfservice-Nutzer + verknüpfte Person (Account-Name == Username)
    const userRes = await request.post(`${API}/users`, {
      headers: adminHeaders,
      data: { username: SS_USERNAME, password: TEST_PASSWORD, role: 'selfservice' },
    });
    expect([200, 201]).toContain(userRes.status());
    const ssUser: any = await userRes.json();
    expect(ssUser.role).toBe('selfservice');
    ssUserId = ssUser.id;

    const ownRes = await request.post(`${API}/persons`, {
      headers: adminHeaders,
      data: { surname: `Selbster-${base}`, given_name: 'Selma', username: SS_USERNAME },
    });
    expect([200, 201]).toContain(ownRes.status());
    ownPersonId = (await ownRes.json()).id;

    const otherRes = await request.post(`${API}/persons`, {
      headers: adminHeaders,
      data: { surname: `Fremd-${base}`, given_name: 'Frieda', username: `fremd-${base}` },
    });
    expect([200, 201]).toContain(otherRes.status());
    otherPersonId = (await otherRes.json()).id;

    // Nummernkreis mit 2 Bändern; Band 1 geht an die eigene Person
    const rangeRes = await request.post(`${API}/ranges`, {
      headers: adminHeaders,
      data: { range_start: base + 1, range_end: base + 2 },
    });
    expect([200, 201]).toContain(rangeRes.status());
    const range: any = await rangeRes.json();
    const bandsRes = await request.post(`${API}/ranges/${range.id}/bands`, { headers: adminHeaders });
    expect(bandsRes.status()).toBe(200);
    const created: any = await bandsRes.json();
    expect(created.created).toBeGreaterThanOrEqual(2);

    const allBands: any[] = await (await request.get(`${API}/bands`, { headers: adminHeaders })).json();
    const rangeBands = allBands.filter((b) => b.range_id === range.id);
    expect(rangeBands.length).toBeGreaterThanOrEqual(2);
    ownBandId = rangeBands[0].id;
    otherBandId = rangeBands[1].id;

    // Admin gibt das erste Bändchen an die eigene Person aus
    const issueRes = await request.post(`${API}/persons/${ownPersonId}/issue`, {
      headers: adminHeaders,
      data: { band_id: ownBandId },
    });
    expect([200, 201]).toContain(issueRes.status());

    // --- jetzt: selfservice-Sicht ---
    const ssToken = await apiLoginFetch(SS_USERNAME, TEST_PASSWORD);
    const ssHeaders = { Authorization: `Bearer ${ssToken}` };

    // /api/me liefert die Rolle
    const me: any = await (await request.get(`${API}/me`, { headers: ssHeaders })).json();
    expect(me.role).toBe('selfservice');

    // Personenliste: nur die eigene Person
    const persons: any[] = await (await request.get(`${API}/persons`, { headers: ssHeaders })).json();
    expect(persons.length).toBe(1);
    expect(persons[0].id).toBe(ownPersonId);

    // fremde Person: 403 (Detail und Liste)
    expect((await request.get(`${API}/persons/${otherPersonId}`, { headers: ssHeaders })).status()).toBe(403);
    expect((await request.get(`${API}/persons/${otherPersonId}/bands`, { headers: ssHeaders })).status()).toBe(403);
    expect((await request.get(`${API}/persons/${otherPersonId}/history`, { headers: ssHeaders })).status()).toBe(403);

    // Bänder: nur das eigene (ausgegebene) Bändchen
    const myBands: any[] = await (await request.get(`${API}/bands`, { headers: ssHeaders })).json();
    expect(myBands.length).toBe(1);
    expect(myBands[0].id).toBe(ownBandId);
    expect(myBands[0].status).toBe('ausgegeben');

    // fremdes/verfügbares Bändchen: 403
    expect((await request.get(`${API}/bands/${otherBandId}`, { headers: ssHeaders })).status()).toBe(403);
    expect((await request.get(`${API}/bands/${otherBandId}/history`, { headers: ssHeaders })).status()).toBe(403);
    // eigenes Bändchen + Historie: 200
    expect((await request.get(`${API}/bands/${ownBandId}`, { headers: ssHeaders })).status()).toBe(200);
    expect((await request.get(`${API}/bands/${ownBandId}/history`, { headers: ssHeaders })).status()).toBe(200);

    // Export und Schreib-Aktionen: 403
    expect((await request.get(`${API}/export`, { headers: ssHeaders })).status()).toBe(403);
    expect((await request.post(`${API}/bands/${ownBandId}/return`, { headers: ssHeaders })).status()).toBe(403);
    expect((await request.post(`${API}/persons`, { headers: ssHeaders, data: { surname: 'X' } })).status()).toBe(403);
  });

  test('2. UI: Login landet auf „Mein Band“, Sidebar ist reduziert', async ({ page }) => {
    await page.goto('/');
    await page.locator('#username').fill(SS_USERNAME);
    await page.locator('#password').fill(TEST_PASSWORD);
    await page.locator('#password').press('Enter');
    // goAfterLogin leitet selfservice-Nutzer auf /selfservice
    await expect(page).toHaveURL(/\/selfservice/, { timeout: 10_000 });

    // Sidebar: nur „Mein Band“ (+ Anleitung/Abmelden), keine Verwaltungspunkte
    const sidebar = page.locator('#sidebar');
    await expect(sidebar.getByRole('link', { name: 'Mein Band' })).toBeVisible();
    await expect(sidebar.getByRole('link', { name: 'Armbändchen' })).toHaveCount(0);
    await expect(sidebar.getByRole('link', { name: 'Personen' })).toHaveCount(0);
    await expect(sidebar.getByRole('link', { name: 'Einstellungen' })).toHaveCount(0);

    // Seite zeigt den eigenen Personeneintrag
    await expect(page.locator('#selfservice-surname')).toHaveText(`Selbster-${base}`);
    await expect(page.locator('#selfservice-given-name')).toHaveText('Selma');

    // eigenes Bändchen in der Tabelle
    const rows = page.locator('#selfservice-bands tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Ausgegeben');
  });

  test('3. UI: nicht verknüpfter selfservice-Nutzer sieht Hinweis', async ({ page, request }) => {
    const adminToken = await apiLoginFetch(E2E_USER, E2E_PASS);
    const res = await request.post(`${API}/users`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { username: SS2_USERNAME, password: TEST_PASSWORD, role: 'selfservice' },
    });
    expect([200, 201]).toContain(res.status());

    // API: ohne verknüpfte Person ist die Personenliste leer
    const token = await apiLoginFetch(SS2_USERNAME, TEST_PASSWORD);
    const persons: any[] = await (await request.get(`${API}/persons`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json();
    expect(persons).toEqual([]);
    const bands: any[] = await (await request.get(`${API}/bands`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json();
    expect(bands).toEqual([]);

    // UI: Hinweis wird angezeigt
    await page.goto('/');
    await page.locator('#username').fill(SS2_USERNAME);
    await page.locator('#password').fill(TEST_PASSWORD);
    await page.locator('#password').press('Enter');
    await expect(page).toHaveURL(/\/selfservice/, { timeout: 10_000 });
    await expect(page.locator('#selfservice-unlinked')).toBeVisible();
    await expect(page.locator('#selfservice-no-bands')).toHaveCount(0);
  });
});