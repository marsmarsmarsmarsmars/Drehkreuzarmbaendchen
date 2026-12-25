import { test, expect, Page } from '@playwright/test';
import guideDe from '../../client/src/i18n/de.json';

/**
 * E2E-Feature-Flow – Drehkreuz-Armbändchen (seriell, SQLite)
 *
 *   1. Einloggen
 *   2. Nummernkreis mit Name, Farbe, Einlasszeiten, Notiz anlegen (Bänder)
 *   3. Person anlegen -> bearbeiten -> über API prüfen
 *   4. Band reservieren -> Reservierung aufheben
 *   5. Band ausgeben -> Verlust melden -> wieder auffinden
 *   6. Tauschen: zwei Bändchen derselben Person (Ziel-Band verfügbar)
 *   7. Personen-CSV-Import (legacy DLRG-Spaltennamen)
 *   8. Trainingsgruppen anlegen, Mitglieder pflegen, umbenennen, löschen
 *   9. Anleitung (Guide) rendert echte Inhalte
 *   10. Personen-XML/JSON-Import (DLRG-„personenTable“-Format, Upsert)
 *
 * Nummerkreis ist pro Lauf einzigartig (Zeitstempel-basiert, eigenes Fenster
 * 500000..2499990 -> keine Kollision mit dem Geschäftsfluss-Test).
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Nummernfenster: wechselt alle Sekunden (10-Bänder-Schritt)
const base = 500000 + (Math.floor(Date.now() / 1000) % 200000) * 10;
const RANGE_NAME = `E2E-Kreis-${base}`;
const RANGE_COLOR = '#ff8800';
const RANGE_NOTE = 'E2E-Nummernkreis';
const PERSON_SURNAME = `Teste2e-${base}`;
const PERSON_FULL = `Vorname ${PERSON_SURNAME}`;
// Nach Test 3 wird der Vorname zu „Geändert“ überschrieben
const PERSON_FULL_AFTER_EDIT = `Geändert ${PERSON_SURNAME}`;
const GROUP_NAME = `E2E-Gr-${base}`;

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

test.describe('Feature-Flow: Reservierung, Verlust, Tausch, Personen, Import, Gruppen', () => {
  test.describe.configure({ mode: 'serial' });

  test('1. Einloggen führt ins Dashboard', async ({ page }) => {
    const token = await ensureLoggedIn(page);
    await expect(page.getByRole('heading', { name: 'Drehkreuz-Armbändchen' }).first()).toBeVisible();
    expect(token).toBeTruthy();
  });

  test('2. Nummernkreis mit Name, Farbe, Einlasszeiten und Notiz', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    await page.goto('/settings');
    await page.fill('#range-start', String(base));
    await page.fill('#range-end', String(base + 4));
    await page.fill('#range-name', RANGE_NAME);
    await page.fill('#range-color', RANGE_COLOR);
    await page.fill('#range-entry-times', '08:00, 18:30');
    await page.fill('#range-note', RANGE_NOTE);
    await page.click('#range-create-button');

    // Bänder wurden angelegt -> Startnummer erscheint in der Tabelle
    await expect(page.locator('td', { hasText: String(base) }).first()).toBeVisible({ timeout: 15_000 });

    const ranges: any[] = await (await request.get(`${API}/ranges`, { headers })).json();
    const range = ranges.find((r) => r.name === RANGE_NAME);
    expect(range, 'Nummernkreis fehlt in der API').toBeTruthy();
    expect(range.range_start).toBe(base);
    expect(range.range_end).toBe(base + 4);
    expect(range.color).toBe(RANGE_COLOR);
    expect(range.entry_times).toEqual(['08:00', '18:30']);
    expect(range.note).toBe(RANGE_NOTE);
  });

  test('3. Person anlegen, bearbeiten und per API prüfen', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    // Anlegen
    await page.goto('/people/create');
    await page.fill('input[id="person-uid"]', `E2E-${base}`);
    await page.fill('input[id="person-given_name"]', 'Vorname');
    await page.fill('input[id="person-name"]', PERSON_SURNAME);
    await page.fill('input[id="person-gender"]', 'w');
    await page.fill('input[id="person-email"]', `e2e-${base}@example.org`);
    await page.click('#person-save-button');

    // Zurück auf /people mit Erfolgsmeldung
    await expect(page).toHaveURL(/\/people$/, { timeout: 10_000 });
    await expect(
      page.getByText(`Person "${PERSON_SURNAME}" angelegt`).first()
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('td', { hasText: PERSON_SURNAME }).first()).toBeVisible({ timeout: 10_000 });

    const persons: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    const person = persons.find((p) => p.surname === PERSON_SURNAME);
    expect(person, 'Person fehlt in der API').toBeTruthy();
    expect(person.given_name).toBe('Vorname');
    expect(person.full_name).toBe(PERSON_FULL);
    const personId: number = person.id;

    // Bearbeiten: Vorname ändern
    await page.goto(`/people/${personId}/edit`);
    await expect(page.getByRole('heading', { name: /Person bearbeiten/ }).first()).toBeVisible();
    await page.fill('input[id="person-given_name"]', 'Geändert');
    await page.click('#person-save-button');
    await expect(page.getByText('Person gespeichert').first()).toBeVisible({ timeout: 10_000 });

    const persons2: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    const updated = persons2.find((p) => p.id === personId);
    expect(updated.given_name, 'Bearbeiten wirkte nicht').toBe('Geändert');
    expect(updated.full_name).toBe(`Geändert ${PERSON_SURNAME}`);

    // Freies Band (base+4) direkt über die Personenseite ausgeben
    await page.selectOption('#person-band-select', { label: String(base + 4) });
    await page.click('#person-issue-button');
    await expect(
      page.getByText(`Band ${base + 4} wurde der Person ausgegeben.`).first()
    ).toBeVisible({ timeout: 10_000 });

    let bands: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    let bandPerson = bands.find((b) => b.number === base + 4);
    expect(bandPerson.status).toBe('ausgegeben');
    expect(bandPerson.person_name).toBe(`Geändert ${PERSON_SURNAME}`);

    // Person-Historie-Dialog öffnet sich und zeigt die Ausgabe
    await page.getByRole('button', { name: 'Historie' }).first().click();
    await expect(page.getByRole('heading', { level: 3, name: 'Historie' }).first()).toBeVisible();
    await expect(
      page.locator('div.inset-0').getByText('Ausgegeben').first()
    ).toBeVisible({ timeout: 5_000 });
  });

  test('4. Reservieren und Reservierung aufheben', async ({ page, request }) => {
    test.slow(); // Volllast: Dialog-Interaktion + API-Checks können >30s brauchen
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    await page.goto('/dashboard');
    const rowFor = (n: number) =>
      page.locator('tr', { has: page.locator(`td:text-is("${n}")`) }).first();
    const row = rowFor(base + 3);
    await expect(row).toBeVisible({ timeout: 15_000 });

    // Reservieren (Person auswählen)
    await row.getByRole('button', { name: 'Reservieren' }).click();
    await expect(page.locator('#reserve-person-select')).toBeVisible();
    await page.selectOption('#reserve-person-select', { label: PERSON_FULL_AFTER_EDIT });
    await page.click('#reserve-save-button');
    await expect(row.getByText('Reserviert')).toBeVisible({ timeout: 10_000 });
    await expect(row.getByText(PERSON_FULL_AFTER_EDIT)).toBeVisible();

    let bands: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    let band = bands.find((b) => b.number === base + 3);
    expect(band.status).toBe('reserviert');
    expect(band.person_name).toBe(PERSON_FULL_AFTER_EDIT);

    // Reservierung aufheben
    await row.getByRole('button', { name: 'Reservierung aufheben' }).click();
    await expect(page.locator('#confirm-save-button')).toBeVisible();
    await page.click('#confirm-save-button');
    await expect(row.getByText('Verfügbar')).toBeVisible({ timeout: 10_000 });

    bands = await (await request.get(`${API}/bands`, { headers })).json();
    band = bands.find((b) => b.number === base + 3);
    expect(band.status).toBe('verfügbar');
    expect(band.person_name).toBeNull();
  });

  test('5. Ausgeben, Verlust melden, wieder auffinden', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };
    const person = `Verlustperson-${base}`;

    await page.goto('/dashboard');
    const rowFor = (n: number) =>
      page.locator('tr', { has: page.locator(`td:text-is("${n}")`) }).first();
    const row = rowFor(base);
    await expect(row).toBeVisible({ timeout: 15_000 });

    // Ausgeben
    await row.getByRole('button', { name: 'Ausgeben' }).click();
    await expect(page.locator('#issue-person')).toBeVisible();
    await page.fill('#issue-person', person);
    await page.click('#issue-save-button');
    await expect(row.getByText('Ausgegeben')).toBeVisible({ timeout: 10_000 });
    await expect(row.getByText(person)).toBeVisible();

    // Verlust melden
    await row.getByRole('button', { name: 'Verloren melden' }).click();
    await expect(page.locator('#confirm-save-button')).toBeVisible();
    await page.click('#confirm-save-button');
    // exakte Zellen-Prüfung (kein Teilmengen-Treffer auf "Verloren melden")
    await expect(row.locator('td:text-is("Verloren")')).toBeVisible({ timeout: 10_000 });

    let bands: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    let band = bands.find((b) => b.number === base);
    expect(band.status).toBe('verlust');
    expect(band.issued).toBe(false);

    // Wieder auffinden -> wieder ausgegeben an dieselbe Person
    await row.getByRole('button', { name: 'Wieder auffinden' }).click();
    await expect(page.locator('#confirm-save-button')).toBeVisible();
    await page.click('#confirm-save-button');
    await expect(row.getByText('Ausgegeben')).toBeVisible({ timeout: 10_000 });
    await expect(row.getByText(person)).toBeVisible();

    bands = await (await request.get(`${API}/bands`, { headers })).json();
    band = bands.find((b) => b.number === base);
    expect(band.status).toBe('ausgegeben');
    expect(band.issued).toBe(true);
    expect(band.person_name).toBe(person);
  });

  test('6. Tauschen: zwei Bändchen derselben Person', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };
    const person = `Swapperson-${base}`;

    await page.goto('/dashboard');
    const rowFor = (n: number) =>
      page.locator('tr', { has: page.locator(`td:text-is("${n}")`) }).first();
    await expect(rowFor(base + 1)).toBeVisible({ timeout: 15_000 });

    // Band A (base+1) an Person ausgeben; Band B (base+2) bleibt verfügbar
    await rowFor(base + 1).getByRole('button', { name: 'Ausgeben' }).click();
    await expect(page.locator('#issue-person')).toBeVisible();
    await page.fill('#issue-person', person);
    await page.click('#issue-save-button');
    await expect(rowFor(base + 1).getByText('Ausgegeben')).toBeVisible({ timeout: 10_000 });

    // Tauschen: Ziel-Band = base+2 (verfügbar)
    await rowFor(base + 1).getByRole('button', { name: 'Tauschen' }).click();
    await expect(page.locator('#swap-target-select')).toBeVisible();
    await page.selectOption('#swap-target-select', { label: String(base + 2) });
    await page.click('#swap-save-button');

    await expect(rowFor(base + 1).getByText('Verfügbar')).toBeVisible({ timeout: 10_000 });
    await expect(rowFor(base + 2).getByText('Ausgegeben')).toBeVisible({ timeout: 10_000 });
    await expect(rowFor(base + 2).getByText(person)).toBeVisible();

    const bands: any[] = await (await request.get(`${API}/bands`, { headers })).json();
    const bandA = bands.find((b) => b.number === base + 1);
    const bandB = bands.find((b) => b.number === base + 2);
    expect(bandA.issued, 'Band A sollte nach Tausch verfügbar sein').toBe(false);
    expect(bandA.person_name, 'Band A sollte keine Person mehr haben').toBeNull();
    expect(bandB.issued, 'Band B sollte ausgegeben sein').toBe(true);
    expect(bandB.person_name, 'Band B gehört zur selben Person').toBe(person);

    // Historie: SWAP_OUT (Quellband) / SWAP_IN (Zielband)
    const historyA: any[] = await (
      await request.get(`${API}/bands/${bandA.id}/history`, { headers })
    ).json();
    const historyB: any[] = await (
      await request.get(`${API}/bands/${bandB.id}/history`, { headers })
    ).json();
    expect(historyA.some((e) => e.action === 'SWAP_OUT')).toBe(true);
    expect(historyA.some((e) => e.action === 'SWAP_IN')).toBe(false);
    expect(historyB.some((e) => e.action === 'SWAP_IN')).toBe(true);
    expect(historyB.some((e) => e.action === 'SWAP_OUT')).toBe(false);
  });

  test('7. Personen-CSV-Import (legacy DLRG-Spalten)', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };
    const importSurname = `Testimport-${base}`;
    const importUid = `E2E-${base}-1`;

    const csv = [
      'DLRG-Manager-ID;Vorname;Nachname;Geb.-Datum;Geschlecht;DLRG-Account-ID;DLRG-Account;Email',
      `${importUid};Import;${importSurname};1990-01-02;m;acc-${base};dlrg-${base};import-${base}@example.org`,
    ].join('\n');

    await page.goto('/people/import');
    await page.setInputFiles('#import-file', {
      name: 'e2e-import.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv, 'utf-8'),
    });
    await page.click('#import-button');
    await expect(page.getByText(/angestellt|angelegt/).first()).toBeVisible({ timeout: 10_000 });

    const persons: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    const imported = persons.find((p) => p.surname === importSurname);
    expect(imported, 'Importierte Person fehlt').toBeTruthy();
    expect(imported.uid).toBe(importUid);
    expect(imported.given_name).toBe('Import');
    expect(imported.username).toBe(`dlrg-${base}`);
    expect(imported.user_account_id).toBe(`acc-${base}`);
  });

  test('8. Trainingsgruppen: anlegen, Mitglieder, umbenennen, löschen', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };

    await page.goto('/groups');

    // Anlegen
    await page.fill('#group-name', GROUP_NAME);
    await page.click('#group-create-button');
    await expect(page.getByRole('heading', { level: 3, name: GROUP_NAME }).first()).toBeVisible({
      timeout: 10_000,
    });

    let groups: any[] = await (await request.get(`${API}/groups`, { headers })).json();
    let group = groups.find((g) => g.name === GROUP_NAME);
    expect(group, 'Gruppe fehlt in der API').toBeTruthy();
    const groupId: number = group.id;

    // Mitglied hinzufügen (Nachname wurde in Test 3 bearbeitet)
    await page.selectOption(`#group-member-select-${groupId}`, {
      label: PERSON_FULL_AFTER_EDIT,
    });
    await page.click(`#group-member-add-${groupId}`);
    // UI lädt erst nach erfolgreichem POST nach – erst dann ist die API geprüft
    // (Entfernen-Button-Id trägt noch das personen-spezifische Suffix)
    await expect(
      page.locator(`[id^="group-member-remove-${groupId}-"]`)
    ).toBeVisible({ timeout: 10_000 });
    groups = await (await request.get(`${API}/groups`, { headers })).json();
    group = groups.find((g) => g.id === groupId);
    expect(group.members, 'Mitglied fehlt in der API').toHaveLength(1);
    expect(group.members[0].person_name).toBe(PERSON_FULL_AFTER_EDIT);
    const personId = group.members[0].person_id;
    await expect(
      page.locator(`#group-member-remove-${groupId}-${personId}`)
    ).toBeVisible({ timeout: 10_000 });

    // Mitglied entfernen
    await page.click(`#group-member-remove-${groupId}-${personId}`);
    // Entfernen-Button verschwindet erst nach dem Nachladen ohne Mitglied
    await expect(
      page.locator(`#group-member-remove-${groupId}-${personId}`)
    ).toBeHidden({ timeout: 10_000 });
    groups = await (await request.get(`${API}/groups`, { headers })).json();
    group = groups.find((g) => g.id === groupId);
    expect(group.members, 'Mitglied wurde nicht entfernt').toHaveLength(0);

    // Umbenennen
    const newName = `${GROUP_NAME}-neu`;
    await page.fill(`#group-rename-${groupId}`, newName);
    await page.click(`#group-rename-save-${groupId}`);
    await expect(page.getByRole('heading', { level: 3, name: newName }).first()).toBeVisible({
      timeout: 10_000,
    });

    // Löschen
    await page.click(`#group-delete-${groupId}`);
    await expect(page.locator('#group-delete-confirm-button')).toBeVisible();
    await page.click('#group-delete-confirm-button');
    await expect(
      page.getByRole('heading', { level: 3, name: newName }).first()
    ).toHaveCount(0, { timeout: 10_000 });

    groups = await (await request.get(`${API}/groups`, { headers })).json();
    expect(groups.find((g) => g.id === groupId), 'Gruppe ist nicht gelöscht').toBeUndefined();
  });

  test('9. Anleitung rendert echte Inhalte', async ({ page }) => {
    await ensureLoggedIn(page);
    const sections = Array.isArray((guideDe as any)['guide.sections'])
      ? ((guideDe as any)['guide.sections'] as any[])
      : [];
    expect(sections.length, 'guide.sections muss nicht leer sein').toBeGreaterThan(0);

    await page.goto('/guide');
    await expect(page.getByRole('heading', { name: (guideDe as any)['guide.title'] }).first()).toBeVisible();
    for (const section of sections) {
      await expect(page.getByRole('heading', { name: section.title }).first()).toBeVisible();
    }
  });

  test('10. Personen-XML/JSON-Import (DLRG-Format, Upsert)', async ({ page, request }) => {
    const token = await ensureLoggedIn(page);
    const headers = { Authorization: `Bearer ${token}` };
    const surname = `Xmltest-${base}`;
    const uidA = `E2E-${base}-xml1`;
    const uidB = `E2E-${base}-xml2`;
    const uidJson = `E2E-${base}-json1`;

    // DLRG-„personenTable“-XML: 8 Felder, DLRG-Manager-ID (→ uid) trägt
    // überall den Platzhalter „-“ – prüft, dass der nicht uid überschreibt.
    const fields = ['uid', 'Nachname', 'Vorname', 'Geb.-Datum', 'Geschlecht (Text)', 'DLRG-Manager-ID', 'DLRG-Account-Id', 'DLRG-Account'];
    const xml = (rows: string[][]) =>
      `<?xml version="1.0" encoding="utf-8"?>` +
      `<tabledata><fields>${fields.map((f) => `<field>${f}</field>`).join('')}</fields>` +
      `<data>${rows
        .map(
          (cols, i) =>
            `<row id="${i + 1}">${cols.map((v, j) => `<column-${j + 1}>${v}</column-${j + 1}>`).join('')}</row>`
        )
        .join('')}</data></tabledata>`;

    const xmlRows = [
      [uidA, surname, 'Anna', '01.02.1990', 'weiblich', '-', `acc-${base}`, `user-a-${base}`],
      [uidB, surname, 'Ben', '03.04.1995', 'männlich', '-', '-', '-'],
    ];
    const xmlBody = xml(xmlRows);

    // XML über die UI importieren
    await page.goto('/people/import');
    await page.setInputFiles('#import-file', {
      name: 'e2e-import.xml',
      mimeType: 'application/xml',
      buffer: Buffer.from(xmlBody, 'utf-8'),
    });
    await page.click('#import-button');
    await expect(
      page.getByText(`2 Personen angelegt, 0 aktualisiert`).first()
    ).toBeVisible({ timeout: 10_000 });

    // API: uid trotz DLRG-Manager-ID = „-“ gesetzt, Account-Felder gemappt
    let persons: any[] = await (await request.get(`${API}/persons`, { headers })).json();
    const a = persons.find((p) => p.uid === uidA);
    expect(a, 'XML-Person A fehlt').toBeTruthy();
    expect(a.surname).toBe(surname);
    expect(a.given_name).toBe('Anna');
    expect(a.user_account_id).toBe(`acc-${base}`);
    expect(a.username).toBe(`user-a-${base}`);
    const b = persons.find((p) => p.uid === uidB);
    expect(b, 'XML-Person B fehlt').toBeTruthy();
    expect(b.user_account_id ?? null, 'Platzhalter „-“ muss leer bleiben').toBeNull();

    // XML erneut importieren -> Upsert (0 angelegt, 2 aktualisiert)
    await page.goto('/people/import');
    await page.setInputFiles('#import-file', {
      name: 'e2e-import-again.xml',
      mimeType: 'application/xml',
      buffer: Buffer.from(xmlBody, 'utf-8'),
    });
    await page.click('#import-button');
    await expect(
      page.getByText(`0 Personen angelegt, 2 aktualisiert`).first()
    ).toBeVisible({ timeout: 10_000 });

    // JSON (gleiche Struktur wie XML) über die API
    const jsonBody = JSON.stringify({
      fields,
      data: [
        {
          'column-1': uidJson,
          'column-2': surname,
          'column-3': 'Carla',
          'column-4': '15.06.2000',
          'column-5': 'weiblich',
          'column-6': '-',
          'column-7': `accj-${base}`,
          'column-8': `user-j-${base}`,
        },
      ],
    });
    const jsonResp = await request.post(`${API}/persons/import`, {
      headers,
      multipart: {
        file: {
          name: 'e2e-import.json',
          mimeType: 'application/json',
          buffer: Buffer.from(jsonBody, 'utf-8'),
        },
      },
    });
    expect(jsonResp.status()).toBe(200);
    expect((await jsonResp.json()).detail).toBe('1 Personen angelegt, 0 aktualisiert');

    persons = await (await request.get(`${API}/persons`, { headers })).json();
    const j = persons.find((p) => p.uid === uidJson);
    expect(j, 'JSON-Person fehlt').toBeTruthy();
    expect(j.given_name).toBe('Carla');
    expect(j.user_account_id).toBe(`accj-${base}`);
    expect(j.username).toBe(`user-j-${base}`);
  });
});
