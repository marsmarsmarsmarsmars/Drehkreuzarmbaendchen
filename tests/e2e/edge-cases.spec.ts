import { test, expect, Page } from '@playwright/test';

/**
 * E2E-Edge-Cases – Drehkreuz-Armbändchen (seriell, SQLite)
 *
 *   1. Einloggen
 *   2. Doppelte Ausgabe -> HTTP 400 „Band ist nicht verfügbar (Status: …)“
 *   3. Doppelte Rückgabe -> HTTP 400 „Band ist nicht ausgegeben“
 *   4. Ungültige E-Mail -> API 400 „Ungültige E-Mail-Adresse“ (POST + PUT)
 *   5. Telefon-Normalisierung -> E.164 (0170… -> +49170…, 0049… -> +49…)
 *      sichtbar über API und Suche
 *   6. UI-Formular: type="email" blockiert ungültige E-Mail, Telefon-Spalte
 *      zeigt normalisierte Nummer in der Personentabelle
 *   7. Session-Entwürfe: Personen-Formular überlebt Reload, wird nach
 *      erfolgreichem Speichern geleert
 *   8. Session-Entwürfe: Gruppen-Formular überlebt Reload, wird nach
 *      erfolgreichem Anlegen geleert
 *
 * Nummerkreis ist pro Lauf einzigartig (Zeitstempel-basiert, eigenes Fenster
 * 1000000..1999990 -> keine Kollision mit anderen Specs).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Nummernfenster: wechselt alle Sekunden (10-Bänder-Schritt)
const base = 1000000 + (Math.floor(Date.now() / 1000) % 100000) * 10;
const RANGE_NAME = `E2E-Ecke-${base}`;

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

test.describe('Edge-Cases: Doppel-Ausgabe/-Rückgabe, E-Mail, Telefon, Entwürfe', () => {
  test.describe.configure({ mode: 'serial' });

  test('1. Einloggen führt ins Dashboard', async ({ page }) => {
    const token = await ensureLoggedIn(page);
    await expect(page.getByRole('heading', { name: 'Drehkreuz-Armbändchen' }).first()).toBeVisible();
    expect(token).toBeTruthy();
  });

  test('2. Doppelte Ausgabe wird mit 400 abgewiesen', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Nummernkreis anlegen und Bänder erzeugen (API)
    const rangeRes = await request.post(`${API}/ranges`, {
      headers,
      data: { range_start: base, range_end: base + 2, name: RANGE_NAME },
    });
    expect(rangeRes.status(), 'Nummernkreis anlegen').toBe(200);
    const nr = await rangeRes.json();

    const bandsRes = await request.post(`${API}/ranges/${nr.id}/bands`, { headers });
    expect(bandsRes.status(), 'Bänder erzeugen').toBe(200);

    const bands: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    const band = bands.find((b) => b.number === base);
    expect(band, `Band ${base} sollte existieren`).toBeTruthy();
    expect(band.issued).toBe(false);

    // Erste Ausgabe -> ok
    const first = await request.post(`${API}/bands/${band.id}/issue`, {
      headers,
      data: { person_name: `EckePerson-${base}` },
    });
    expect(first.status(), 'Erste Ausgabe').toBe(200);

    // Zweite Ausgabe -> 400 mit deutschem Fehlertext
    const second = await request.post(`${API}/bands/${band.id}/issue`, {
      headers,
      data: { person_name: `EckePerson-${base}` },
    });
    expect(second.status(), 'Zweite Ausgabe muss 400 liefern').toBe(400);
    const detail = (await second.json()).detail;
    expect(typeof detail).toBe('string');
    expect(detail).toContain('Band ist nicht verfügbar');
  });

  test('3. Doppelte Rückgabe wird mit 400 abgewiesen', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    const bands: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    const band = bands.find((b) => b.number === base);
    expect(band).toBeTruthy();

    // Rückgabe der ausgegebenen Bande -> ok
    const first = await request.post(`${API}/bands/${band.id}/return`, { headers });
    expect(first.status(), 'Erste Rückgabe').toBe(200);

    // Zweite Rückgabe -> 400 „Band ist nicht ausgegeben“
    const second = await request.post(`${API}/bands/${band.id}/return`, { headers });
    expect(second.status(), 'Zweite Rückgabe muss 400 liefern').toBe(400);
    const detail = (await second.json()).detail;
    expect(typeof detail).toBe('string');
    expect(detail).toContain('Band ist nicht ausgegeben');
  });

  test('4. Ungültige E-Mail wird abgewiesen (API: POST und PUT)', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Ungültige E-Mail bei Anlage -> 400
    const bad = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeMail-${base}`, email: 'kaputt' },
    });
    expect(bad.status(), 'Ungültige E-Mail muss 400 liefern').toBe(400);
    expect((await bad.json()).detail).toContain('Ungültige E-Mail-Adresse');

    // Gültige E-Mail -> ok, wird gespeichert
    const good = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeMail-${base}`, email: `ecke-${base}@example.org` },
    });
    expect(good.status(), 'Gültige E-Mail').toBe(200);
    const created = await good.json();
    expect(created.email).toBe(`ecke-${base}@example.org`);

    // Ungültige E-Mail bei Aktualisierung -> 400
    const badPut = await request.put(`${API}/persons/${created.id}`, {
      headers,
      data: { email: 'kaputt@' },
    });
    expect(badPut.status(), 'Ungültige E-Mail per PUT muss 400 liefern').toBe(400);
    expect((await badPut.json()).detail).toContain('Ungültige E-Mail-Adresse');

    // Gültige E-Mail per PUT -> ok
    const goodPut = await request.put(`${API}/persons/${created.id}`, {
      headers,
      data: { email: `neu-${base}@example.org` },
    });
    expect(goodPut.status()).toBe(200);
    expect((await goodPut.json()).email).toBe(`neu-${base}@example.org`);
  });

  test('5. Telefon wird automatisch ins internationale Format konvertiert', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Deutsche Nationalnummer -> +49
    const p1 = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTel1-${base}`, phone: '0170 1234567' },
    });
    expect(p1.status()).toBe(200);
    expect((await p1.json()).phone).toBe('+491701234567');

    // 00-Präfix -> +49
    const p2 = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTel2-${base}`, phone: '0049 170 9999999' },
    });
    expect(p2.status()).toBe(200);
    expect((await p2.json()).phone).toBe('+491709999999');

    // Bereits international -> unverändert
    const p3 = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTel3-${base}`, phone: '+43 650 123456' },
    });
    expect(p3.status()).toBe(200);
    expect((await p3.json()).phone).toBe('+43650123456');

    // Kein Telefon -> null
    const p4 = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTel4-${base}` },
    });
    expect(p4.status()).toBe(200);
    expect((await p4.json()).phone).toBeNull();

    // Persistenz prüfen (GET)
    const fetched = await (await request.get(`${API}/persons/${(await p1.json()).id}`, { headers })).json();
    expect(fetched.phone).toBe('+491701234567');

    // Suche findet die normalisierte Nummer
    const search = await (await request.get(`${API}/search`, { headers, params: { q: '+491701234567' } })).json();
    expect(JSON.stringify(search)).toContain('+491701234567');
  });

  test('5b. Telefon: Festnetz mit Sonderzeichen, Mindestlänge, Mobilfunk-Familie', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Festnetz mit Klammern/Sonderzeichen -> +49 ohne führende Null
    const landline = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTelFix1-${base}`, phone: '(02173) 77918' },
    });
    expect(landline.status()).toBe(200);
    expect((await landline.json()).phone).toBe('+49217377918');

    // Gleiches Festnetz mit 00-Präfix und Schrägstrich -> identisch normalisiert
    const landline2 = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTelFix2-${base}`, phone: '0049 2173/77918' },
    });
    expect(landline2.status()).toBe(200);
    expect((await landline2.json()).phone).toBe('+49217377918');

    // Zu kurze deutsche Nummer -> 400 mit deutschem Hinweis
    const tooShort = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTelKurz-${base}`, phone: '02173 77' },
    });
    expect(tooShort.status()).toBe(400);
    expect((await tooShort.json()).detail).toContain('zu kurz');

    // Unbekannter Mobilfunk-Vorwahlbereich (11xx existiert nicht) -> 400
    const badMobile = await request.post(`${API}/persons`, {
      headers,
      data: { surname: `EckeTelMobil-${base}`, phone: '0111 1234567' },
    });
    expect(badMobile.status()).toBe(400);
    expect((await badMobile.json()).detail).toContain('Vorwahlbereich');

    // Ungültige Nummer per PUT abgelehnt, gültige Korrektur akzeptiert
    const badPut = await request.put(`${API}/persons/${(await landline.json()).id}`, {
      headers,
      data: { phone: '0111 1' },
    });
    expect(badPut.status()).toBe(400);
    const goodPut = await request.put(`${API}/persons/${(await landline.json()).id}`, {
      headers,
      data: { phone: '+49 2173 77918' },
    });
    expect(goodPut.status()).toBe(200);
    expect((await goodPut.json()).phone).toBe('+49217377918');
  });

  test('6. UI-Formular: E-Mail-Validierung und Telefon-Spalte', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    await page.goto('/people/create');
    await page.fill('#person-name', `EckeUI-${base}`);
    await page.fill('#person-phone', '0170 1234567');

    // Ungültige E-Mail: type="email" blockiert das Absenden (Browser-Validierung)
    await page.fill('#person-email', 'kaputt');
    await page.click('#person-save-button');
    await expect(page).toHaveURL(/\/people\/create$/, { timeout: 5_000 });
    const personsBefore: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    expect(personsBefore.some((p) => p.surname === `EckeUI-${base}`)).toBe(false);

    // Gültige E-Mail -> Speichern funktioniert
    await page.fill('#person-email', `ui-${base}@example.org`);
    await page.click('#person-save-button');
    await expect(page).toHaveURL(/\/people$/, { timeout: 10_000 });

    // Personentabelle zeigt normalisierte Telefonnummer
    const row = page.locator('tr', { hasText: `EckeUI-${base}` });
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row.locator('td:text-is("+491701234567")')).toBeVisible();
    await expect(page.locator('th', { hasText: 'Telefon' }).first()).toBeVisible();
  });

  test('7. Session-Entwurf: Personen-Formular überlebt Reload, wird nach Save geleert', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    await page.goto('/people/create');
    await page.fill('#person-name', `Entwurf${base}`);
    await page.fill('#person-given_name', `Vorname Entwurf${base}`);
    await page.fill('#person-phone', '0170 1234567');
    await page.fill('#person-email', `entwurf-${base}@example.org`);

    // Maskenwechsel per Reload -> Eingaben müssen erhalten bleiben
    await page.reload();
    await expect(page).toHaveURL(/\/people\/create/, { timeout: 10_000 });
    await expect(page.locator('#person-name')).toHaveValue(`Entwurf${base}`);
    await expect(page.locator('#person-given_name')).toHaveValue(`Vorname Entwurf${base}`);
    await expect(page.locator('#person-phone')).toHaveValue('0170 1234567');
    await expect(page.locator('#person-email')).toHaveValue(`entwurf-${base}@example.org`);

    // Speichern -> Entwurf wird geleert
    await page.click('#person-save-button');
    await expect(page).toHaveURL(/\/people$/, { timeout: 10_000 });

    // Zurück zum Formular -> Felder sind leer
    await page.goto('/people/create');
    await expect(page.locator('#person-name')).toHaveValue('');
    await expect(page.locator('#person-phone')).toHaveValue('');
    await expect(page.locator('#person-email')).toHaveValue('');

    // Person wurde angelegt (Telefon normalisiert)
    const persons: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    const saved = persons.find((p) => p.surname === `Entwurf${base}`);
    expect(saved, 'Person aus Entwurf sollte existieren').toBeTruthy();
    expect(saved.phone).toBe('+491701234567');
  });

  test('8. Session-Entwurf: Gruppen-Formular überlebt Reload, wird nach creation geleert', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };
    const groupName = `Entwurfsgruppe-${base}`;

    await page.goto('/groups');
    await page.fill('#group-name', groupName);

    // Maskenwechsel per Reload -> Eingabe bleibt erhalten
    await page.reload();
    await expect(page).toHaveURL(/\/groups/, { timeout: 10_000 });
    await expect(page.locator('#group-name')).toHaveValue(groupName);

    // Anlegen -> Entwurf wird geleert
    await page.click('#group-create-button');
    await expect(page.locator('#group-name')).toHaveValue('', { timeout: 10_000 });

    // Gruppe existiert und ist auch nach erneutem Reload nicht mehr im Feld
    await page.reload();
    await expect(page.locator('#group-name')).toHaveValue('');
    const groups: any[] = await (await request.get(`${API}/groups`, { headers })).json();
    expect(groups.some((g) => g.name === groupName), 'Gruppe aus Entwurf sollte existieren').toBe(true);
  });
});
