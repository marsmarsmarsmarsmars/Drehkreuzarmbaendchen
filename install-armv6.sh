#!/usr/bin/env bash
set -e

# ----------------------------
# Argument parsing (support multiple flags)
# ----------------------------
AUTOYES=0
CLEANUP=0
for arg in "$@"; do
  case "$arg" in
    --yes) AUTOYES=1 ;;
    --cleanup) CLEANUP=1 ;;
  esac
done

# ----------------------------
# 1. Required packages (system packages, prefer Debian pre‑compiled versions)
# ----------------------------
DEPS=(git python3 python3-venv python3-pip python3-fastapi python3-uvicorn python3-pydantic python3-sqlalchemy python3-bcrypt python3-aiosqlite python3-jwt python3-multipart curl tar bc)

if [[ $AUTOYES -eq 1 ]]; then
  echo "Auto‑confirm enabled – proceeding with package installation."
else
  echo "The following packages will be installed (if not already present): ${DEPS[*]}"
  read -r -p "Continue? [y/N] " REPLY
  # Abort only on explicit 'n' or 'N'
  if [[ $REPLY =~ ^[Nn]$ ]]; then
    echo "Aborting."
    exit 1
  fi
fi

sudo apt-get update
sudo apt-get install -y --no-install-recommends "${DEPS[@]}"
sudo apt-mark manual "${DEPS[@]}"

# ----------------------------
# 2. Check Python version >= 3.11
# ----------------------------
PYVER=$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')
if (( $(echo "$PYVER < 3.11" | bc -l) )); then
  echo "Python 3.11 or newer is required (found $PYVER). Aborting."
  exit 1
fi

# ----------------------------
# 3. Create system user (if not exists)
# ----------------------------
if ! id -u armbaendchen >/dev/null 2>&1; then
  sudo useradd -r -s /usr/sbin/nologin armbaendchen
fi

# ----------------------------
# 4. Install application (shallow clone)
# ----------------------------
APP_DIR="/opt/armbaendchen"
sudo mkdir -p "$APP_DIR"
sudo chown armbaendchen:armbaendchen "$APP_DIR"
sudo -u armbaendchen git clone --depth 1 https://github.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen.git "$APP_DIR"
cd "$APP_DIR"

# Remove any existing client source (keep only built dist after download)
if [ -d client ]; then
  sudo -u armbaendchen rm -rf client
fi

# Download pre‑built frontend from GitHub release
FRONTEND_URL="https://github.com/marsmarsmarsmarsmars/Drehkreuzarmbaendchen/releases/download/frontend-latest/frontend-dist.tar.gz"
TMP_ARCH="/tmp/frontend-dist.tar.gz"
# Attempt to fetch – ignore failure on first install if release not yet published
sudo -u armbaendchen curl -L -o "$TMP_ARCH" "$FRONTEND_URL" || true
if [ -f "$TMP_ARCH" ]; then
  sudo -u armbaendchen mkdir -p client/dist
  sudo -u armbaendchen tar -xzf "$TMP_ARCH" -C client/dist --strip-components=1
  rm "$TMP_ARCH"
fi

# ----------------------------
# 5. Python virtualenv (system‑site‑packages)
# ----------------------------
sudo -u armbaendchen python3 -m venv --system-site-packages venv
# Activate virtualenv as armbaendchen and install requirements without upgrading pip
sudo -u armbaendchen /opt/armbaendchen/venv/bin/pip install --no-cache-dir -r backend/requirements.txt

# ----------------------------
# 6. Create data directory (persistent SQLite DB)
# ----------------------------
mkdir -p backend/data
sudo chown -R armbaendchen:armbaendchen backend/data

# ----------------------------
# 6b. Governance: Fremddaten nur auf ausdrücklichen Wunsch (opt-in).
#     Quellen: BNetzA-Vorwahlliste (OZRNB) + GeoNames-PLZ-Zuordnung
#     (CC BY 4.0). Ohne Aktivierung bleibt die Anwendung offlinefähig;
#     spätere Umschaltung jederzeit unter Einstellungen → PLZ/Ort/Vorwahl.
# ----------------------------
GEO_SYNC=0
if [[ $AUTOYES -eq 1 ]]; then
  echo "Auto‑confirm enabled – Fremddaten werden NICHT geladen (opt-in; später aktivierbar)."
else
  echo ""
  echo "Option: Fremde Referenzdaten laden für PLZ/Ort/Vorwahl-Prüfung?"
  echo "  - Bundesnetzagentur: Ortsnetzkennzahlen (OZRNB, amtliche Liste)"
  echo "  - GeoNames: Postleitzahlen Deutschland (Lizenz CC BY 4.0)"
  echo "Die Dateien landen in backend/data/geo/ (nicht im Git) und werden"
  echo "alle 14 Tage automatisch aktualisiert (Quellenwechsel wird gemeldet)."
  read -r -p "Fremddaten laden? [y/N] " GEO_REPLY
  if [[ $GEO_REPLY =~ ^[JjYy]$ ]]; then
    GEO_SYNC=1
  fi
fi
if [[ $GEO_SYNC -eq 1 ]]; then
  sudo -u armbaendchen /opt/armbaendchen/venv/bin/python - <<'PYEOF'
import sys
sys.path.insert(0, "/opt/armbaendchen/backend")
from app import crud
from app.main import SessionLocal
db = SessionLocal()
try:
    crud.update_settings(db, {"geo.sync_enabled": True})
finally:
    db.close()
print("Fremddaten aktiviert (geo.sync_enabled=true).")
PYEOF
fi

# ----------------------------
# 7. Install systemd service (service file lives in /opt/armbaendchen/service/)
# ----------------------------
SERVICE_FILE="/opt/armbaendchen/service/armbaendchen.service"
sudo tee "$SERVICE_FILE" > /dev/null <<'EOF'
[Unit]
Description=Armbaendchen FastAPI service
After=network.target

[Service]
User=armbaendchen
Group=armbaendchen
WorkingDirectory=/opt/armbaendchen
Environment=PATH=/opt/armbaendchen/venv/bin
ExecStart=/opt/armbaendchen/venv/bin/python -m uvicorn backend.app.main:app --host 0.0.0.0 --port 8000
Restart=on-failure
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

# Symlink service to systemd and enable it
sudo ln -sf /opt/armbaendchen/service/armbaendchen.service /etc/systemd/system/armbaendchen.service
sudo systemctl daemon-reload
sudo systemctl enable --now armbaendchen.service

# ----------------------------
# 8. Ensure update helper is executable
# ----------------------------
sudo chmod +x /opt/armbaendchen/service/armbaendchen-update.sh

echo "Installation finished. Service is running and can be managed with:"
echo "  sudo systemctl {start|stop|restart|status} armbaendchen"
echo "To update later run:"
echo "  sudo /opt/armbaendchen/service/armbaendchen-update.sh"

# ----------------------------
# Optional cleanup of compiler tools and pip caches
# ----------------------------
if [[ $CLEANUP -eq 1 ]]; then
  echo "Cleaning up compiler tools and pip cache to free space..."
  sudo apt-get purge -y build-essential gcc g++ cpp

  sudo apt-get clean
  sudo rm -rf /var/lib/apt/lists/* /root/.cache/pip /home/armbaendchen/.cache/pip
  echo "Cleanup completed."
fi
