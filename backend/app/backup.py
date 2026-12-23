"""SQLite-Backups und Integritätsprüfung (Runde 4, Punkte 24 + 45).

- **Punkt 24:** ``run_backup`` sichert die DB per ``VACUUM INTO`` nach
  ``backend/export/backups/data-YYYYMMDD-HHMM.sqlite3`` (konsistent, ohne
  App-Stop). Aufbewahrung über Setting ``backup.retention_days`` (Default 14);
  ältere Dateien werden gelöscht. Fehler → Benachrichtigung (7) + Audit-Log (44).
- **Punkt 45:** ``run_integrity_check`` führt ``PRAGMA integrity_check`` aus.
  Bei Befund: Alarm-Benachrichtigung + Audit-Log;_recovery-Versuch nutzt nur
  ein *geprüft gutes* Backup und legt es als ``data/data.db.restore-<ts>`` ab –
  die laufende DB wird **nicht** darübergezogen (Hinweis im Bericht/Benach-
  richtigung: Service stoppen, Dateien tauschen, neu starten).
"""

from __future__ import annotations

import logging
import os
import sqlite3
import time
from datetime import datetime
from typing import Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

from . import crud

logger = logging.getLogger(__name__)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
EXPORT_DIR = os.getenv("EXPORT_DIR", os.path.join(BASE_DIR, "export"))
BACKUP_DIR = os.path.join(EXPORT_DIR, "backups")
DB_PATH = os.path.join(BASE_DIR, "data", "data.db")

DEFAULT_RETENTION_DAYS = 14

# Status für den öffentlichen Health-Check (Punkt 49)
LAST_BACKUP: Optional[datetime] = None


def _retention_days(db: Session) -> int:
    value = crud.get_setting_value(db, "backup.retention_days")
    try:
        days = int(value)
        if days > 0:
            return days
    except (TypeError, ValueError):
        pass
    return DEFAULT_RETENTION_DAYS


def _cleanup_old_backups(db: Session) -> int:
    """Löscht Backup-Dateien älter als ``backup.retention_days``."""
    days = _retention_days(db)
    cutoff = time.time() - days * 86400
    removed = 0
    if not os.path.isdir(BACKUP_DIR):
        return 0
    for name in os.listdir(BACKUP_DIR):
        if not name.startswith("data-") or not name.endswith(".sqlite3"):
            continue
        path = os.path.join(BACKUP_DIR, name)
        try:
            if os.path.getmtime(path) < cutoff:
                os.remove(path)
                removed += 1
        except OSError:
            logger.exception("Backup-Datei %s konnte nicht gelöscht werden", path)
    return removed


def run_backup(db: Session) -> dict:
    """Sichert die DB per ``VACUUM INTO`` und räumt alte Backups auf.

    Raise ``RuntimeError`` bei Fehlern – Aufrufer meldet Benachrichtigung
    (Punkt 7) und Audit-Log (Punkt 44).
    """
    global LAST_BACKUP
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    path = os.path.join(BACKUP_DIR, f"data-{stamp}.sqlite3")
    try:
        # VACUUM INTO schreibt die Datei atomar; Pfad enthält keine Anführungszeichen
        db.execute(text(f"VACUUM INTO '{path}'"))
        db.commit()
    except Exception as exc:
        raise RuntimeError(f"Backup fehlgeschlagen: {exc}") from exc
    removed = _cleanup_old_backups(db)
    LAST_BACKUP = datetime.utcnow()
    size = os.path.getsize(path) if os.path.exists(path) else 0
    logger.info("Backup erstellt: %s (%d Bytes), %d alte(n) gelöscht", path, size, removed)
    return {"path": path, "size": size, "removed": removed, "retention_days": _retention_days(db)}


def _backup_is_valid(path: str) -> bool:
    """``PRAGMA integrity_check`` auf einer Backup-Datei (eigene Verbindung)."""
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            result = con.execute("PRAGMA integrity_check").fetchone()
            return bool(result) and result[0] == "ok"
        finally:
            con.close()
    except sqlite3.Error:
        return False


def latest_valid_backup() -> Optional[str]:
    """Neuestes *geprüft gutes* Backup, sonst ``None``."""
    if not os.path.isdir(BACKUP_DIR):
        return None
    candidates = [
        os.path.join(BACKUP_DIR, name)
        for name in os.listdir(BACKUP_DIR)
        if name.startswith("data-") and name.endswith(".sqlite3")
    ]
    candidates.sort(key=os.path.getmtime, reverse=True)
    for path in candidates:
        if _backup_is_valid(path):
            return path
    return None


def run_integrity_check(db: Session) -> dict:
    """``PRAGMA integrity_check`` auf der laufenden DB (Punkt 45).

    Liefert ``{"ok": bool, "result": str, ...}``. Bei Befund werden Alarm-
    Benachrichtigung + Audit-Log geschrieben und – falls ein geprüft gutes
    Backup existiert – ein Wiederherstellungs-Vorschlag abgelegt.
    """
    row = db.execute(text("PRAGMA integrity_check")).fetchone()
    result = str(row[0]) if row else "unbekannt"
    ok = result == "ok"
    info: dict = {"ok": ok, "result": result}
    if ok:
        return info

    message = f"Datenbank-Integritätsprüfung fehlgeschlagen: {result}"
    logger.error(message)
    try:
        crud.add_notification(db, "integrity", message)
        crud.add_audit_log(db, action="integrity.failed", detail={"result": result})
    except Exception:
        logger.exception("Alarm konnte nicht geschrieben werden")

    backup = latest_valid_backup()
    if backup is None:
        info["restore_candidate"] = None
        info["hint"] = "Kein geprüft gutes Backup vorhanden – sofortiges manuelles Backup einspielen!"
        return info

    # Wiederherstellungs-Vorschlag ablegen (laufende DB wird NICHT überschrieben)
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    target = DB_PATH + f".restore-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
    try:
        source = sqlite3.connect(f"file:{backup}?mode=ro", uri=True)
        dest = sqlite3.connect(target)
        try:
            source.backup(dest)
        finally:
            dest.close()
            source.close()
        info["restore_candidate"] = target
        info["hint"] = (
            f"Gutes Backup gefunden ({backup}). Wiederherstellung: Service stoppen, "
            f"{os.path.basename(target)} nach data/data.db kopieren, Service starten."
        )
    except sqlite3.Error as exc:
        info["restore_candidate"] = None
        info["hint"] = f"Backup konnte nicht gesichert werden: {exc}"
    return info
