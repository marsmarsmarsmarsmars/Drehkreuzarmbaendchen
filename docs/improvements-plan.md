# Master-Plan: Verbesserungs-Runde (38 Punkte)

Stand: 21.12.2026. Auswahl aus der 50-Punkte-Liste (Original: Chat-Nr. 1–50,
Kategorien A–F). Geplant, aber **noch nicht umgesetzt** – Umsetzung Rundenschritt
für Rundenschritt, je Runde mit E2E-Prüfung (`/testen`), Commit (Deutsch) und Push.

**Auswahl:** 1, 2, 3, 7, 8, 9, 10, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27,
29, 30, 31, 32, 34, 35, 36, 37, 38, 39, 40, 42, 43, 44, 45, 47, 48, 49 (37 Punkte).
Nicht umgesetzt: 4, 5, 11, 12, 13, 19, 20, 28, 33, 41, 46, 50 (nicht ausgewählt)
und **6 (Web-Push: auf deferen** nach Entscheidung am 21.12.2026 – Web Push
braucht in Produktion HTTPS; falls später 46 umgesetzt wird, folgt 6).

---

## Aufteilung in Runden

| Runde | Inhalt | Punkte |
|---|---|---|
| 1 | Fundament: Einstellungen, Audit-Log, Health, CI | 43, 44, 14, 49, 48 |
| 2 | Sicherheit & Rollen | 10, 9, 8 |
| 3 | Benachrichtigungen & Kommunikation | 1, 2, 3, 7, 21 |
| 4 | Exporte, Import & Datenhaltung | 15, 16, 17, 18, 22, 23, 24, 45 |
| 5 | Statistiken & Dashboard | 25, 26, 27, 29, 30, 32, 31 |
| 6 | Bedienung & UX | 34, 36, 37, 38, 39, 40, 42 |
| 7 | Offline-Modus | 35 |
| 8 | Betrieb | 47 |

**Warum diese Reihenfolge:**
- **Runde 1 zuerst**, weil das Einstellungscenter (43) die Basis für E-Mail,
  Nextcloud, Webhooks, Backups und Schwellwerte ist, das Audit-Log für 14/37
  und die CI (48) alle nachfolgenden Runden regressions-sichert.
- **Runde 2 vor Runde 3/4**, weil Benachrichtigungen/Exporte später an die
  Rollengrenzen (10) angepasst werden müssen (z. B. nur Admin sieht
  Einstellungen) – umgekehrt wäre es ein Breaking Change.
- **Offline (35) zuletzt**, weil der Sync alle anderen Endpoints als stabile
  Schnittstelle braucht.

---

## Runde 1 – Fundament

### 43. Zentrales Einstellungscenter (Admin-Bereich)
- **Backend:** neue Tabelle `Setting` (`key` TEXT PK, `value` TEXT als JSON,
  `updated_at`), CRUD-Endpoints `GET/PUT /api/settings` (admin-only),
  Gruppen: `email`, `nextcloud`, `webhooks`, `thresholds`, `export`,
  `reminders`. Secrets (SMTP-Passwort, Nextcloud-Token) nur als
  „gesetzt/nicht gesetzt“ auslesbar (`PUT` mit leerem Wert = unverändert).
- **Frontend:** neue Seite `/settings` (nur Admin), Tabs pro Gruppe, alle
  Texte in `de.json`.
- **Bestehende Config** (u. a. Export-Intervall) migrieren: DB-Wert hat
  Vorrang, falls unset → alter Default. Kein Breaking Change.
- Aufwand: **L** (Basis für 1, 2, 3, 15, 16, 21, 24, 3).

### 44. Audit-Log-Ansicht in der UI (+ 14. Login-Historie)
- **Backend:** neue Tabelle `AuditLog` (`id`, `ts`, `user_id` NULL-allow,
  `action`, `entity`, `entity_id`, `detail` JSON, `ip`). Schreibpunkte:
  Login/Logout (→ deckt **14** ab), alle CUD-Operationen (Personen, Bändchen,
  Nummernkreise, Gruppen, Einstellungen), Importe, Exporte.
  Endpoint `GET /api/audit-log?entity=&action=&user=&from=&to=` (admin-only,
  paginiert).
- **Frontend:** neue Seite `/audit` mit Filterleiste (Datum, Aktion, Benutzer,
  Entität) und Tabelle; Eintrag in Sidebar (Admin).
- Aufwand: **M** (Modell + Schreibpunkte), **M** (UI).

### 49. Health-Endpoint & Statusseite
- **Backend:** `GET /healthz` (öffent­lich, ohne Auth): `db: ok`,
  `scheduler: running|stopped`, `last_export`, `last_backup`, `version`.
- **Frontend:** kleine Statuszeile im Dashboard-Footer bzw. eigene Ansicht
  „System“ (Admin) mit Details; Polling alle 60 s.
- Aufwand: **S**.

### 48. CI auf GitHub Actions
- `.github/workflows/ci.yml`: bei Push/PR → Matrix `ubuntu-latest`:
  1. `backend`: venv + `pip install -r requirements.txt`, Smoke-Test der
     App-Imports (`python -c "from app.main import app"`) + neue Unit-Tests
     für Parser/Utils (neuer Ordner `backend/tests/`, `pytest` – Test-Only-
     Dependency, läuft nur in CI, nicht auf dem Pi).
  2. `client`: `npm ci && npm run build`.
  3. E2E: `npx playwright install --with-deps chromium && npx playwright test
     --project=chromium` (Playwright startet uvicorn + Vite selbst).
- Aufwand: **S** (Konfiguration), danach jede Runde automatisch abgesichert.

**Runde 1 – Schema:** `Setting`, `AuditLog`. **Abhängigkeiten:** keine.

---

## Runde 2 – Sicherheit & Rollen

### 10. Rollenkonzept (Admin / Mitarbeiter / Nur-Lesen)
- **Schema:** `User.role` TEXT, Default `'admin'` (bestehende Accounts bleiben
  Admin – kein Breaking Change).
- **Backend:** zentrale Permission-Hilfe (z. B. `require_role("admin")` /
  `require_permission("bands.issue")`); Mapping pro Endpoint-Gruppe:
  - `admin`: alles
  - `staff`: Ausgabe/Rückgabe/Reservierung/Verlust/Tausch, Personen anlegen/
    bearbeiten (kein Löschen), Import
  - `readonly`: alle `GET`s, keine Schreib-Endpoints
- **Frontend:** Sidebar/Aktionen nach Rolle ausblenden, Schreib-Buttons
  deaktivieren; Rolle in User-Verwaltung wählbar.
- Aufwand: **M** (Backend-Enforcement ist der Hauptteil).

### 9. 2FA per TOTP für Admin-Accounts
- **Schema:** `User.totp_secret` TEXT NULL-allow.
- **Backend:** `POST /api/users/{id}/totp/enroll` (generiert Secret, liefert
  `otpauth://`-URI + QR als SVG), `POST /api/login/totp` (2. Faktor),
  `POST /api/users/{id}/totp/disable`. Login-Flow: Passwort-Login → wenn
  `totp_secret` gesetzt → `pending`-Antwort → 2. Request mit TOTP-Code.
  Bibliothek: `pyotp` (reines Python, Pi-kompatibel). QR: Server-seitig als
  SVG (`qrcode`, ohne PIL nötig) oder Client-seitig.
- **Frontend:** Einrichtung in der Nutzer-Ansicht (QR + 6-stelliger Code),
  Login-Dialog um TOTP-Schritt erweitert.
- Aufwand: **M**.

### 8. OAuth2/OpenID-Login (Google, Microsoft, Keycloak)
- **Schema:** `UserIdentity` (`id`, `user_id` FK, `provider`, `subject`,
  `email`, UNIQUE(provider, subject)).
- **Backend:** `authlib` (reines Python). Generische OIDC-Konfiguration im
  Einstellungscenter (`issuer`, `client_id`, `client_secret`, `scopes`) +
  Presets für Google/Microsoft. Endpoints: `GET /api/auth/oauth/{provider}/
  redirect` (Authorization Code + PKCE), `GET /api/auth/oauth/{provider}/
  callback` → Session-Cookie (kurzlebig) → Frontend tauscht Cookie gegen
  JWT. Bestands-User wird per E-Mail verknüpft, sonst neuer User (Rolle:
  `staff` bzw. Default aus Einstellungen – **keine** Admin-Erhebung ohne
  Bestätigung).
- **Frontend:** „Anmelden mit …“-Buttons auf der Login-Seite.
- Aufwand: **L** (der größte Sicherheitsbaustein).

**Runde 2 – Schema:** `User.role`, `User.totp_secret`, `UserIdentity`.

---

## Runde 3 – Benachrichtigungen & Kommunikation

### 1. SMTP-E-Mail-Versand konfigurierbar
- **Backend:** `app/notify.py` (neu): `send_email(to, subject, body_html,
  body_text)` über stdlib `smtplib` in `asyncio.to_thread` (kein neuer
  Sync-Pfad, Pi-kompatibel). Konfiguration aus `Setting.email`
  (Server, Port, Absender, TLS, Benutzer, Passwort). Ereignis-Hooks mit
  Toggle pro Typ: `events.issue`, `events.return`, `events.loss`,
  `events.person_created`. Empfänger: `Person.email` bzw. alle Admins.
- Aufwand: **M**.

### 2. E-Mail-Vorlagen (Deutsch, editierbar)
- **Backend:** Vorlagen als Setting-Werte (`templates.issue`, `templates.
  return`, …), Platzhalter `{name}`, `{band}`, `{person}`, `{datum}`
  (str.format, fail-safe: fehlender Platzhalter → leere Zeichenkette).
- **Frontend:** Vorlagen-Editor im Einstellungscenter mit „Vorschau“ und
  „Zurücksetzen auf Standard“.
- Aufwand: **M**.

### 3. Rückgabe-Erinnerung (Schwellwert X Tage)
- **Backend:** neuer Scheduler-Job (täglich, Uhrzeit einstellbar): offene
  Ausgaben (`Issue.returned_at IS NULL`) mit `issued_at < now - X Tage` →
  Erinnerung an die Person + Eintrag im Benachrichtigungszentrum (7).
  `Issue.reminder_sent_at` (TEXT NULL-allow) verhindert Duplikate; erneute
  Erinnerung alle 7 Tage.
- Aufwand: **M**.

### 7. In-App-Benachrichtigungszentrum
- **Backend:** neue Tabelle `Notification` (`id`, `ts`, `user_id` NULL =
  alle Admins, `type`, `message`, `read` BOOL). Schreibpunkte: Verlust,
  Erinnerungen fällig, Backup-Fehler (45), Integrity-Fehler (45),
  Webhook-Fehler (21). Endpoints: `GET /api/notifications?unread=1`
  (paginiert), `POST /api/notifications/read-all`, `DELETE /api/
  notifications/{id}`.
- **Frontend:** Glocke im Header mit ungelesen-Zähler (Polling 60 s),
  Dropdown-Liste, Kachel-Seite `/notifications` für die Historie.
- Aufwand: **M**.

### 21. Webhooks
- **Backend:** `Setting.webhooks` = Liste `{name, url, events[], secret}`.
  Bei Ereignis: POST JSON `{event, ts, actor, payload}` mit Header
  `X-Webhook-Signature` (HMAC-SHA256, stdlib `hmac`) über stdlib
  `urllib.request` in `to_thread` (Timeout 10 s, 1 Retry). Fehler →
  Benachrichtigung (7) + Audit-Log (44).
- **Frontend:** Webhook-Manager im Einstellungscenter (Test-Button
  „Sende Test-Event“).
- Aufwand: **S/M**.

### 6. Web-Push-Benachrichtigungen – **AUF DEFER**
Entscheidung am 21.12.2026: in dieser Runde nicht umgesetzt. Web Push braucht
in Produktion HTTPS (Punkt 46 ist nicht ausgewählt) → auf dem Pi ohne
Reverse-Proxy faktisch nur im LAN/localhost nutzbar. E-Mail (1/2/3) +
In-App-Benachrichtigungszentrum (7) bleiben die funktionierenden Kanäle.
Falls 46 (HTTPS-Deployment) später umgesetzt wird, folgt 6 als eigenes
Feature (VAPID-Key-Paar im Einstellungscenter, `PushSubscription`-Tabelle,
`pywebpush` – das armv6l-Wheel für `cryptography` muss dann verifiziert
werden).

**Runde 3 – Schema:** `Notification`, `Issue.reminder_sent_at`.

---

## Runde 4 – Exporte, Import & Datenhaltung

### 17. XLSX-Export
- **Backend:** `openpyxl` (reines Python) in den bestehenden Export-Job
  (`scheduler.py`): zusätzlich zu JSON/CSV eine `export.xlsx` (Blätter:
  Personen, Bändchen, Ausgaben, Nummernkreise, Gruppen). Endpoint
  `GET /api/export.xlsx` (Download).
- **Frontend:** Download-Button „XLSX“ im Export-Bereich.
- Aufwand: **S**.

### 18. Druckbericht als A4-PDF (Tages-/Wochenbericht)
- **Backend:** `fpdf2` (reines Python, Pi-kompatibel) in `app/pdfreport.py`:
  A4-Report mit Logo (falls in `client/public` vorhanden, sonst Kopfzeile
  „Drehkreuz-Armbändchen“), Zeitraum, Kennzahlen (ausgeliehen, zurück-
  gegeben, verloren, verfügbar) und Tabelle. TTF-Schrift: **DejaVu Sans**
  (Standard auf Raspberry OS) mit Fallback; Schriftdatei bei Bedarf ins
  Repo unter `backend/app/fonts/` einbinden.
- Endpoints: `GET /api/reports/daily.pdf`, `GET /api/reports/weekly.pdf`
  (Admin), Parameter `?date=`.
- **Frontend:** „Bericht drucken“ im Dashboard (Tages-/Wochenansicht wählen).
- Aufwand: **M**.

### 15. Direkt-Export in Nextcloud
- **Backend:** `Setting.nextcloud` = `{server, token, remote_path}`. Upload
  per WebDAV (`PROPFIND`-Check + `PUT`) über `requests` (reines Python) in
  `to_thread`: `persons.json`, `bands.csv`, `export.xlsx`, PDF-Report.
  Ergebnis im Audit-Log + Benachrichtigung bei Fehler.
- Aufwand: **M**.

### 16. Geplante Auto-Uploads nach Nextcloud
- **Backend:** erweitert den bestehenden 30-Minuten-Export-Job: nach
  erfolgreichem lokalen Export → `upload_nextcloud()` (nur wenn konfiguriert).
  Eigene Meta-Spalte/Setting `last_nextcloud_upload` für Health (49).
- Aufwand: **S**.

### 22. XLSX-Import (Personen)
- **Backend:** `openpyxl`-Reader in den bestehenden Import-Endpunkt
  (`/api/persons/import`): wenn Inhalt kein CSV/XML/JSON ist und erste Zelle
  der ersten Zeile eine Kopfzeile ergibt → XLSX-Pfad, der dieselbe
  `(header_map, rows, fieldnames)`-Struktur wie die anderen Parser liefert
  → dieselbe Upsert-Schleife, gleiche Regeln (`-` = leer, `uid`/
  `dlrg-manager-id` Mapping). Blattauswahl: erstes Blatt oder Sheet-Na-
  me „personenTable“.
- Aufwand: **S** (Pipeline-Erweiterung, nicht neu).

### 23. Import-Vorschau (Dry Run)
- **Backend:** `POST /api/persons/import?dry_run=1` → liefert
  `{total, valid, invalid:[{zeile, feld, fehler}], preview:[erste 20 gültige
  Zeilen]}`, speichert **nichts**.
- **Frontend:** „Vorschau“ neben „Importieren“: Tabelle mit grünen/roten
  Zeilen + Fehlerursache, dann „Übernehmen“ (echter Import).
- Aufwand: **M**.

### 24. Geplante SQLite-Backups
- **Backend:** täglicher Scheduler-Job (Uhrzeit einstellbar, Default 03:00):
  `VACUUM INTO 'export/backups/data-YYYYMMDD-HHMM.sqlite3'` (konsistent,
  ohne App-Stop). Aufbewahrung: Setting `backup.retention_days` (Default 14),
  ältere Dateien löschen. Optional: Weiterreich an Nextcloud (15/16).
  `last_backup` für Health (49); Fehler → Benachrichtigung (7) + Audit-Log.
- **Bemerkung:** `backend/export/` bleibt das Ziel (bestehendes Laufzeit-
  Verzeichnis, wird nicht versioniert) – Backup-Ordner `export/backups/`
  ergänzend, `README`-Hinweis für manuelles Aufziehen.
- Aufwand: **S**.

### 45. Tägliche DB-Integritätsprüfung
- **Backend:** im selben täglichen Job: `PRAGMA integrity_check` (via
  aiosqlite). Bei `!= ok`: Alert (7 + E-Mail falls konfiguriert) + Audit-Log
  + automatischer Wiederherstellungs-Versuch aus jüngstem Backup
  (`PRAGMA integrity_check` auf dem Backup vorher prüfen, Datei nach
  `data/data.db.restore-<ts>` umbenennen, **nicht** über die laufende DB
  kopieren – Hinweis im Report). Automatische DB-**Ersetzung** nur wenn
  Backup selbst ok; andernfalls klarer Alarm-Status.
- Aufwand: **S/M**.

**Runde 4 – Schema:** `Issue.reminder_sent_at` (falls nicht schon in Runde 3).
**Neue Deps:** `openpyxl`, `fpdf2`, `requests`.

---

## Runde 5 – Statistiken & Dashboard

Alle Stat-Endpoints unter `/api/stats/…` (admin + staff lesbar), Daten nur
aus `Issue`/`Band`/`Person`/`TrainingGroupMember` (keine zusätzlichen
Historien-Tabellen – `Issue` hält `issued_at`/`returned_at`):

### 25. Kennzahlen-Kacheln
- `GET /api/stats/summary` → `{issued_today, issued_month, currently_out,
  available, lost}`. Kachel-Komponente im Dashboard (Tailwind, keine
  neue UI-Dep).
- Aufwand: **S**.

### 26. Verlaufs-Diagramm (Tag/Woche/Monat, 7/30/90/365)
- `GET /api/stats/series?granularity=day|week|month&days=N` →
  `{dates[], issued[], returned[]}` (SQL `GROUP BY` auf Datumsteil).
- **Frontend:** Chart-Bibliothek: `recharts` (bestätigt, reines JS).
- Aufwand: **M**.

### 27. Verfügbarkeitskurve
- `GET /api/stats/availability?days=N` → Proben alle 6 h:
  `verfügbar / gesamt` (rekonstruiert aus Issue-Zeitreihen, keine neue
  Tabelle). Linienchart im Dashboard.
- Aufwand: **M**.

### 29. Top-Listen
- `GET /api/stats/top?metric=persons|bands&days=N` → meistgenutzte
  Personen/Bändchen + Tragezeiten (min/median/max pro Person aus
  `returned_at - issued_at`).
- Aufwand: **M**.

### 30. Statistik pro Trainingsgruppe & Trainer
- `GET /api/stats/groups?days=N` → pro Gruppe: Ausgaben (Mitglieder in
  Zeitalter), Teilnehmerzahl (Mitglieder), Aktivitäts-Verlauf.
- Aufwand: **M**.

### 32. Statistik-Export
- `GET /api/stats/export.csv` (alle oben genannten Daten tabellarisch) und
  `GET /api/stats/export.pdf` (wiederverwendet die `fpdf2`-Komponenten aus
  18).
- Aufwand: **S**.

### 31. Live-Anzeigemodus (TV/Wand)
- Neue Route `/live` (Vollbild, Auto-Refresh 30 s, `?token=`-Parameter für
  optionalen PIN-Schutz): große Kacheln „Verfügbar / Drinnen / Heute
  ausgegeben / Heute zurückgegeben“ + Ticker der letzten 10 Ereignisse +
  Verfügbarkeits-Sparkline.
- **Backend:** `GET /api/live` – **bestätigt PIN-frei** (öffentlich
  lesbar): nur unempfindliche Daten (Zählzahlen, letzte Ereignisse ohne
  E-Mail-Adressen, keine Personen-/Chip-Details).
- Aufwand: **M**.

**Runde 5 – Frontend-Dep:** `recharts` (bestätigt).
**Schema:** keine Änderungen.

---

## Runde 6 – Bedienung & UX

### 34. Globale Suche & Filter
- **Backend:** `GET /api/search?q=` → teiltrefferbasiert (SQL `LIKE`,
  Index-freundlich auf dieser Datengröße): Personen (Name, Vorname,
  E-Mail), Bändchen (Nummer, Nummernkreis), Ereignisse (Ausgabe/
  Rückgabe/Verlust mit Person + Bändchen). Paginiert, pro Typ gruppiert.
- **Frontend:** Suchfeld im Header (Dropdown mit Ergebnissen, Tastatur-
  navigation), verlinkt zu Detail-Ansichten.
- Aufwand: **M**.

### 36. Rückgängig-Machen (eine Stufe)
- **Backend:** „letzte Aktion“ pro Benutzer-Session in `AuditLog` nach-
  vollziehbar: `POST /api/undo` (Body: `action_id`) – prüft, dass die
  Aktion (a) der aufrufenden User zugehört, (b) < 5 min alt, (c) noch
  nicht rückgängig gemacht. Ausgabe rückgängig = `return` ohne neuen
  Issue-Eintrag (bestehende `return`-Logik), Rückgabe rückgängig =
  erneute `issue` mit Verweis. Undo selbst landet im Audit-Log.
- **Frontend:** nach erfolgreicher Ausgabe/Rückgabe: Snackbar „Ausgabe
  zurückgeben – [Rückgängig]“ (5 s).
- Aufwand: **M**.

### 37. „Falsches Bändchen“-Korrektur
- **Backend:** `POST /api/bands/{band_id}/wrong-band` (Body:
  `{correct_band_id, reason}` – `reason` **Pflicht**): tauscht das Bändchen
  der offenen Ausgabe, schreibt Audit-Log-Eintrag `action=wrong_band`
  mit Begründung.
- **Frontend:** Button in der Ausgabe-Ansicht „Falsches Bändchen?“,
  Dialog mit Pflicht-Feld „Begründung“.
- Aufwand: **S**.

### 38. Dunkeltmodus
- **Frontend:** `tailwind.config.cjs` → `darkMode: 'class'`; Theme-Toggle
  im Header (auto/system | hell | dunkel, `localStorage`). `dark:`-Vari-
  anten für die zentralen Oberflächen (Sidebar, Karten, Dialoge, Tabellen).
  Keine neue Dep.
- Aufwand: **M** (Fläche der App, aber repetitiv).

### 39. Tastaturkürzel (Tresen-Workflow)
- **Frontend:** Hook `useHotkeys` im Dashboard/Tresen: `N` = neue Ausgabe,
  `R` = Rückgabe, `V` = Verlust, `/` = Suche (34), `Esc` = Dialog
  schließen. Kein Kürzel bei offenem Textfeld. Kurz-Hilfe in Guide +
  `?`-Overlay (`?` drücken).
- Aufwand: **S**.

### 40. Onboarding-Hinweise (leere Listen)
- **Frontend:** Empty-State-Komponente (Icon, Text, CTA-Button) für:
  Nummernkreise, Bändchen, Personen, Gruppen, Notification-Zentrum,
  Audit-Log. Texte in `de.json` (`empty.*`).
- Aufwand: **S**.

### 42. In-App-Hilfe ausbauen
- **Frontend/Content:** Guide (`guide.sections` in `de.json`) um neue
  Sektionen ergänzen (Rollen, 2FA, E-Mail, Nextcloud, Webhooks, Backups,
  TV-Modus, Dunkeltmodus, Shortcuts) + `?`-Icon pro Sektion mit kontext-
  spezifischem Tooltip/Dialog (neue Komponente `HelpTip`).
- Aufwand: **M** (v. a. Textarbeit).

**Runde 6 – Schema:** keine (Undo nutzt Audit-Log).

---

## Runde 7 – Offline-Modus (35)

Größter Einzelbaustein – eigene Runde, damit alle Endpoints vorher stabil
sind.

- **Frontend:** Service Worker (`sw.js` erweitern) + IndexedDB-Queue
  (kleine eigene Helper-Funktion, keine schwere Sync-Lib):
  - Alle **Schreib-Operationen** (Ausgabe, Rückgabe, Verlust, Tausch,
    Reservierung, Personen anlegen) laufen erst in die Queue, wenn
    `navigator.onLine === false`; online sofort + Queue-Bestätigung.
  - Sync-Worker: bei `online`-Event + alle 30 s → Queue in FIFO-Order an
    die API, Konflikte (z. B. Bändchen inzwischen zurückgegeben): letzter
    Server-Stand gewinnt, Eintrag als „Konflikt“ im UI markiert.
  - Statusanzeige: „Offline – N Änderungen in Warteschlange“ (Banner).
  - Lese-Daten: `GET`-Antworten kurz im Cache (Stale-While-Revalidate) für
    Dashboard/Personenlisten.
- **Backend:** idempotente Clients: Client sendet `Idempotency-Key` (GUID)
  bei Schreib-Requests, Backend speichert verarbeitete Keys kurz
  (Tabelle `IdempotencyKey` mit TTL) → doppelte Sync-Anläufe erstellen
  keine Duplikate.
- **Schema:** `IdempotencyKey` (`key` PK, `ts`).
- Aufwand: **L** – Scope **bestätigt: nur** die Tresen-Workflows
  (Ausgabe/Rückgabe/Verlust/Tausch/Reservierung + Personen anlegen), keine
  Einstellungen/Importe.

---

## Runde 8 – Betrieb (47)

### 47. Update mit Backup & Rollback
- **Skript:** `service/armbaendchen-update.sh` erweitern:
  1. Vorher: `VACUUM INTO data/backups/pre-update-<ts>.sqlite3` (wie 24).
  2. Update (git pull + `pip install` + `npm ci && npm run build`).
  3. Smoke-Check: `curl -fsS localhost:8000/healthz` (49) muss `db: ok`
     liefern, sonst: **Rollback** (git reset auf vorheriges Tag, alte
     Artefakte wiederherstellen, Service neu starten) + Fehlermeldung.
  4. `armbaendchen.service` neu starten.
- Aufwand: **S/M** (hängt an 24 + 49).

---

## Querschnitt

### Neue Python-Dependencies (alle nur Backend, Pi-ARMv6-Prüfung)
| Pakete | Verwendung | Pi-Risiko |
|---|---|---|
| `openpyxl` | 17, 22 | keine (reines Python) |
| `fpdf2` | 18, 32 | keine (reines Python); TTF-Font nötig (DejaVu) |
| `requests` | 15, 16, 21, 8 | keine (reines Python) |
| `pyotp` | 9 | keine (reines Python) |
| `qrcode` (SVG-Factory) | 9 | keine (reines Python, ohne PIL) |
| `authlib` | 8 | keine (reines Python) |
| ~~`pywebpush`~~ | ~~6~~ | **nicht in dieser Runde** (6 auf deferen; nur falls 46/HTTPS folgt) |
| `pytest` | 48 (CI) | Test-only, landet nicht in `requirements.txt` (separat `requirements-dev.txt`) |

### Neue Frontend-Dependencies
| Paket | Verwendung |
|---|---|
| `recharts` (bestätigt) | 26, 27, 31 |

### Schema-Änderungen (alle additiv, keine Breaking Changes)
`Setting`, `AuditLog`, `Notification`, `IdempotencyKey`, `UserIdentity`,
`User.role` (Default `admin`), `User.totp_secret` (NULL),
`Issue.reminder_sent_at` (NULL). Migration = `CREATE TABLE IF NOT EXISTS` /
`ALTER TABLE … ADD COLUMN` beim Start (bestehendes Migrations-Muster in
`main.py`/`crud.py` konsistent weiterführen) + `README`-Hinweis.

### Konventionen (bleiben erhalten)
- UI-Texte ausschließlich über `client/src/i18n/de.json`.
- Alle Client-Aufrufe über die zentrale `api`-Instanz (`/api`-Proxy).
- Auth: JWT bleibt Basis; Rollen/2FA/OAuth erweitern `auth.py`, keine neuen
  Auth-Mechanismen daneben.
- DB-Zugriffe nur über die async-Schicht (`crud.py`/`aiosqlite`).
- `smoke.spec.ts` / `business-flow.spec.ts` bleiben unberührt; neue E2E-Cases
  in `feature-flow.spec.ts` (seriell) + gezielte API-Tests.

### Pro Runde (Workflow)
1. Umsetzung Backend → Frontend → Texte (`de.json`) → README.
2. `npm run build`, Smoke-Checks per `curl`.
3. `E2E_USER=admin E2E_PASS=admin123 npx playwright test --project=chromium`
   grün.
4. Commit (Deutsch, Autor aus Repo-Lokalconfig) + Push (gespeicherte
   GitHub-Credential; Git-Calls mit `GIT_CONFIG_GLOBAL=/tmp/opencode/gitconfig`,
   da `/root/.gitconfig` in der Sandbox defekt ist – `origin` bleibt
   unverändert).

---

## Entscheidungen (bestätigt am 21.12.2026)

### Runde 2 (bestätigt am 21.12.2026, ergänzt 22.12.2026)

10. **Selbstbedienung (22.12.2026):** zusätzliche Rolle `selfservice` –
    der Nutzer sieht nur die eigene Person/das eigene Bändchen (Ansicht
    „Mein Band"). Verbindung Benutzerverwaltung ↔ Personen ist **optional**
    und läuft über den **Account-Namen** (`Person.username` ==
    `User.username`, case-insensitive; Backend-Filterung der Listen-
    Endpunkte, fremde Personen/Export → 403). **OAuth-Neuanlagen** erhalten
    `selfservice`, wenn eine passende Person existiert, sonst `staff`
    (`admin` nur aus der Admin-Identen-Liste). Bestandsnutzer können
    nachträglich per einmaligem OAuth-Login verknüpft werden (Passwort-
    Login bleibt bestehen).

7. **Rollenmodell (10):** `admin` / `staff` / `readonly`; bestehender Wert
   `"user"` wird per DB-Migration (Beimstart-Additivmigration, wie bereits
   vorhanden) auf `"staff"` umgeschrieben; API akzeptiert `"user"` zusätzlich
   als Eingabe und normalisiert nach `"staff"`. `readonly` = nur `GET`,
   `staff` = Tresen-Workflows + Personen anlegen/bearbeiten + Import,
   `admin` = alles.
8. **2FA (9):** TOTP für Admins **pflicht** – umgesetzt als Setting
   `security.totp_admin_required` (DB, Admin kann es im Einstellungscenter
   aktivieren). Hinweis: Default muss `false` sein, sonst brechen die
   unveränderlichen Smoke-Tests (Passwort-Login ohne TOTP-Schritt); die
   Aktivierung ist damit eine bewusste Deploy-Entscheidung (README/Guide).
9. **OAuth/OIDC (8):** generische OIDC-Konfiguration im Einstellungscenter
   (Setting-Gruppe `oidc`) + Presets Google, Microsoft, Keycloak und
   **DLRG (Keycloak)**: Issuer `https://iam.dlrg.net/auth/realms/master`,
   Discovery `…/.well-known/openid-configuration`, Scopes
   `openid profile email`; Client-Antrag läuft über den DLRG-IAM-Support
   (EDV-Nummer, Client-Name, Redirect-URL mit TLS) – Hinweis Guide/README.
   **Admin-Zuordnung beim ersten OAuth-Login:** Setting
   `oidc.admin_idents` = Liste von Identen (E‑Mail **oder Account-Name**;
   Treffer auf `email` bzw. `preferred_username`/Benutzername,
   case-insensitive) → Role `admin`; alle anderen OAuth-Neuanlagen erhalten
   `staff`. Zusätzlich bleibt das bestehende `first_setup`-Verhalten
   (allerster Nutzer = Admin) unverändert.

1. **Chart-Bibliothek (26/27/31):** `recharts`.
2. **PDF-Bibliothek (18/32):** `fpdf2` (TTF-Font: DejaVu Sans).
3. **OAuth2-Anbieter (8):** generische OIDC-Konfiguration im
   Einstellungscenter + Presets für Google, Microsoft, Keycloak.
4. **Web Push (6):** **auf deferen** – E-Mail + In-App-Zentrum sind die
   Kanäle dieser Runde; 6 folgt erst mit 46 (HTTPS-Deployment).
5. **TV-Modus (31):** PIN-frei, öffentlich lesbares `/api/live` – nur
   unempfindliche Daten (Zählzahlen, letzte Ereignisse, keine E-Mail-
   Adressen/Personendetails).
6. **Offline-Modus (35):** Scope **nur Tresen-Workflows** (Ausgabe/
   Rückgabe/Verlust/Tausch/Reservierung + Personen anlegen), keine
   Einstellungen/Importe.

## Aufwandssumme (grob)

- Kleinst (S): 21, 16, 17, 22, 24, 45, 48, 49, 25, 32, 37, 39, 40, 47 → 14
- Mittel (M): 43, 44, 14, 10, 9, 1, 2, 3, 7, 15, 18, 23, 26, 27, 29, 30,
  31, 34, 36, 38, 42 → 21
- Groß (L): 8, 35 → 2
- Insgesamt: 37 Punkte (von 38 gewählt; 6 auf deferen).

Empfohlene Reihenfolge bleibt 1 → 8; nach Runde 1 (CI) ist jeder weitere
Schritt automatisch regressions-überwacht.
