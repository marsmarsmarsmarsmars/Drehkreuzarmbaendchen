# AGENTS.md – Arbeitsanweisungen für KI-Agenten (OpenCode)

## Projektüberblick

**Drehkreuz‑Armbändchen** verwaltet die Ausgabe (`ISSUE`) und Rückgabe (`RETURN`) von Armbändern mit Chip‑Nummer für ein Drehkreuz‑System. Plattformunabhängig (Windows/Linux, PWA für Android, später Raspberry Pi).

- **Backend:** `backend/` – Python 3.11+ mit **FastAPI**, ORM‑Ebene über SQLAlchemy (synchron, `sqlite:///…`, `check_same_thread=False`), Datenbank **SQLite**, JWT‑Login, APScheduler‑Export (JSON + CSV, 30 min nach letzter Änderung).
- **Frontend:** `client/` – React‑SPA mit **Vite**, Tailwind, `axios`; kommuniziert nur über das Vite‑Proxy (`/api` → `http://127.0.0.1:8000`).
- **Betrieb:** `service/` – Systemd‑Units + Update‑Skripte für Raspberry‑Pi‑Deployment (ARMv6), nicht für lokale Entwicklung relevant.

## Struktur (wichtig)

```
backend/
├─ app/
│  ├─ main.py        # FastAPI-App, Router/Eintrittspunkt
│  ├─ models.py      # SQLAlchemy-Modelle
│  ├─ crud.py        # Datenbankzugriffe
│  ├─ auth.py        # JWT/Login
│  ├─ scheduler.py   # Auto-Export (JSON/CSV)
│  └─ i18n.py
├─ requirements.txt
└─ export/            # Wird vom Scheduler befüllt (JSON/CSV)
client/
├─ src/
│  ├─ components/    # React-Komponenten (Login, Dashboard, IssueDialog, ReturnDialog, …)
│  ├─ services/api.ts# zentrale Axios-Instanz (baseURL "/api")
│  ├─ i18n/de.json   # deutsche UI-Texte
│  └─ App.jsx
└─ vite.config.ts     # Port 5173, Proxy "/api" → 127.0.0.1:8000
playwright.config.ts  # E2E-Setup (webServer: uvicorn + Vite, headless Chromium)
tests/e2e/            # Playwright-Smoke-Tests (Login, Dashboard, API-Health)
```

## Startbefehle

### Backend
```bash
cd backend
python -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```
→ erreichbar unter `http://localhost:8000`, API unter `/api`.

### Frontend
```bash
cd client
npm install
npm run dev
```
→ erreichbar unter `http://localhost:5173` (Vite-Proxy leitet `/api` weiter).

### Tests
```bash
npx playwright test --project=chromium   # headless, Config: playwright.config.ts im Projekt-Root
```
- Tests liegen in `tests/e2e/`; Zugangsdaten kommen zentral aus `tests/e2e/credentials.ts` (Reihenfolge: gitignorete Datei `tests/e2e/credentials.json` → ENV `E2E_USER`/`E2E_PASS` → Default `admin`/`admin123`), legt bei `first_setup=true` den Test-Admin selbst an. Konkrete Konfigurationsbeispiele (z. B. DLRG-Logo-URLs) gehören in die gitignorete Datei `docs/konfigurationsbeispiele.md`, nie ins Repo.
- `playwright.config.ts` startet Backend (uvicorn, Port 8000) und Frontend (Vite, Port 5173) automatisch als `webServer` (`reuseExistingServer:true`). Voraussetzung: `backend/.venv` existiert.
- Wiederverwendbarer Agenten-Befehl: `/testen` (`.opencode/commands/testen.md`) – führt komplette E2E-Prüfung mit automatischer Fehlerkorrektur durch.

## Zwingende Regeln

1. **Sprache:** UI‑Texte und Commit‑Nachrichten auf **Deutsch** (UI ist auf `de‑DE` lokalisiert). Neue Texte nur über `client/src/i18n/de.json` – keine hart codierten deutschen Strings in Komponenten außerhalb bestehender Muster.
2. **API:** Alle Frontend‑Aufrufe über die zentrale `axios`‑Instanz in `src/services/api.ts` (`baseURL: "/api"`). Keine neuen `fetch`/`axios`‑Instanzen, keine absoluten HTTP‑URLs im Client (Brichst du das Vite‑Proxy‑Modell, kaputt unter Pi‑Deployment).
3. **Auth:** JWT bleibt das einzige Auth‑Mittel (`auth.py`). Neue geschützte Endpoints müssen den bestehenden Authorization‑Muster aus `main.py` verwenden.
4. **Nicht anfassen:** `backend/export/` (wird zur Laufzeit vom Scheduler befüllt), SQLite‑Dateien (`*.sqlite3`), `node_modules/`, `.venv/`, `client/dist/` (Build‑Output).
5. **Kein Breaking Change ohne Nachfrage:** Änderungen an API‑Pfad‑Signaturen, JWT‑Struktur oder Datenbankschema erfordern zuerst eine Rückfrage (Migrationen/Backups).
6. **SQLite‑Zugriff:** Datenbankzugriffe nur über die bestehende CRUD‑Schicht (`crud.py`) mit SQLAlchemy‑`Session` (synchron; FastAPI‑Endpoints laufen im Threadpool) – keine neuen direkten DB‑Zugriffe in Routen.
7. **Deployment-Kompatibilität:** Code muss weiter auf Raspberry Pi (ARMv6, Raspberry OS Lite) laufen – keine nativen Pakete mit exotischen Build‑Abhängigkeiten, keine x86‑spezifischen Annahmen.

## Arbeitsfluss (Agent)

- Vor größeren Änderungen: vorhandene Muster in `crud.py` / `components/` lesen und konsistent weiterführen (Naming, Typisierung).
- Nach Backend‑Änderungen: relevante Endpoints manuell prüfen (`curl` gegen `http://localhost:8000/api/…`) oder Bestehendes aus `backend/test_first_setup.py` erweitern.
- Nach Frontend‑Änderungen: Vite‑Dev‑Server laufen lassen und Änderungen über `http://localhost:5173` verifizieren; bei UI‑Flows Playwright‑Test ergänzen.
- Git: vor dem Commit `git status` prüfen, keine Build‑Artefakte committen (`.gitignore` hält das nach, aber Kontrolle bleibt beim Agent).

## Kontext‑Quellen

- `README.md` – vollständige Funktionsbeschreibung und Pi‑Installation.
- `service/armbaendchen.service` – Systemd‑Target (nur Pi‑Relevanz).
