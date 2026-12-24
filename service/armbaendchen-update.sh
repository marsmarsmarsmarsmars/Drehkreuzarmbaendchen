#!/usr/bin/env bash
set -e

# ------------------------------------------------------------
# armbaendchen-update.sh – update / repair script
# ------------------------------------------------------------
# Supports normal update, forced repair ("--repair" or "--force"),
# automatic restores a missing frontend build and – since Runde 7
# (Punkt 47) – creates a DB backup (VACUUM INTO) before the update,
# runs a smoke check against /healthz afterwards and rolls back
# automatically (git reset + altes Frontend) when the check fails.
# ------------------------------------------------------------

APP_DIR="/opt/armbaendchen"
cd "$APP_DIR"
# Ensure correct ownership of the whole installation directory before any operations
sudo chown -R armbaendchen:armbaendchen "$APP_DIR"

# -------- Parse optional flags --------------------------------
REPAIR=0
for arg in "$@"; do
  case "$arg" in
    --repair|--force) REPAIR=1 ;;
  esac
done

# -------- Determine service state ----------------------------
SERVICE_NAME="armbaendchen.service"
SERVICE_WAS_RUNNING=0
if sudo systemctl is-active --quiet "$SERVICE_NAME"; then
  SERVICE_WAS_RUNNING=1
  echo "Service $SERVICE_NAME is running – stopping before update/repair."
  sudo systemctl stop "$SERVICE_NAME"
fi

# -------- Backups vor dem Update (Runde 7, Punkt 47) ----------
# DB: konsistenter Snapshot per VACUUM INTO (gleicher Mechanismus wie
# backend/app/backup.py, Punkt 24). Frontend: das aktuelle client/dist
# wird für den Rollback aufbewahrt. Aufbewahrung: die 5 jeweils neuesten
# Pre-Update-Backups (ältliche werden gelöscht – hält den Pi-Speicher klein).
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$APP_DIR/backend/export/backups"
DB_PATH="$APP_DIR/backend/data/data.db"
DB_BACKUP="$BACKUP_DIR/pre-update-$TS.sqlite3"
FRONTEND_BACKUP="$BACKUP_DIR/frontend-$TS"

if [ -f "$DB_PATH" ]; then
  sudo -u armbaendchen mkdir -p "$BACKUP_DIR"
  # Schlägt das Backup fehl (z. B. voller Speicher), wird nicht abgebrochen:
  # der Smoke-Check + Rollback schützt weiterhin vor einem kaputten Update.
  if sudo -u armbaendchen "$APP_DIR/venv/bin/python" - "$DB_PATH" "$DB_BACKUP" <<'PYEOF'
import sqlite3
import sys

src, dst = sys.argv[1], sys.argv[2]
con = sqlite3.connect(src)
try:
    # VACUUM INTO schreibt die Datei atomar; Pfade enthalten keine Anführungszeichen
    con.execute(f"VACUUM INTO '{dst}'")
    con.commit()
finally:
    con.close()
PYEOF
  then
    echo "DB-Backup erstellt: $DB_BACKUP ($(stat -c %s "$DB_BACKUP") Bytes)"
    ls -1t "$BACKUP_DIR"/pre-update-*.sqlite3 2>/dev/null | tail -n +6 | xargs -r rm -f || true
  else
    echo "WARNUNG: DB-Backup fehlgeschlagen – Update fährt fort (Smoke-Check/Rollback schützt)." >&2
  fi
fi

# Aktuellen Commit als Rollback-Ziel merken.
BEFORE_COMMIT="$(git rev-parse HEAD)"

# -------- Rollback (Runde 7, Punkt 47) -------------------------
# Setzt Repo + Frontend auf den Stand vor dem Update und startet den
# Service (sofern er vorher lief). Die DB wird nicht zurückgerollt –
# das Pre-Update-Backup liegt als Sicherheitsnetz bereit.
rollback() {
  echo "FEHLER: $1" >&2
  echo "Rollback auf Commit $BEFORE_COMMIT ..." >&2
  sudo -u armbaendchen git -C "$APP_DIR" reset --hard "$BEFORE_COMMIT" || true
  if [ -d "$FRONTEND_BACKUP" ]; then
    sudo -u armbaendchen rm -rf "$APP_DIR/client/dist"
    sudo -u armbaendchen mv "$FRONTEND_BACKUP" "$APP_DIR/client/dist"
    echo "Früheres Frontend wiederhergestellt." >&2
  fi
  if [ "$SERVICE_WAS_RUNNING" -eq 1 ]; then
    sudo systemctl start "$SERVICE_NAME" || true
  fi
  echo "Rollback abgeschlossen." >&2
  if [ -f "$DB_BACKUP" ]; then
    echo "DB-Backup vor dem Update: $DB_BACKUP" >&2
  fi
  echo "Bitte Fehler analysieren und das Update erneut versuchen." >&2
  exit 1
}

# -------- Git operations --------------------------------------
# Fetch latest tags/commits as the proper user
sudo -u armbaendchen git -C "$APP_DIR" fetch --tags origin
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse origin/main)

# Determine whether we need to reset the repository
NEED_RESET=0
if [ $REPAIR -eq 1 ]; then
  NEED_RESET=1
else
  if [ "$LOCAL" != "$REMOTE" ]; then
    NEED_RESET=1
  else
    # Even if up‑to‑date, check for missing frontend index.html
    if [ ! -f client/dist/index.html ]; then
      echo "Frontend index.html missing – triggering repair."
      NEED_RESET=1
    fi
  fi
fi

if [ $NEED_RESET -eq 1 ]; then
  echo "Resetting repository to latest commit..."
  # Ensure a clean reset (fetch already done above)
  sudo -u armbaendchen git -C "$APP_DIR" reset --hard origin/main
fi

# -------- Frontend handling – always ensure a fresh build is present
# Remove any leftover client source (keep only the built dist after download)
if [ -d client ]; then
  # Altes Frontend für den Rollback sichern (Punkt 47).
  if [ -d client/dist ]; then
    sudo -u armbaendchen mkdir -p "$BACKUP_DIR"
    sudo -u armbaendchen cp -a client/dist "$FRONTEND_BACKUP"
  fi
  sudo -u armbaendchen rm -rf client
fi

FRONTEND_URL="https://github.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen/releases/download/frontend-latest/frontend-dist.tar.gz"
TMP_ARCH="/tmp/frontend-dist.tar.gz"
# Use -f to let curl fail on HTTP errors (e.g., 404)
if sudo -u armbaendchen curl -fL -o "$TMP_ARCH" "$FRONTEND_URL"; then
  sudo -u armbaendchen mkdir -p client/dist
  sudo -u armbaendchen tar -xzf "$TMP_ARCH" -C client/dist --strip-components=1
  rm "$TMP_ARCH"
else
  echo "Warning: Could not download frontend archive – proceeding without updating frontend."
  # Punkt 47: ohne Download das gesicherte alte Frontend zurückspielen,
  # statt die App ohne Oberfläche dazulassen.
  if [ -d "$FRONTEND_BACKUP" ]; then
    echo "Stelle vorheriges Frontend aus $FRONTEND_BACKUP wieder her."
    sudo -u armbaendchen mkdir -p client
    sudo -u armbaendchen mv "$FRONTEND_BACKUP" client/dist
  fi
fi

# -------- Ensure correct ownership of the whole installation directory
sudo chown -R armbaendchen:armbaendchen "$APP_DIR"

# -------- Python dependencies & DB schema update
# Install requirements (no upgrade) inside the venv as the correct user
if ! sudo -u armbaendchen bash -c "source venv/bin/activate && pip install --no-cache-dir -r backend/requirements.txt"; then
  rollback "pip install ist fehlgeschlagen."
fi
# Apply any pending database migrations / create tables
if ! sudo -u armbaendchen "$APP_DIR/venv/bin/python" -c "from backend.app import models, main; models.Base.metadata.create_all(bind=main.engine)"; then
  rollback "DB-Schema-Update (create_all) ist fehlgeschlagen."
fi

# -------- Service starten (oder neu starten, wenn er lief) -------
# Der Smoke-Check unten setzt voraus, dass der Dienst läuft.
if [ "$SERVICE_WAS_RUNNING" -eq 1 ]; then
  echo "Service $SERVICE_NAME wurde angehalten – Neustart zum Übernehmen der Änderungen."
  if ! sudo systemctl restart "$SERVICE_NAME"; then
    rollback "Service $SERVICE_NAME konnte nicht neu gestartet werden."
  fi
else
  echo "Starte Service $SERVICE_NAME..."
  if ! sudo systemctl start "$SERVICE_NAME"; then
    rollback "Service $SERVICE_NAME konnte nicht gestartet werden."
  fi
fi

# -------- Smoke-Check (Runde 7, Punkte 47 + 49) ----------------
# Der Service muss innerhalb von 60 Sekunden antworten und im
# Health-Check ``db:"ok"`` melden – sonst Rollback.
echo "Warte auf Service $SERVICE_NAME (Smoke-Check)..."
SMOKE_OK=0
SMOKE_BODY=""
for _ in $(seq 1 60); do
  sleep 1
  SMOKE_BODY="$(curl -fsS -m 3 http://localhost:8000/healthz 2>/dev/null || true)"
  case "$SMOKE_BODY" in
    *'"db":"ok"'*) SMOKE_OK=1; break ;;
  esac
done
if [ "$SMOKE_OK" -ne 1 ]; then
  rollback "Smoke-Check fehlgeschlagen: /healthz lieferte innerhalb von 60 s nicht db:\"ok\"."
fi
echo "Smoke-Check ok: $SMOKE_BODY"

# -------- Alte Frontend-Backups aufräumen (die 3 neuesten behalten)
ls -1dt "$BACKUP_DIR"/frontend-* 2>/dev/null | tail -n +4 | xargs -r rm -rf || true

echo "Update/repair completed."
