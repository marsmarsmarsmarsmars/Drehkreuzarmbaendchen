import { test, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';

/**
 * E2E-Test: Runde 3 – Benachrichtigungen & Kommunikation (Punkte 1, 2, 3, 7, 21)
 *
 *   1. Webhooks: POST mit HMAC-SHA256-Signatur (Mock-Sink), Payload-Form,
 *      Ereignis-Filter pro Webhook
 *   2. Webhook-Fehler → In-App-Benachrichtigung + Audit-Log; Verlust → In-App
 *   3. SMTP-Versand (Mini-Sink), Ereignis-Toggle, eigene E-Mail-Vorlage,
 *      Empfänger-Fallback auf die Admin-Liste
 *   4. Rückgabe-Erinnerung: fällige Ausgaben werden gemeldet, Duplikate
 *      werden über issues.reminder_sent_at verhindert
 *   5. UI: Glocke mit Badge, Dropdown, alles-lesen
 *   6. UI: Benachrichtigungs-Seite (Filter, alles-lesen)
 *   7. UI: Einstellungen – Gruppen Ereignisse/Webhooks/Vorlagen
 *
 * Namensfenster ist zeitbasiert (gleiches Muster wie die anderen Specs).
 * Verifizierte Backend-Fakten, gegen die der Test geschrieben ist:
 *   - POST-Endpunkte geben 200 zurück (kein 201)
 *   - „loss"/„return" setzen voraus, dass das Band ausgegeben ist
 *   - issue verlangt eine Person (person_id oder auflösbarer person_name)
 *   - E-Mails gehen an die Personen-Adresse, sonst an die Admin-Liste
 *   - Webhook-Signatur: HMAC-SHA256 (hex) über den rohen Body
 *   - Webhook-Worker verarbeitet Events asynchron (Queue-Poll 1 s)
 */

const API = 'http://localhost:8000/api';
const E2E_USER = process.env.E2E_USER || 'admin';
const E2E_PASS = process.env.E2E_PASS || 'admin123';

// Eigenes Namensfenster: wechselt jede Sekunde (Kollision praktisch ausgeschlossen)
const base = 700000 + (Math.floor(Date.now() / 1000) % 1_000_000);
const WEBHOOK_SECRET = `geheim-${base}`;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// API-Helfer
// ---------------------------------------------------------------------------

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

let sharedRangeId: number | null = null;

async function getRangeId(request: APIRequestContext, token: string): Promise<number> {
  if (sharedRangeId !== null) return sharedRangeId;
  const res = await request.post(`${API}/ranges`, {
    headers: authHeaders(token),
    data: { name: `e2e-r3-${base}`, range_start: base, range_end: base + 99 },
  });
  expect(res.status(), 'Nummernkreis anlegen').toBe(200);
  const body: any = await res.json();
  expect(body.id, 'Nummernkreis-ID fehlt').toBeTruthy();
  sharedRangeId = body.id;
  return sharedRangeId;
}

async function createBand(request: APIRequestContext, token: string, number: number): Promise<number> {
  const rangeId = await getRangeId(request, token);
  const res = await request.post(`${API}/bands`, {
    headers: authHeaders(token),
    data: { number, range_id: rangeId },
  });
  expect(res.status(), `Band ${number} anlegen`).toBe(200);
  const body: any = await res.json();
  expect(body.id, 'Band-ID fehlt').toBeTruthy();
  return body.id;
}

async function issueBand(request: APIRequestContext, token: string, bandId: number, personId?: number) {
  const res = await request.post(`${API}/bands/${bandId}/issue`, {
    headers: authHeaders(token),
    data: personId !== undefined ? { person_id: personId } : { person_name: 'Unbekannt' },
  });
  expect(res.status(), `Band ${bandId} ausgeben`).toBe(200);
  return res.json();
}

async function createPerson(request: APIRequestContext, token: string, email?: string): Promise<number> {
  const res = await request.post(`${API}/persons`, {
    headers: authHeaders(token),
    data: {
      surname: `E2E-R3-${base}`,
      given_name: 'Testperson',
      ...(email ? { email } : {}),
    },
  });
  expect(res.status(), 'Person anlegen').toBe(200);
  const body: any = await res.json();
  expect(body.id, 'Person-ID fehlt').toBeTruthy();
  return body.id;
}

/** Wartet (pollt), bis `check` truthy wird – für asynchrone Worker-Events. */
async function waitFor(check: () => Promise<boolean>, timeoutMs = 20_000, stepMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(stepMs);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Mock-Webhook-Sink (HTTP): sammelt POSTs als Buffer + Header
// ---------------------------------------------------------------------------

type ReceivedWebhook = { body: Buffer; signature: string | undefined };
type WebhookSink = { url: string; received: ReceivedWebhook[]; stop: () => Promise<void> };

function startWebhookSink(): Promise<WebhookSink> {
  const received: ReceivedWebhook[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        body: Buffer.concat(chunks),
        signature: req.headers['x-webhook-signature'] as string | undefined,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}/hook`,
        received,
        stop: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Mini-SMTP-Sink (net): spricht das Minimal-Protokoll (220/250/354)
// ---------------------------------------------------------------------------

type SmtpMessage = { from: string; to: string[]; data: string };
type SmtpSink = { port: number; messages: SmtpMessage[]; stop: () => Promise<void> };

function startSmtpSink(): Promise<SmtpSink> {
  const messages: SmtpMessage[] = [];
  const server = createNetServer((socket: Socket) => {
    socket.write('220 e2e-sink E2E\r\n');
    let buf = '';
    let inData = false;
    let dataLines: string[] = [];
    let currentFrom = '';
    const recipients: string[] = [];
    socket.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            messages.push({ from: currentFrom, to: [...recipients], data: dataLines.join('\r\n') });
            dataLines = [];
            socket.write('250 OK\r\n');
          } else {
            dataLines.push(line);
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250 e2e-sink\r\n');
        } else if (upper.startsWith('MAIL FROM')) {
          currentFrom = line;
          socket.write('250 OK\r\n');
        } else if (upper.startsWith('RCPT TO')) {
          recipients.push(line.replace(/^RCPT TO:\s*/i, '').replace(/^<|>$/g, ''));
          socket.write('250 OK\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 Ende mit <CR LF>.<CR LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
    socket.on('error', () => socket.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        messages,
        stop: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

/** Q-encoding (RFC 2047) für E-Mail-Header dekodieren: „_“ = Leerzeichen, „=XX“ = Hex-Byte. */
function decodeQEncoding(payload: string): string {
  const src = payload.replace(/_/g, ' ');
  const bytes: number[] = [];
  let i = 0;
  while (i < src.length) {
    const m = /^=([0-9a-fA-F]{2})/.exec(src.slice(i));
    if (m) {
      bytes.push(parseInt(m[1], 16));
      i += 3;
    } else {
      const code = src.codePointAt(i)!;
      if (code < 0x80) {
        bytes.push(code);
        i += 1;
      } else {
        // Literal-USF-8-Fallback (sollte von Python nie vorkommen)
        const rest = Buffer.from(src.slice(i), 'utf8');
        for (const b of rest) bytes.push(b);
        break;
      }
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Subject-Zeile dekodieren (plain oder RFC-2047 base64/quoted-printable). */
function decodeSubject(raw: string): string {
  return raw
    .replace(/^Subject:\s*/i, '')
    .replace(/=\?utf-8\?([BQbq])\?([^?]*)\?=/g, (_m, enc, payload) =>
      enc.toUpperCase() === 'B' ? Buffer.from(payload, 'base64').toString('utf8') : decodeQEncoding(payload)
    );
}

/** Empfänger einer SMTP-Nachricht (to-Liste flachgemacht). */
function allRecipients(msg: SmtpMessage): string {
  return msg.to.join(',');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Runde 3: Benachrichtigungen & Kommunikation', () => {
  test.describe.configure({ mode: 'serial' });

  test.afterEach(async ({ request }) => {
    // Runde-3-Settings auf Defaults zurücksetzen (best effort, damit der
    // Zustand andere Specs/ Läufe nicht beeinflusst).
    try {
      const token = await apiLogin(request);
      await putSettings(request, token, {
        'webhooks.enabled': false,
        'webhooks.list': [],
        'email.enabled': false,
        'events.issue': false,
        'events.return': false,
        'events.loss': false,
        'events.person_created': false,
        'events.reminder': false,
        'templates.issue': null,
        'templates.return': null,
        'templates.loss': null,
        'templates.person_created': null,
        'templates.reminder': null,
        'reminders.days': null,
      });
    } catch (err) {
      console.warn('Runde-3-Cleanup fehlgeschlagen:', err);
    }
  });

  test('1. Webhook: HMAC-Signatur, Payload-Form, Ereignis-Filter', async ({ request }) => {
    const token = await apiLogin(request);
    const sink = await startWebhookSink();
    try {
      // Webhook nur für Ereign „issue" konfigurieren (Filter testen)
      await putSettings(request, token, {
        'webhooks.enabled': true,
        'webhooks.list': [
          { name: 'e2e-sink', url: sink.url, events: ['issue'], secret: WEBHOOK_SECRET },
        ],
      });

      const personId = await createPerson(request, token, `p1-${base}@example.org`);
      const bandId = await createBand(request, token, base + 1);
      await issueBand(request, token, bandId, personId);

      // Worker verarbeitet asynchron (Queue-Poll 1 s) → auf Zustellung warten
      const delivered = await waitFor(async () => {
        const hit = sink.received.find((r) => {
          try {
            return JSON.parse(r.body.toString('utf8')).event === 'issue';
          } catch {
            return false;
          }
        });
        return Boolean(hit);
      });
      expect(delivered, 'Webhook-Zustellung für „issue" blieb aus').toBe(true);

      const received = sink.received.find((r) => {
        try {
          return JSON.parse(r.body.toString('utf8')).event === 'issue';
        } catch {
          return false;
        }
      })!;

      // HMAC-SHA256-Signatur über den rohen Body verifizieren
      const expectedSig = createHmac('sha256', WEBHOOK_SECRET).update(received.body).digest('hex');
      expect(received.signature, 'X-Webhook-Signatur fehlt/falsch').toBe(expectedSig);

      // Payload-Form: {event, ts, actor, payload}
      const payload = JSON.parse(received.body.toString('utf8'));
      expect(payload.event).toBe('issue');
      expect(payload.actor).toBe(E2E_USER);
      expect(typeof payload.ts).toBe('string');
      expect(payload.payload.band).toBe(String(base + 1));
      expect(payload.payload.actor).toBe(E2E_USER);

      // Ereignis-Filter: „return" darf nicht zugestellt werden
      await request.post(`${API}/bands/${bandId}/return`, { headers: authHeaders(token) });
      await sleep(3000);
      const issueCount = sink.received.filter((r) => {
        try {
          return JSON.parse(r.body.toString('utf8')).event === 'issue';
        } catch {
          return false;
        }
      }).length;
      const returnCount = sink.received.filter((r) => {
        try {
          return JSON.parse(r.body.toString('utf8')).event === 'return';
        } catch {
          return false;
        }
      }).length;
      expect(issueCount, 'genau eine issue-Zustellung erwartet').toBe(1);
      expect(returnCount, 'Filter soll „return" ausschließen').toBe(0);
    } finally {
      await sink.stop();
    }
  });

  test('2. Webhook-Fehler: In-App-Benachrichtigung + Audit-Log; Verlust-Benachrichtigung', async ({ request }) => {
    const token = await apiLogin(request);

    // Toden Port Determinismus: Sink starten, Port merken, wieder schließen
    const deadSink = await startWebhookSink();
    const deadUrl = deadSink.url;
    await deadSink.stop();

    await putSettings(request, token, {
      'webhooks.enabled': true,
      'webhooks.list': [{ name: 'e2e-broken', url: deadUrl, events: ['loss'], secret: '' }],
    });

    const bandId = await createBand(request, token, base + 2);
    await issueBand(request, token, bandId);
    const lossRes = await request.post(`${API}/bands/${bandId}/loss`, { headers: authHeaders(token) });
    expect(lossRes.status(), 'Band als verloren melden').toBe(200);

    // Worker: Webhook-Fehler → Benachrichtigung „webhook_error"; Verlust → „loss"
    const seen = await waitFor(async () => {
      const res = await request.get(`${API}/notifications?unread=true&limit=200`, { headers: authHeaders(token) });
      expect(res.status()).toBe(200);
      const page: any = await res.json();
      const types = new Set((page.items || []).map((n: any) => n.type));
      return types.has('webhook_error') && types.has('loss');
    });
    expect(seen, 'Benachrichtigungen webhook_error/loss erzeugt').toBe(true);

    // Audit-Log: notify.webhook_failed wurde geschrieben
    const auditRes = await request.get(`${API}/audit-log?action=notify.webhook_failed&limit=50`, {
      headers: authHeaders(token),
    });
    expect(auditRes.status()).toBe(200);
    const audit: any = await auditRes.json();
    const failedEntries = (audit.items || []).filter((e: any) => e.action === 'notify.webhook_failed');
    expect(failedEntries.length, 'Audit-Log-Eintrag für Webhook-Fehler').toBeGreaterThan(0);
  });

  test('3. SMTP-Versand: Ereignis-Toggle, eigene Vorlage, Empfänger-Fallback', async ({ request }) => {
    const token = await apiLogin(request);
    const smtp = await startSmtpSink();
    try {
      const p1Email = `p1-${base}@example.org`;
      const adminList = `admin-list-${base}@example.org`;

      // SMTP aktivieren + Ereignisse einschalten + eigene Vorlage für „issue"
      await putSettings(request, token, {
        'email.enabled': true,
        'email.smtp_host': '127.0.0.1',
        'email.smtp_port': smtp.port,
        'email.from': 'noreply@drehkreuz.example',
        'email.admin_recipients': adminList,
        'email.smtp_use_tls': false,
        'events.person_created': true,
        'events.issue': true,
        'templates.issue': {
          subject: 'E2E-Ausgabe Nr. {band}',
          body: 'Hallo {name}, Band {band} von {person} am {datum}.',
        },
      });

      // Vorlage ist als benutzerdefiniert markiert (Punkt 2)
      const tplRes = await request.get(`${API}/email-templates`, { headers: authHeaders(token) });
      expect(tplRes.status()).toBe(200);
      const templates: any = await tplRes.json();
      expect(templates.issue.is_custom, 'eigene Vorlage als custom markiert').toBe(true);
      expect(templates.issue.subject).toBe('E2E-Ausgabe Nr. {band}');

      // Person mit E-Mail → person_created-Mail an die Personen-Adresse
      const p1Id = await createPerson(request, token, p1Email);
      // Band ausgeben an Person mit E-Mail → issue-Mail (eigene Vorlage) an Person
      const b1Id = await createBand(request, token, base + 3);
      await issueBand(request, token, b1Id, p1Id);

      // Person ohne E-Mail → Fallback auf Admin-Liste (person_created + issue)
      const p2Id = await createPerson(request, token);
      const b2Id = await createBand(request, token, base + 4);
      await issueBand(request, token, b2Id, p2Id);

      // Test-Mail-Endpoint (Punkt 1) → liefert eine weitere Mail ein
      const testMailRes = await request.post(`${API}/notify/test-email`, {
        headers: authHeaders(token),
        data: { to: `test-mail-${base}@example.org` },
      });
      expect(testMailRes.status(), 'Test-Mail-Versand').toBe(200);

      // Auf Verarbeitung warten: person_created(P1), issue(B1), person_created(P2→Admin),
      // issue(B2→Admin), Test-Mail
      const arrived = await waitFor(async () => smtp.messages.length >= 5);
      expect(arrived, `SMTP-Sink hat ${smtp.messages.length}/5 Messages`).toBe(true);

      const bySubject = (subject: string) =>
        smtp.messages.filter((m) => m.data.split('\r\n').some((l) => decodeSubject(l) === subject));

      // person_created-Mail (Standard-Vorlage) an Personen-Adresse
      const welcome = bySubject('Willkommen beim Drehkreuz-Armbändchen');
      expect(welcome.length, 'Willkommens-Mail an P1').toBeGreaterThanOrEqual(1);
      expect(welcome.some((m) => allRecipients(m).includes(p1Email)), 'Empfänger = Personen-Adresse').toBe(true);

      // issue-Mail mit eigener Vorlage: Betreff + Body gerendert
      const issueMails = bySubject(`E2E-Ausgabe Nr. ${base + 3}`);
      expect(issueMails.length, 'issue-Mail (eigene Vorlage) an P1').toBeGreaterThanOrEqual(1);
      const issueBody = issueMails[0].data;
      expect(issueBody).toContain(`Band ${base + 3}`);
      expect(issueBody).toContain('Testperson');
      expect(issueMails.some((m) => allRecipients(m).includes(p1Email)), 'issue-Mail an Personen-Adresse').toBe(true);

      // Empfänger-Fallback: B2 (Person ohne E-Mail) → Admin-Liste
      const adminMails = smtp.messages.filter((m) => allRecipients(m).includes(adminList));
      expect(adminMails.length, 'Admin-Liste als Fallback-Empfänger').toBeGreaterThanOrEqual(2);

      // Test-Mail ankam
      const testMails = smtp.messages.filter((m) => allRecipients(m).includes(`test-mail-${base}@example.org`));
      expect(testMails.length, 'Test-Mail-Zustellung').toBeGreaterThanOrEqual(1);

      // Toggle aus: events.issue=false → keine weitere issue-Mail
      await putSettings(request, token, { 'events.issue': false });
      const b3Id = await createBand(request, token, base + 5);
      await issueBand(request, token, b3Id, p2Id);
      await sleep(3000);
      const afterToggle = bySubject(`E2E-Ausgabe Nr. ${base + 5}`);
      expect(afterToggle.length, 'Toggle aus → keine issue-Mail').toBe(0);
    } finally {
      await smtp.stop();
    }
  });

  test('4. Rückgabe-Erinnerung: fällige Ausgaben werden gemeldet, Duplikate unterbunden', async ({ request }) => {
    const token = await apiLogin(request);

    // 0 Tage → alle offenen Ausgaben sind sofort fällig
    await putSettings(request, token, { 'reminders.days': 0, 'events.reminder': false });

    const bandId = await createBand(request, token, base + 6);
    const personId = await createPerson(request, token);
    await issueBand(request, token, bandId, personId);

    const runRes = await request.post(`${API}/reminders/run`, { headers: authHeaders(token) });
    expect(runRes.status(), 'Erinnerungslauf').toBe(200);
    const first: any = await runRes.json();
    expect(typeof first.reminded).toBe('number');
    expect(first.reminded, 'mindestens das frisch ausgegebene Band ist fällig').toBeGreaterThanOrEqual(1);

    // Zweiter Lauf: Duplikate werden über issues.reminder_sent_at unterbunden
    const runRes2 = await request.post(`${API}/reminders/run`, { headers: authHeaders(token) });
    expect(runRes2.status()).toBe(200);
    const second: any = await runRes2.json();
    expect(second.reminded, 'zweiter Lauf ohne Duplikate').toBe(0);

    // In-App-Benachrichtigung vom Typ „reminder" existiert (Punkt 7)
    const notifRes = await request.get(`${API}/notifications?limit=200`, { headers: authHeaders(token) });
    expect(notifRes.status()).toBe(200);
    const page: any = await notifRes.json();
    const reminders = (page.items || []).filter((n: any) => n.type === 'reminder');
    expect(reminders.length, 'Reminder-Benachrichtigung im Zentrum').toBeGreaterThan(0);
  });

  test('5. UI: Glocke mit Badge, Dropdown, alles-lesen', async ({ page, request }) => {
    const token = await apiLogin(request);
    // TOTP-Pflicht sicherheitshausweise aus (Runde-2-Setting könnte stehen)
    await putSettings(request, token, { 'security.totp_admin_required': null });

    // Ungelesene Benachrichtigung erzeugen (Verlust → In-App, Punkt 7)
    const bandId = await createBand(request, token, base + 7);
    await issueBand(request, token, bandId);
    const lossRes = await request.post(`${API}/bands/${bandId}/loss`, { headers: authHeaders(token) });
    expect(lossRes.status()).toBe(200);
    const hasUnread = await waitFor(async () => {
      const res = await request.get(`${API}/notifications/unread-count`, { headers: authHeaders(token) });
      const body: any = await res.json();
      return body.unread > 0;
    });
    expect(hasUnread, 'ungelesene Benachrichtigung vorhanden').toBe(true);

    // UI-Login
    await page.goto('/login');
    await page.fill('#username', E2E_USER);
    await page.fill('#password', E2E_PASS);
    await page.click('#login-button');
    await page.waitForURL('**/dashboard', { timeout: 10_000 });

    // Glocke + Badge
    await expect(page.locator('#notification-bell')).toBeVisible();
    await expect(page.locator('#notification-badge')).toBeVisible();

    // Dropdown öffnen, alles-lesen → Badge verschwindet
    await page.click('#notification-bell');
    await expect(page.locator('#notification-dropdown')).toBeVisible();
    await page.click('#notification-mark-all');
    await expect(page.locator('#notification-badge')).toHaveCount(0);
  });

  test('6. UI: Benachrichtigungs-Seite (Filter, alles-lesen)', async ({ page, request }) => {
    const token = await apiLogin(request);
    await putSettings(request, token, { 'security.totp_admin_required': null });

    // Frische ungelesene Benachrichtigung erzeugen
    const bandId = await createBand(request, token, base + 8);
    await issueBand(request, token, bandId);
    const lossRes = await request.post(`${API}/bands/${bandId}/loss`, { headers: authHeaders(token) });
    expect(lossRes.status()).toBe(200);
    await waitFor(async () => {
      const res = await request.get(`${API}/notifications/unread-count`, { headers: authHeaders(token) });
      const body: any = await res.json();
      return body.unread > 0;
    });

    // UI-Login → Benachrichtigungs-Seite
    await page.goto('/login');
    await page.fill('#username', E2E_USER);
    await page.fill('#password', E2E_PASS);
    await page.click('#login-button');
    await page.waitForURL('**/dashboard', { timeout: 10_000 });
    await page.goto('/notifications');

    await expect(page.getByRole('heading', { name: 'Benachrichtigungen' })).toBeVisible();
    // Eintrag ist gelistet (Type „loss" sichtbar)
    await expect(page.locator('text=loss').first()).toBeVisible();

    // Filter „nur ungelesene" → Eintrag noch sichtbar
    await page.check('#notifications-unread-only');
    await expect(page.locator('text=loss').first()).toBeVisible();

    // Alles-lesen → Erfolgsmeldung, Filter bleibt aktiv → Liste wird leer
    await page.click('#notifications-mark-all');
    await expect(page.getByText('Alle Benachrichtigungen als gelesen markiert.')).toBeVisible();
    await expect(page.getByText('Keine Benachrichtigungen vorhanden.')).toBeVisible({ timeout: 10_000 });
  });

  test('7. UI: Einstellungen – Ereignisse, Webhooks, Vorlagen', async ({ page, request }) => {
    test.slow(); // UI-Tab-Wechsel + expect.poll-Loops können >30s brauchen
    const token = await apiLogin(request);
    await putSettings(request, token, { 'security.totp_admin_required': null });

    // UI-Login → Einstellungen
    await page.goto('/login');
    await page.fill('#username', E2E_USER);
    await page.fill('#password', E2E_PASS);
    await page.click('#login-button');
    await page.waitForURL('**/dashboard', { timeout: 10_000 });
    await page.goto('/settings');

    // Tabs für die Runde-3-Gruppen existieren
    await expect(page.locator('#tab-events')).toBeVisible();
    await expect(page.locator('#tab-webhooks')).toBeVisible();
    await expect(page.locator('#tab-templates')).toBeVisible();

    // Ereignisse: Toggle setzen + speichern → per API verifizieren
    await page.click('#tab-events');
    await expect(page.locator('#setting-events-issue')).toBeVisible();
    await page.check('#setting-events-issue');
    await page.locator('#settings-save-button').first().click();
    await expect
      .poll(async () => {
        const res = await request.get(`${API}/settings`, { headers: authHeaders(token) });
        const settings: any = await res.json();
        return settings['events.issue'];
      }, { timeout: 10_000 })
      .toBeTruthy();

    // Webhooks: aktivieren, Eintrag anlegen, speichern → per API verifizieren
    await page.click('#tab-webhooks');
    await expect(page.locator('#setting-webhooks-enabled')).toBeVisible();
    await page.check('#setting-webhooks-enabled');
    await page.getByRole('button', { name: 'Webhook hinzufügen' }).click();
    await expect(page.locator('#webhook-name-0')).toBeVisible();
    await page.fill('#webhook-name-0', 'UI-Test');
    await page.fill('#webhook-url-0', 'http://127.0.0.1:9/e2e');
    await page.locator('#settings-save-button').first().click();
    await expect
      .poll(async () => {
        const res = await request.get(`${API}/settings`, { headers: authHeaders(token) });
        const settings: any = await res.json();
        const list = settings['webhooks.list'];
        return Array.isArray(list) && list.length === 1 && list[0].url === 'http://127.0.0.1:9/e2e';
      }, { timeout: 10_000 })
      .toBe(true);

    // Vorlagen: eigenes Betreff-Feld setzen + speichern → per API verifizieren
    await page.click('#tab-templates');
    await expect(page.locator('#template-subject-issue')).toBeVisible();
    await expect(page.locator('#template-body-issue')).toBeVisible();
    await page.fill('#template-subject-issue', 'UI-Test {band}');
    await page.locator('#settings-save-button').first().click();
    await expect
      .poll(async () => {
        const res = await request.get(`${API}/email-templates`, { headers: authHeaders(token) });
        const templates: any = await res.json();
        return templates.issue?.subject === 'UI-Test {band}' && templates.issue?.is_custom === true;
      }, { timeout: 10_000 })
      .toBe(true);
  });
});