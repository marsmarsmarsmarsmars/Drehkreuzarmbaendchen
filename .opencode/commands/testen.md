---
description: E2E-Test der App in der Sandbox (API + WebUI), Login durchführen, Fehler finden und automatisch korrigieren
---

Prüfe, ob die App das leistet, was README.md verspricht – API und Web-Frontend. Lies zuerst `AGENTS.md` und `README.md` und halte dich strikt an die dortigen Regeln (keine Breaking Changes, kein direktes Ändern von DB/`export/`/`node_modules/`/`.venv/`, UI-Texte nur über `client/src/i18n/de.json`).

Vorbereitung:
1. Backend: sicherstellen, dass `backend/.venv` existiert (sonst `cd backend && python -m venv .venv && .venv/bin/pip install -r requirements.txt`), dann `uvicorn app.main:app --host 0.0.0.0 --port 8000` im Hintergrund starten.
2. Frontend: `cd client && npm install` (falls `node_modules` fehlt), dann `npm run dev -- --host` im Hintergrund starten.
3. Verifiziere mit `curl -s http://localhost:8000/api/first-setup` und `curl -s -o /dev/null -w "%{http_code}" http://localhost:5173`, dass beide laufen.

Tests:
4. Führe `npx playwright test --project=chromium` aus (headless; Config: `playwright.config.ts` im Projekt-Root, Tests unter `tests/`). Logge dich dabei in die Web-App ein und teste sie end-to-end durch:
   - Login (Zugangsdaten zentral via `tests/e2e/credentials.ts`: gitignorete Datei `tests/e2e/credentials.json` → ENV → Default `admin`/`admin123`; bei first_setup=true erst Admin anlegen)
   - Dashboard lädt vollständig, keine Konsolenfehler
   - Mindestens einen kompletten Geschäftsflow: Nummernkreis anlegen → Band ausgeben (ISSUE) → Band zurückgeben (RETURN) → Zustände im Dashboard/der API prüfen
   - Deutsche UI-Texte stimmen, Layout nicht kaputt (mobile Breite 390px zusätzlich prüfen)
5. Für jeden Test-Check auch die zugehörige API mit `curl` prüfen, um festzustellen, ob eine Abweichung Frontend- oder Backend-Fehler ist.

Korrektur:
6. Fehler, die du findest: korrigiere den Code automatisch nach den AGENTS-Regeln (Frontend-Fehler z. B. in `client/src/components/…` bzw. `services/api.ts`, Backend in `backend/app/…`). Neue UI-Texte nur über `de.json`. Nach jeder Korrektur den betroffenen Test erneut ausführen, bis er grün ist oder die Ursache klar nicht code-behebbar ist (z. B. fehlende Zugangsdaten).
7. Füge neue Playwright-Tests für die durchgetesteten Flows hinzu (unter `tests/e2e/`, seriell – SQLite!).

Wartest du auf nichts:
8. Erstelle abschließend einen kompakten deutschen Bericht: was getestet wurde, welche Fehler gefunden wurden, welche Dateien geändert wurden (Datei → Kurzbeschreibung), was nicht funktioniert und warum, und offene Punkte (z. B. Zugangsdaten, die ich setzen muss).
9. Committe nichts, solange ich nicht darum bitte.
