# Drehkreuz‑Armbändchen

Dieses Projekt verwaltet die Ausgabe und Rückgabe von Armbändern mit Chip‑Nummer für ein Drehkreuz‑System. Es ist **plattformunabhängig** und läuft unter Windows, Linux und Android (PWA). Der Server ist in **Python 3.11+** mit FastAPI implementiert, die Datenbank ist SQLite und das Frontend ist ein React‑SPA gebaut mit Vite.

## Features

* Mehrbenutzer‑Login (Benutzername / Passwort) mit JWT‑Authentifizierung; Rollen **Admin / Mitarbeiter (staff) / Nur‑Lesen (readonly) / Selbstbedienung (selfservice)** – die Legacy‑Rolle „user" wird automatisch zu „staff" migriert
* Zwei‑Faktor‑Authentisierung (TOTP) mit QR‑Code‑Einrichtung; für Admins per Einstellung verpflichtbar
* Anmeldung per **OAuth 2.0 / OpenID Connect** (generisch konfigurierbar, u. a. DLRG‑IAM/Keycloak, Google, Microsoft)
* Verwaltung von Nummernkreisen (Von–Bis plus Name, Farbe, Gültig‑bis, Einlasszeiten, Notiz) und einzelnen Bändern
* Band‑Status: verfügbar, reserviert, ausgegeben, verloren
* Ausgabe (`ISSUE`) und Rücknahme (`RETURN`) mit vollständiger Protokollierung
* Reservieren und Reservierung aufheben von Bändern
* Verlust melden für ausgegebene Bänder, „Wieder auffinden“ stellt den vorherigen Zustand wieder her
* Tauschen: zwei Bändchen derselben Person können getauscht werden (Ziel‑Band muss verfügbar sein)
* Personen‑Stammdaten (Personen‑ID‑VMS, Namen, Geburtsdatum, Geschlecht, User‑Account, E‑Mail, Telefon mit Auto‑Konvertierung ins internationale Format und Plausibilitätsprüfung, **PLZ/Ort mit optionaler Fremddaten‑Prüfung**) mit Import als CSV, XML (DLRG‑„personenTable“) oder JSON (auch alte DLRG‑Spaltennamen)
* Trainingsgruppen voll funktional (anlegen, Mitglieder pflegen, umbenennen, löschen)
* Historie je Band und je Person
* Automatischer Export (JSON + CSV) 30 Minuten nach der letzten Änderung, zusätzlich manueller Export
* Deutsches UI (lokalisiert für `de‑DE`) mit echter Bedienungsanleitung im System (Menüpunkt „Anleitung“)
* Globale Suche über Personen, Bändchen und Ereignisse (Tastaturkürzel `/`), Undo der eigenen letzten Aktion (5‑Min‑Fenster), Korrektur bei „falschem Bändchen“, Dunkeltmodus, Tastaturkürzel und Empty‑States für leere Listen
* PWA für Android (als App installierbar, offline‑fähiger App‑Shell‑Cache), responsive Design – kann später mit Electron als Desktop‑App verpackt werden
* Der Server kann später auf einem Raspberry Pi laufen, jetzt lokal auf jedem Rechner.

## Projektstruktur

```
Drehkreuz‑Armbändchen/
│
├─ backend/                     # Python FastAPI Server
│   ├─ app/
│   │   ├─ main.py
│   │   ├─ models.py
│   │   ├─ crud.py
│   │   ├─ phonedata.py           # Deutsche Vorwahlen: Prüfregeln für Telefonnummern
│   │   ├─ geodata.py             # Fremde Referenzdaten: BNetzA-Vorwahlliste + GeoNames-PLZ (opt-in)
│   │   ├─ auth.py
│   │   ├─ scheduler.py
│   │   └─ i18n.py
│   ├─ requirements.txt
│   └─ export/                # Wird von Scheduler befüllt (JSON/CSV)
│
├─ client/                      # React‑Vite SPA
│   ├─ src/
│   │   ├─ i18n/de.json
│   │   ├─ components/          # Dashboard, Bands, BandTable, Dialoge (Issue, Return,
│   │   │   │                   # Reserve, Swap), Personen (People, PeopleCreate,
│   │   │   │                   # PeopleImport, PersonEdit), Groups, Settings,
│   │   │   │                   # Users, Guide
│   │   ├─ services/api.ts
│   │   └─ App.jsx, main.jsx
│   ├─ public/                  # PWA: manifest.webmanifest, Icons, sw.js
│   ├─ index.html
│   ├─ vite.config.ts
│   ├─ tailwind.config.cjs
│   ├─ postcss.config.cjs
│   └─ package.json
│
├─ install-armv6.sh             # Raspberry‑Pi‑Installer (eine Zeile)
├─ service/                     # Systemd‑Unit und Update‑Skripte (Raspberry Pi)
├─ tests/e2e/                   # Playwright‑E2E‑Tests
├─ playwright.config.ts
├─ .gitignore
└─ README.md
```

## Schnellstart (lokal)

### Voraussetzungen
* **Python 3.11+** (https://www.python.org/downloads/)
* **Node.js 20+** (https://nodejs.org/)

### Backend starten
```bash
cd backend
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```
Der Server ist dann unter `http://localhost:8000` erreichbar.

### Frontend starten
```bash
cd client
npm install
npm run dev   # Vite dev‑Server, standardmäßig http://localhost:5173
```
Das Frontend ruft die API ausschließlich über den relativen Pfad `/api` auf; der Vite‑Dev‑Server leitet ihn an `http://127.0.0.1:8000/api` weiter (siehe `client/vite.config.ts`).

# Installation auf Raspberry Pi (ARMv6, Raspberry OS Lite)

Ein einzelner Befehl installiert alles und richtet einen System‑d‑Dienst ein:

```bash
# Interactive (default)
curl -fsSL https://raw.githubusercontent.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen/main/install-armv6.sh | sudo bash -s

# Non‑interactive (skip confirmation)
curl -fsSL https://raw.githubusercontent.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen/main/install-armv6.sh | sudo bash -s -- --yes
# or set the env var:
AUTOYES=1 curl -fsSL https://raw.githubusercontent.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen/main/install-armv6.sh | sudo bash -s
# optional cleanup after install (frees space):
# sudo bash -s -- --cleanup   # or set CLEANUP=1
# or set the env var:
CLEANUP=1 curl -fsSL https://raw.githubusercontent.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen/main/install-armv6.sh | sudo bash -s
```

Der Installer prüft die Python‑Version, installiert notwendige Pakete, legt den System‑Benutzer `armbaendchen` an, klont das Repository nach `/opt/armbaendchen`, richtet ein Python‑Virtualenv ein, erstellt das Daten‑Verzeichnis und installiert den System‑d‑Dienst **armbaendchen.service**.

## Service verwalten

```bash
sudo systemctl {start|stop|restart|status} armbaendchen
```
Der Service läuft automatisch nach dem Booten.

# Update

Ein Update‑Helper ist installiert unter `/opt/armbaendchen/service/armbaendchen-update.sh`. Zum Aktualisieren führen Sie aus:

```bash
sudo /opt/armbaendchen/service/armbaendchen-update.sh
```
Der Helper pullt die neuesten Änderungen, installiert neue Python‑Abhängigkeiten, führt ggf. notwendige Datenbankschema‑Updates durch und startet den Service neu.

* Das Update‑Skript unterstützt das Flag `--repair` (bzw. `--force`): selbst bei identischem Repository‑Stand werden dann ein vollständiger Reset und eine Neuinstallation des Frontends erzwungen – ideal zur Wiederherstellung einer beschädigten oder unvollständigen Installation.
* Bei einem regulären Update prüft das Skript zusätzlich, ob `client/dist/index.html` fehlt, und führt dann ebenfalls einen Reset des Frontends aus.
* **Backup & Rollback (Runde 7, Punkt 47):** Vor jedem Update sichert das Skript die Datenbank per `VACUUM INTO` nach `backend/export/backups/pre-update-<Zeitstempel>.sqlite3` (die fünf neuesten solcher Backups bleiben erhalten) und bewahrt das bisherige Frontend-Build auf. Nach dem Update prüft ein Smoke‑Check, ob `/healthz` innerhalb von 60 Sekunden `db: ok` meldet; schlägt der Check fehl (oder `pip install`/Schema‑Update/Service‑Start), rollt das Skript automatisch auf den Commit vor dem Update zurück, stellt das alte Frontend wieder her und startet den Service.

## Weiterführende Dokumentation

* **API‑Dokumentation** – automatisch verfügbar unter `http://localhost:8000/docs`
* **Export‑Verzeichnis** – `backend/export/` enthält `export.json` und `export.csv`
* **Continuous Integration** (Punkt 48) – GitHub Actions (`.github/workflows/ci.yml`) prüft bei jedem Push auf `main` und jedem Pull Request: Backend‑Import + Unit‑Tests (pytest), Frontend‑Build sowie die E2E‑Suite (Playwright/Chromium). `.github/workflows/build-frontend.yml` baut zusätzlich das Frontend‑Archiv für die Pi‑Installation.

---

## Datenbank

Die SQLite‑Datenbank wird im Verzeichnis `data/` neben dem Backend abgelegt:
```
lokal:          backend/data/data.db
Raspberry Pi:   /opt/armbaendchen/backend/data/data.db
```
Das Verzeichnis `data/` wird vom Server automatisch angelegt und mit dem System‑Benutzer `armbaendchen` besessen, sodass die Datenbank über Neustarts und Service‑Neustarts hinweg erhalten bleibt.

**Migration:** Beim Serverstart wird das Datenbankschema automatisch geprüft und – falls nötig – um neue Spalten ergänzt (`ALTER TABLE … ADD COLUMN`, idempotent). Bestehende Installationen werden dadurch beim Update automatisch mitgenommen; es gibt kein separates Migrations‑Tool. Daten gehen dabei nicht verloren.

## Erster Admin‑Benutzer

Beim ersten Start ist die Benutzertabelle leer. Das Backend erlaubt das Anlegen des aller‑ersten Benutzers (typischerweise ein Administrator) **ohne Authentifizierung**. Das Frontend bietet einen Setup‑Screen dafür:
1. Rufen Sie die Anwendung im Browser auf (z. B. `http://<IP‑Adresse>:8000`).
2. Klicken Sie auf **„Ersten Admin anlegen“** und geben Sie Benutzername und Passwort ein.
3. Nach erfolgreicher Erstellung können Sie sich mit den neuen Zugangsdaten anmelden.

Falls Sie das Frontend nicht nutzen, können Sie den ersten Admin‑Benutzer alternativ via `curl` anlegen:
```bash
curl -X POST http://<IP>:8000/api/users \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin","role":"admin"}'
```

---

Bei Fragen oder Erweiterungswünschen einfach ein Issue öffnen oder per Mail kontaktieren.

Viel Spaß beim Entwickeln!

---

## Anwendung – Menü und Funktionen

### Menüstruktur (Desktop‑ und Mobile‑Ansicht)
* **Desktop** – ein festes seitliches Menü auf der linken Seite.
* **Mobile** – das Menü ist eingeklappt und wird per Klick (Hamburger‑Icon) geöffnet.

#### Menüpunkte
- **Armbändchen** – Übersicht über alle Bänder mit Status, Person, Datum und Aktionen.
- **Personen**
  - **anlegen** – neue Personen hinzufügen.
  - **importieren** – Personen‑Stammdaten aus einer CSV-, XML‑ oder JSON‑Datei laden (Format am Inhalt erkannt, nur Admin).
- **Trainingsgruppen** – Verwaltung von Trainingsgruppen.
- **Statistik** – Kennzahlen, Diagramme und Top-Listen (admin/staff).
- **Live-Ansicht** – öffentlicher TV/Wand-Modus ohne Anmeldung (admin/staff im Menü verlinkt).
- **Einstellungen**
  - **Nummernkreise** – Nummernkreis‑Verwaltung.
  - **Benutzerverwaltung** – Benutzer und Rollen verwalten (nur Admin).
  - **System‑Konfiguration** – E‑Mail, Ereignisse, Vorlagen, Webhooks, Nextcloud, Backup, Schwellwerte, Auto‑Export, Erinnerungen, OIDC‑Anmeldung und Sicherheit (2FA).
- **Anleitung** – Bedienungsanleitung im System (der Inhalt entspricht den nachfolgenden Abschnitten dieser README).

### Nummernkreise und Bänder
Ein Nummernkreis definiert einen Bereich von Band‑Nummern (Von–Bis) plus Zusatzinformationen:

| Feld | Beschreibung |
|------|--------------|
| **Von / Bis** | Band‑Nummernbereich (inklusive); Verwaltungsbasis für das Anlegen der Bänder. |
| **Name** | Freitext‑Bezeichnung des Kreises. |
| **Farbe** | Hex‑Farbe (`#rrggbb`) zur Kennzeichnung des Kreises. |
| **Gültig bis** | Optionales Datum. |
| **Einlasszeiten** | Optionale Liste von Uhrzeiten (`HH:MM`), mehrere möglich. |
| **Notiz** | Freier Text mit Hinweisen zum Kreis. |

* Noch fehlende Bänder des Bereichs werden über den Button **„Fehlende Bänder anlegen"** serverseitig angelegt.
* Nummernkreise, die bereits Bänder enthalten, können nicht gelöscht werden (Schutz vor Datenverlust); bestehende Kreise lassen sich über **„Bearbeiten"** ändern.

### Armbändchen‑Übersicht
| Feld | Beschreibung |
|------|--------------|
| **Nummer** | Eindeutige, unveränderliche Chip‑Nummer (nicht editierbar). |
| **Status** | `Verfügbar`, `Reserviert`, `Ausgegeben`, `Verloren` (API‑Werte: `verfügbar`, `reserviert`, `ausgegeben`, `verlust`). |
| **Person** | Zugeordnete Person (falls reserviert/ausgegeben). |
| **Datum der Ausgabe** | Zeitpunkt der Ausgabe. |
| **Datum der Rückgabe** | Zeitpunkt der Rückgabe. |

#### Aktionen pro Status
| Status | Verfügbare Aktionen |
|--------|---------------------|
| Verfügbar | Ausgeben, Reservieren, Historie |
| Reserviert | Reservierung aufheben, Historie |
| Ausgegeben | Zurücknehmen, Verloren melden, Tauschen, Historie |
| Verloren | Wieder auffinden, Historie |

* **Ausgeben (ISSUE)** – Band einer Person zuordnen (Name eingeben oder – empfohlen – Person aus der Liste wählen); Ausgabedatum und ausführender Benutzer werden gespeichert und protokolliert.
* **Zurücknehmen (RETURN)** – Person entfernen, Rückgabedatum festhalten; der Vorgang wird protokolliert (Bestätigung erforderlich).
* **Reservieren** – verfügbares Band einer Person vorgehalten (ohne Ausgabe); Status wird „Reserviert".
* **Reservierung aufheben** – Zuordnung entfernen; das Band ist wieder verfügbar.
* **Verloren melden** – nur ausgegebene Bänder können als „Verloren" markiert werden; das Band wird aus dem Betrieb genommen.
* **Wieder auffinden** – stellt den Zustand eines verloren gemeldeten Bands wieder her: ausgegeben (mit Person) oder verfügbar.
* **Tauschen** – zwei Bändchen **derselben Person** werden getauscht (z. B. 50 → 811), etwa bei defekten Bändern: Das Ziel‑Band muss verfügbar sein. Danach ist das Ziel‑Band derselben Person ausgegeben und das alte Band wieder verfügbar.
* **Historie anzeigen** – vollständige Protokoll‑Ansicht für jedes Band.

Ausgeben und Zurücknehmen sind auch von der Personenseite möglich: dort kann ein verfügbares Band direkt einer Person zugewiesen werden.

### Personen‑Verwaltung
Personen‑Stammdaten (Menü: **Personen → anlegen**):

| Feld | Beschreibung |
|------|--------------|
| **Nachname** | Verpflichtend. |
| **Vorname** | Optional. |
| **Geb.-Datum** | Optional, Datum. |
| **Geschlecht** | Freitext. |
| **Personen-ID-VMS** | Externe ID (einzigartig; dient beim Import als Update‑Schlüssel). |
| **User-Account-ID** | ID des User‑Accounts (z. B. DLRG‑Account). |
| **Username** | Benutzername des Accounts. |
| **Email** | E‑Mail‑Adresse (wird validiert; ungültige Adressen lehnt das Backend mit 400 ab). |
| **Telefon** | Optional. Wird automatisch ins internationale Format (E.164) konvertiert und geprüft: `0170 1234567` → `+491701234567`, `(02173) 77918` → `+49217377918`, `0049 …` → `+49…`. Deutsche Nummern werden gegen Mindestlänge und Mobilfunk‑Vorwahlbereiche (015x/016x/017x) geprüft (siehe `backend/app/phonedata.py`); ungültige Nummern lehnt das Backend mit 400 ab. |
| **PLZ** | Optional. Wenn gefüllt: müssen genau 5 Ziffern sein, sonst 400. Mit aktiviertem Geo‑Sync (siehe „PLZ/Ort/Vorwahl‑Prüfung“) zusätzlich: die PLZ muss in der GeoNames‑Liste existieren und zum Ort passen – sonst 400. |
| **Ort** | Optional. Mit aktiviertem Geo‑Sync wird geprüft, dass der Ort zur angegebenen PLZ gehört (sonst 400). Im Formular gibt es eine Autovervollständigung (Datalist) über `GET /api/geo/plz-suggest`. |

* **Liste** aller Personen mit Übersicht über die zugeordneten Bänder.
* **Band zuordnen** – verfügbares Band direkt von der Personenseite aus ausgeben.
* **Historie** – chronologische Ansicht aller Aktionen einer Person.
* **Entwürfe:** Formulareingaben (Person anlegen/bearbeiten, Gruppenname) überleben einen Maskenwechsel oder Reload (flüchtig, `sessionStorage`) und werden nach erfolgreichem Speichern geleert.
* Nicht‑Admin‑Benutzer sehen Personen nur; Schreibzugriff (anlegen, bearbeiten, importieren) ist Admins vorbehalten.

### Personen‑Import (Personen → importieren)
Der Import akzeptiert **CSV, XML, JSON und XLSX**; das Format wird automatisch am Dateiinhalt erkannt (keine Dateinamen‑Endung nötig). Alle Formate werden über dieselbe Feldzuordnung importiert:

* Zeilen mit bekannter **Personen‑ID‑VMS** aktualisieren die bestehende Person; übrige Zeilen werden neu angelegt.
* Der Import meldet die Anzahl angelegter und aktualisierter Personen (nur Admin).
* Der Wert `-` (auch `–`) wird in allen Formaten als *leer* gewertet; Datumsformate: `JJJJ-MM-TT` oder `TT.MM.JJJJ`.
* Pflichtfeld: `Nachname` (oder `Name`). Fehlt es komplett, wird mit Fehler abgebrochen.
* **E‑Mail‑Validierung:** Zeilen mit ungültiger E‑Mail‑Adresse werden abgelehnt (Fehlermeldung nennt die betroffene Zeile). **Telefon** wird beim Import automatisch ins internationale Format (E.164) konvertiert; Spaltennamen wie `Telefon`, `Handy` oder `Mobil` werden zugeordnet.
* **Vorschau (Dry‑Run):** Der Button „Vorschau" prüft die Datei (`POST /api/persons/import?dry_run=1`), ohne etwas zu speichern, und zeigt Gesamt/gültig/ungültig-Zeilen sowie eine Beispielvorschau der ersten 20 gültigen Zeilen.

#### XLSX
Excel‑Dateien (`.xlsx`) werden am ZIP‑Container erkannt. Eingelese wird das erste Blatt (oder ein Blatt mit dem Namen `personenTable`); Zeile 1 enthält die Kopfzeilen, deren Spaltennamen wie bei CSV zugeordnet werden (`Nachname`, `Vorname`, `Geb.-Datum`, `E‑Mail`, `DLRG-Manager-ID` …). Der XLSX‑Export der Anwendung selbst lässt sich unverändert wieder importieren (Rundgang).

#### CSV
Datei mit Kopfzeile; Trennzeichen wird automatisch erkannt (`,` oder `;`); UTF‑8 (mit/ohne BOM) und Latin‑1 werden akzeptiert.

```
DLRG-Manager-ID;Vorname;Nachname;Geb.-Datum;Geschlecht;DLRG-Account-ID;DLRG-Account;Email
12345;Max;Mustermann;01.05.1990;m;99887;max.mustermann;max@example.org
```

Weiter gebräuchliche Kopfzeilen: `Personen-ID-VMS`, `Personen-ID`, `Name` (kombiniert: letztes Wort = Nachname), `Geburtsdatum`, `Geschlecht`, `User-Account-ID`, `Username`, `Email`/`E-Mail`.

#### XML (DLRG‑„personenTable“-Export)
Struktur `<tabledata>` mit `<fields>` (Feldnamen in Reihenfolge) und `<data>` (Zeilen als `<row>`, Werte als `<column-1>` … `<column-N>`, 1‑basiert, Reihenfolge folgt der Feldliste). XML‑Namespaces werden ignoriert; mehrere Spalten, die auf dasselbe Feld mappen (z. B. `uid` und `DLRG-Manager-ID`), lösen sich so auf, dass der erste nicht‑leere Wert gewinnt.

```xml
<tabledata>
  <fields>
    <field>uid</field><field>Nachname</field><field>Vorname</field>
    <field>Geb.-Datum</field><field>Geschlecht (Text)</field>
    <field>DLRG-Manager-ID</field><field>Gliederung</field>
    <field>DLRG-Account-Id</field><field>DLRG-Account</field>
  </fields>
  <data>
    <row id="1">
      <column-1>12345</column-1><column-2>Mustermann</column-2>
      <column-3>Max</column-3><column-4>01.05.1990</column-4>
      <column-5>m</column-5><column-6>-</column-6>
      <column-7>Ortsgruppe Beispiel e.V.</column-7>
      <column-8>99887</column-8><column-9>max.mustermann</column-9>
    </row>
  </data>
</tabledata>
```

#### JSON (gleiche Struktur wie XML)
Objekt mit `fields` (Feldnamen in Reihenfolge) und `data` (Zeilen). Pro Zeile werden drei Formen akzeptiert: Objekte mit `column-N`-Schlüsseln (1‑basiert, wie im XML), Objekte direkt mit Feldnamen als Schlüssel oder einfache Wertelisten (Reihenfolge folgt `fields`). Ein optionales äußeres Objekt `{"tabledata": { … }}` wird ebenfalls erkannt.

```json
{
  "fields": ["uid", "Nachname", "Vorname", "Geb.-Datum", "Geschlecht (Text)", "DLRG-Manager-ID", "DLRG-Account-Id", "DLRG-Account"],
  "data": [
    { "column-1": "12345", "column-2": "Mustermann", "column-3": "Max", "column-4": "01.05.1990", "column-5": "m", "column-6": "-", "column-7": "99887", "column-8": "max.mustermann" }
  ]
}
```

Fehler (ungenutztes/ungültiges XML bzw. JSON, fehlende Pflichtspalte) werden mit `400` und einer deutschen Fehlermeldung zurückgemeldet.

### PLZ/Ort/Vorwahl‑Prüfung (Fremde Referenzdaten, **opt‑in**)
Die Anwendung bringt **keine** großen Datenmengen mit: Ohne Aktivierung bleibt sie vollständig offlinefähig und prüft nur strukturell (PLZ muss 5 Ziffern haben). Erst wenn ein Admin die Fremddaten aktiviert (Einstellungen → **PLZ/Ort/Vorwahl**; beim Aufruf von `install-armv6.sh wird bewusst gefragt), werden zwei Quellen geladen:

| Quelle | Inhalt | Lizenz |
|--------|--------|--------|
| **Bundesnetzagentur** – OZRNB (`NVONB.INTERNET.OZRNB.zip`) | Amtliche Liste aller deutschen Ortsnetzkennzahlen (Vorwahlen ohne führende 0), ca. 5.200 Einträge | Amtliche Veröffentlichung (Open Data) |
| **GeoNames** – `DE.zip` | Postleitzahl → Ort‑Zuordnung für Deutschland, ca. 23.300 Einträge | **CC BY 4.0** – © GeoNames, https://www.geonames.org/ |

* **Speicherort:** `backend/data/geo/` (gitignoret – Fremddaten gehören nie ins Repository).
* **Auto‑Update:** ein Hintergrund‑Worker prüft/minütlich, ob das Intervall (Standard **14 Tage**, einstellbar über `geo.interval_days`) abgelaufen ist, und lädt dann beide Quellen neu.
* **Governance:** Die Nutzung ist opt‑in (Default **aus**). Beim Installieren fragt `install-armv6.sh` bewusst nach. Ein **Quellenwechsel** (der SHA‑256‑Fingerprint einer Quelle ändert sich) wird dem Admin als In‑App‑Benachrichtigung gemeldet und im Statuspanel ausgewiesen.
* **Prüfregeln bei Personen:** PLZ non‑empty → genau 5 Ziffern (immer, 400 bei Fehler). Mit gefüllter Geo‑Tabelle zusätzlich: PLZ muss existieren und der Ort muss zur PLZ gehören (400 bei Fehler). Ein **Vorwahl‑zu‑Ort‑Missmatch** (z. B. 089er‑Nummer mit Ort Berlin) ist bewusst nur eine **Warnung** (nicht blockierend), da Ortsnetzkennzahlen und Wohnort nicht zwingend zusammenpassen müssen (Firmen‑DC, Umzüge). Mobilfunk (015x/016x/017x) wird nicht gewarnt.
* **API:** `GET /api/geo/status` (Admin), `POST /api/geo/sync` (Admin, manueller Sync), `GET /api/geo/plz-suggest?q=` (jeder eingeloggte User; Autovervollständigung PLZ→Ort).
* **Import:** CSV/XML/JSON/XLSX‑Import erkennt zusätzlich die Spalten `PLZ`/`Postleitzahl`/`ZIP` und `Ort`/`Stadt`/`City`.

### Trainingsgruppen
* Gruppe anlegen (Name), **Mitglieder** per Person‑Auswahl hinzufügen und wieder entfernen, Gruppe umbenennen und löschen.
* Sinnvoll z. B. für die Platzvergabe am Drehkreuz.

### Historie und Export
* **Historie** – je Band und je Person: alle Aktionen (Ausgabe, Rückgabe, Reservierung, Aufhebung, Verlust, Wieder auffinden, Tauschen) mit Zeitpunkt, Band, Person und Benutzer.
* **Export (JSON + CSV + XLSX)** – manuell per Export‑Buttons im Dashboard; zusätzlich erzeugt der Server automatisch 30 Minuten nach der letzten Änderung einen Export im Export‑Verzeichnis (`backend/export/`: `export.json`, `export.csv`, `export.xlsx`).
* **XLSX‑Export** (`GET /api/export.xlsx` bzw. `/api/export?format=xlsx`) –Blätter *Personen*, *Bändchen*, *Ausgaben* (Verlaufsjournal), *Nummernkreise* und *Gruppen*.
* **PDF‑Berichte** (Admin) – `GET /api/reports/daily.pdf` (Tagesbericht) und `GET /api/reports/weekly.pdf` (Wochenbericht, Kalenderwoche Mo–So); optional `?date=JJJJ-MM-TT` oder `?date=TT.MM.JJJJ`. Für `window.open`/neuen Tab wird auch `?token=<JWT>` als Query‑Auth akzeptiert. Buttons im Dashboard.

### Statistik und Live-Ansicht
* **Kennzahlen-Kacheln** (`GET /api/stats/summary`) – heute ausgegeben, Monat ausgegeben, derzeit ausgeliehen/verfügbar/verloren, Gesamt. Erscheinen kompakt im Dashboard und groß auf der Statistik-Seite.
* **Verlaufs-Diagramm** (`GET /api/stats/series?granularity=day|week|month&days=N`) – Ausgaben und Rückgaben als Balkendiagramm (recharts), Granularität umschaltbar.
* **Verfügbarkeitskurve** (`GET /api/stats/availability?days=N`) – Linienchart: Proben alle 6 Stunden, aus dem Issue-Journal rekonstruiert.
* **Top-Listen** (`GET /api/stats/top?metric=persons|bands&days=N`) – meistgenutzte Personen (inkl. Tragezeiten min/Mittel/max) oder Bändchen.
* **Trainingsgruppen-Statistik** (`GET /api/stats/groups?days=N`) – Ausgaben je Gruppe im Zeitraum.
* **Statistik-Export** – `GET /api/stats/export.csv` (CSV) und `GET /api/reports/stats.pdf` (PDF-Bericht); Buttons auf der Statistik-Seite.
* **Live-Ansicht** (`/live`, `GET /api/live`) – bildschirmfüllende TV/Wand-Ansicht mit großen Kacheln und Ereignis-Ticker, Auto-Refresh alle 30 s. Bewusst ohne Anmeldung/PIN abrufbar; enthält nur Zählwerte, keine E-Mail-Adressen oder Personendetails.

### UX‑Verbesserungen (Suche, Undo, Dark‑Mode, Tastatur)
* **Globale Suche** (`GET /api/search?q=&limit=`) – durchsucht Personen (Nachname, Vorname, E‑Mail), Bändchen (Nummer, Kreis‑Name) und das Ereignis‑Journal; Treffer sind nach Personen/Bändchen/Ereignisse gruppiert (admin+staff, Selbstbedienung → 403). Im UI oben rechts; `/` fokussiert das Feld, Pfeiltasten navigieren, Enter öffnet (Person → Bearbeiten, Bändchen → Übersicht).
* **Undo** (`POST /api/undo` mit `{action_id}`) – macht die eigene letzte Ausgabe/Rückgabe/Verlustmeldung innerhalb von 5 Minuten rückgängig; die Audit‑ID kommt in der Antwort von `POST /api/bands/{id}/issue|return|loss` (`audit_id`). In der Bändchen‑Übersicht erscheint danach 5 s eine Undo‑Schleife. Doppel‑Undo → 409.
* **Falsches Bändchen** (`POST /api/bands/{id}/wrong-band` mit `{correct_band_id, reason}`) – nimmt ein falsch ausgegebenes Bändchen zurück und gibt das korrekt gemeinte (verfügbar) an dieselbe Person; Begründung ist Pflicht, Korrektur wandert ins Audit‑Log (`band.wrong_band`). Dialog über den Button „Falsches Bändchen?“ in der Bändchen‑Übersicht.
* **Dunkeltmodus** – Schaltfläche oben rechts durchaltet Auto → Hell → Dunkel (wählt `html.dark`); Präferenz liegt in `localStorage` (`theme`).
* **Tastaturkürzel** – `?` öffnet die Kürzel‑Übersicht, `/` fokussiert die Suche, `Esc` schließt Dialoge/Overlays, `N` (neues Bändchen ausgeben), `R` (zurücknehmen), `V` (Verlust melden) – nur wenn kein Textfeld fokussiert ist.
* **Empty‑States** – leere Listen (Bändchen, Personen, Gruppen, Benachrichtigungen, Audit‑Log, Nummernkreise) zeigen eine iconische Hinweiskarte mit passendem Aktions‑Button statt einer nackten Tabelle.
* **Hilfe‑Tipps im Leitfaden** – jede Guide‑Sektion hat einen „Hilfe“-Hinweis mit Querverweis auf die passende Systemübersicht.

### Erscheinungsbild: Skins, Logo & Umgebungs‑Badge
Jede Installation konfiguriert ihr Erscheinungsbild selbst – bewusst **nicht hartcodiert**, damit Test‑ und Produktivsysteme sich eindeutig unterscheiden lassen. Admins stellen unter **Einstellungen → Erscheinungsbild** ein; die Werte gelten installationsweit, sind öffentlich lesbar (`GET /api/appearance`, damit die Anmeldeseite schon vor dem Login skinnt) und werden sofort nach dem Speichern übernommen.

* **Skin (Farbschema)** – die gesamte Farbigkeit läuft über CSS‑Variablen (`--c-moon-50…900`, `[data-skin]` in `client/src/index.css`); Komponenten und Tailwind‑Klassen ändern sich nicht. Verfügbare Skins: **Moon** (Blau, Standard) und **DLRG** (orientiert am Corporate Design der DLRG: Hausfarbe Rot `#E30613` = RGB 227/6/19, Gelb als zweite Hausfarbe im Umgebungs‑Badge). Neuen Skin ergänzen: `[data-skin]`‑Block in `index.css`, `SKIN_IDS` in `backend/app/main.py`, Select‑Option in `Settings.jsx` – Anleitung als Kommentar in `index.css`.
* **Logo/Grafik (URL oder Pfad)** – wird in Seitenleiste **und** Anmeldeseite angezeigt und ist damit in jedem Skin einbindbar. Akzeptiert `http(s)://…`, lokale Pfade (`/…`) und `data:image/…` (sonst 400). **Pro Installation trennen:** Das Logo des Produktivsystems gehört nur auf das Produktivsystem, das Testsystem eine eigene Adresse. Konkrete Beispiel-URLs (etwa vom DLRG-Logo-Generator `…/logo/v1/stammverband/svg?line1=…&line2=…`) stehen **nicht** im Repo, sondern in der lokal gitignoreten Datei `docs/konfigurationsbeispiele.md` – jede Installation trägt ihre eigenen Werte als Einstellung `ui.logo_url` ein, nie im Client-Bundle.
* **Umgebungs‑Badge** (Einstellung `ui.env_badge`) – z. B. `TESTSYSTEM`: wird prominent über der **gesamten** App angezeigt (auch auf der Anmeldeseite, ohne Anmeldung) und macht Test‑ vom Produktivsystem auf einen Blick unterscheidbar. Produktivsystem: leer lassen (kein Badge) oder z. B. `PRODUKTIVSYSTEM` eintragen.
* **API** – Schreiben nur als Admin via `PUT /api/settings` (`ui.skin`, `ui.logo_url`, `ui.env_badge`; unbekannter Skin oder unzulässige Logo‑URL → 400 mit deutschem Fehlerdetail). Lesen: `GET /api/appearance` (öffentlich, keine Secrets).

### Einstellungen, Audit‑Log & Health
* **Einstellungscenter** (Admin) – Menü „Einstellungen" bündelt alle System‑Konfiguration in Gruppen: **E‑Mail** (SMTP‑Zugang, Absender, Empfängerliste), **Ereignisse** (welche Ereignisse eine E‑Mail auslösen), **Vorlagen** (Betreff/Text je Ereignis, Deutsch, editierbar), **Webhooks**, **Nextcloud**, **Backup** (Uhrzeit, Aufbewahrung), **Schwellwerte** (Warnung bei wenig freien Bändern bzw. Nummernkreis‑Ablauf), **Auto‑Export** (Intervall), **Erinnerungen**, **OIDC‑Anmeldung**, **Sicherheit** (2FA) und **Erscheinungsbild** (Skin, Logo, Umgebungs‑Badge). Passwort‑Felder werden maskiert (`***`) zurückgegeben; leer lassen behält den bestehenden Wert.
* **Audit‑Log** (`GET /api/audit-log`, Admin) – alle sensiblen Vorgänge (Login, fehlgeschlagene Logins, Ausgabe, Rückgabe, Verlust, Tausch, Reservierung, Einstellungs‑Änderungen, Backups, …) mit Zeitstempel, Benutzer, Entität, Aktion und Details; im UI filterbar nach Entität, Aktion, Benutzer und Zeitraum (Punkte 44 + 14: Die Login‑Historie ist Teil des Audit‑Logs).
* **Health‑Check** (`GET /healthz`, Punkt 49) – Datenbank‑Status, Scheduler‑Zustand sowie Zeitstempel des letzten Exports, Backups und Nextcloud‑Uploads; der Dashboard‑Footer zeigt den aktuellen Stand.

### Benachrichtigungen, Erinnerungen & Webhooks
* **In‑App‑Benachrichtigungszentrum** (Punkt 7) – Glocke im Header mit Badge für ungelesene Einträge; Systemereignisse (z. B. Verlust, Backup‑Fehler, Integritätswarnung, Webhook‑Fehler) werden gesammelt (`GET /api/notifications`, `POST /api/notifications/read-all`).
* **SMTP‑E‑Mail‑Versand** (Punkt 1) – Einstellungen → „E‑Mail": Host, Port, TLS, Benutzer, Passwort, Absender; Empfängerliste kommagetrennt.
* **E‑Mail‑Vorlagen** (Punkt 2) – Einstellungen → „Vorlagen": Betreff und Text je Ereignis (Ausgabe, Rückgabe, Verlust, Person neu angelegt, Erinnerung) editieren; leer lassen nutzt die Standard‑Vorlage.
* **Rückgabe‑Erinnerung** (Punkt 3) – Einstellungen → „Erinnerungen": aktivieren, Schwellwert in Tagen, tägliche Uhrzeit (HH:MM, Default 07:00). Offene Ausgaben älter als X Tage werden täglich erinnert (Duplikat‑Schutz; erneute Erinnerung frühestens nach 7 Tagen); manuell auslösbar: `POST /api/reminders/run` (Admin).
* **Webhooks** (Punkt 21) – Einstellungen → „Webhooks": URL, aktive Ereignisse, optionales Secret (HMAC‑Signatur); beim Speichern wird pro aktivem Ereignis eine Test‑Nachricht zur Prüfung gesendet.

### Backups, Integrität & Nextcloud
* **Tägliches SQLite‑Backup** – der Wartungs‑Worker sichert die Datenbank zu `backend/export/backups/data-JJJJMMTT-HHMMSS.sqlite3` (per `VACUUM INTO`, konsistent, ohne App‑Stop). Uhrzeit über Einstellung `backup.time` (Default 03:00), Aufbewahrung über `backup.retention_days` (Default 14 Tage; ältere Dateien werden gelöscht). Manuell: `POST /api/backup/run` (Admin).
* **Integritätsprüfung** – `POST /api/integrity/check` (Admin) führt `PRAGMA integrity_check` aus. Bei Befund: Alarm‑Benachrichtigung + Audit‑Log; ein *geprüft gutes* Backup wird als `data/data.db.restore-<Zeitstempel>` abgelegt (die laufende DB wird **nicht** automatisch überschrieben – Hinweis in der Benachrichtigung enthält die Wiederherstellungsschritte).
* **Nextcloud/WebDAV‑Upload** – Einstellungen → Gruppe „Nextcloud": aktivieren, URL, Zielordner und API‑Token hinterlegen. Nach jedem automatischen Export werden `export.json`, `export.csv` und `export.xlsx` per WebDAV‑`PUT` hochgeladen (Zielordner wird bei Bedarf angelegt). Fehler erzeugen eine Benachrichtigung + Audit‑Log‑Eintrag; der letzte Upload ist im Dashboard‑Footer (Health) sichtbar. Manuell: `POST /api/nextcloud/upload` (Admin).
* **Health‑Check** (`/healthz`) zeigt zusätzlich `last_backup` und `last_nextcloud_upload`.

### Offline‑Modus & Schreib‑Warteschlange (Tresen‑Workflows)
Die Tresen‑Arbeitsplätze sollen auch dann weiterarbeiten können, wenn die Verbindung zum Server kurz ausfällt.

* **Offline‑Banner:** Sobald die App offline ist und Schreib‑Operationen in der Warteschlange liegen, erscheint oben der Hinweis „Offline – N Änderungen in Warteschlange". Nach Wieder Online wird automatisch synchronisiert.
* **Warteschlange (IndexedDB):** Die Tresen‑Schreib‑Operationen **Ausgabe, Rückgabe, Verlust, Tausch, Reservierung/Reservierung stornieren, „Falsches Bändchen" sowie Personen anlegen** laufen offline nicht verloren: Sie werden in eine lokale IndexedDB‑Queue (`client/src/services/offlineQueue.js`) geschrieben und beim nächsten Online‑Moment in Reihenfolge (FIFO) an die API gesendet (Sync‑Worker: `online`‑Event + 30‑Sekunden‑Intervall). Einstellungen, Importe und Benutzerverwaltung bleiben bewusst online‑Pflicht.
* **Idempotenz (Backend):** Jeder Schreib‑Request trägt einen `Idempotency-Key` (UUID). Das Backend speichert verarbeitete Schlüssel 24 h (Tabelle `idempotency_keys`, TTL‑Purge bei Zugriff); ein wiederholter Request mit gleichem Schlüssel bekommt die erste Antwort erneut – doppelte Sync-Anläufe erzeugen deshalb keine Duplikate.
* **Konflikte:** Scheitert ein sync‑Eintrag am Server (z. B. Bändchen ist inzwischen zurückgenommen), gilt „der Server‑Stand gewinnt": der Eintrag wird im Banner als Konflikt markiert und kann dort einzeln verworfen werden.
* **Lesedaten offline:** Der Service Worker hält `GET`‑API‑Antworten als Fallback bereit (network‑first), damit Dashboard/Personenlisten auch offline lesbar bleiben.

---

## Anleitung verfügbar im System
Die komplette Bedienungsanleitung steht direkt über den Menüpunkt **„Anleitung"** im Frontend bereit. Sie umfasst alle Funktionsbereiche dieser README – von der Ersteinrichtung über Nummernkreise und Tresen‑Workflows (Ausgabe, Rückgabe, Reservierung, Verlust, Tausch), Personen‑Import, Trainingsgruppen, Historie/Export, Statistik, Suche/Undo/Korrekturen, Benachrichtigungen, Offline‑Modus bis zu Rollen, 2FA und OAuth. Der Inhalt entspricht den Abschnitten „Anwendung – Menü und Funktionen" und „Sicherheit & Rollen" dieser README – beide bleiben gemeinsam aktuell.

## PWA für Android (als App installieren)
Das Frontend ist eine installierbare Progressive Web App: Manifest, Icons (192/512 px) und Service Worker liegen in `client/public/`.

1. Rufen Sie die Anwendung im **Chrome**‑Browser auf dem Smartphone auf (z. B. `http://<Server‑IP>:8000`).
2. Menü → **„App installieren"** (bzw. „Zum Home‑Screen hinzufügen").
3. Das App‑Icon erscheint auf dem Startbildschirm; die App startet vollbild ohne Browser‑Oberfläche.

Der Service Worker cacht die statischen Assets der App-Shell, damit die Oberfläche auch bei schwachem Netz sofort startet. Zusätzlich hält er `GET`-/api-Antworten (Lesedaten) als Offline-Fallback bereit: Im Netz hat dabei immer die aktuelle Server-Antwort Vorrang (network-first); ohne Verbindung werden die gecachten Lesedaten angezeigt, bis die Verbindung wieder besteht.

## Sicherheit & Rollen

### Rollen (Admin / Mitarbeiter / Nur‑Lesen / Selbstbedienung)
* **Admin:** alles – Benutzerverwaltung, Einstellungen, Audit‑Log, Nummernkreise, Gruppen, Personen löschen.
* **Mitarbeiter (`staff`):** Tresen‑Workflows (Ausgabe, Rückgabe, Reservierung, Verlust, Tausch), Personen anlegen/bearbeiten, Personen‑Import. Kein Löschen, keine Benutzerverwaltung/Einstellungen.
* **Nur‑Lesen (`readonly`):** alle `GET`‑Endpunkte, keine Schreib‑Aktionen (das Backend erzwingt `403`, die UI blendet die Aktionen aus).
* **Selbstbedienung (`selfservice`):** sieht ausschließlich die eigene Person und die eigenen Bändchen (Ansicht „Mein Band"). Die Verbindung zur Benutzerverwaltung ist **optional** und erfolgt über den **Account‑Namen**: ist in den Personen ein Eintrag mit passendem Benutzernamen (DLRG‑Account, case‑insensitive) vorhanden, gilt die Verknüpfung. Fremde Personen, das volle Band‑Verzeichnis und der Export sind für diese Rolle gesperrt (`403`).
* Bestehende Konten mit der Legacy‑Rolle „user" werden beim Serverstart automatisch zu „staff" migriert – kein Eingriff nötig.

### Zwei‑Faktor‑Authentisierung (TOTP)
1. **Einstellung → Sicherheit:** „Zwei‑Faktor‑Authentisierung (TOTP) für Admins verpflichtend" aktivieren – danach müssen sich Admins beim ersten Login eine Authenticator‑App einrichten (QR‑Code wird beim Login direkt angezeigt).
2. **Authenticator‑App:** TOTP-Secret per QR‑Code einscannen (alle gängigen Apps: FreeOTP, Aegis, Google Authenticator …).
3. **Wiederherstellung:** Ein Admin kann die 2FA eines Nutzers in der Benutzerverwaltung wieder deaktivieren („2FA deaktivieren") – z. B. bei verlorenem Gerät.
4. Ohne aktivierte Admin‑Pflicht kann 2FA jederzeit pro Nutzer aktiv sein; der Login verlangt dann einen 6‑stelligen Code (Totp‑Schritt im Login‑Dialog).

### Anmeldung per OAuth 2.0 / OpenID Connect (SSO)
Die App ist ein generischer OIDC‑Client (Authorization Code + PKCE S256). Konfiguration im **Einstellungscenter → „OIDC‑Anmeldung"** (Issuer, Client‑ID, optional Client‑Geheimnis, Scopes, Redirect‑URL). Voreinstellungen (Presets) für DLRG (Keycloak), Google und Microsoft füllen die Issuer‑Adresse vor.

**DLRG‑IAM (Keycloak) nutzen:**
1. Client beantragen: Im DLRG‑Wiki („OpenID Connect und OAuth 2.0") gibt es den Antrag über **Hilfe & Support (IAM)** – nötig sind EDV‑Nummer der Gliederung, Client‑Name, Client‑Typ („Regular Web Application") und die Redirect‑URL (TLS erforderlich in Produktion).
2. Nach Prüfung erhält die Gliederung **Client‑ID** (und ggf. Client‑Geheimnis bzw. PKCE‑Hinweis) per Mail.
3. Im Einstellungscenter eintragen: Preset „DLRG (Keycloak)" (Issuer `https://iam.dlrg.net/auth/realms/master`), Client‑ID/‑Geheimnis, Scopes `openid profile email`.
4. **Rollen bei SSO:** Neue OAuth‑Konten erhalten die Rolle **Selbstbedienung (`selfservice`)**, wenn der Account‑Name bereits als Person hinterlegt ist (Verknüpfung über `Person.username` ↔ Benutzername), andernfalls **Mitarbeiter (`staff`)**. **Admin** wird nur, wer E‑Mail oder Account‑Name in „Admin‑Identen" (Einstellungscenter → OIDC) eingetragen hat. Die Admin‑Anlage bei der Ersteinrichtung funktioniert weiterhin wie bisher.
5. **Nachträglich auf OAuth umstellen:** Ein per Passwort angelegtes Konto wird beim ersten Anmelden über den Anbieter automatisch über den **Account‑Namen** (Benutzername) verknüpft; der Passwort‑Login bleibt danach weiterhin möglich.

Die Rückkehr zum Frontend läuft über ein kurzlebiges HttpOnly‑Cookie, das einmalig gegen ein vollwertiges JWT getauscht wird; der Provider wird dabei nie im Browser selbst gespeichert.

---

Viel Spaß beim Entwickeln!
