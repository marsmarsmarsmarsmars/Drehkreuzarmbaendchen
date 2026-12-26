"""Background jobs: JSON/CSV/XLSX-Export nach 30 min Idle (Punkt 14/43/17),
tägliche Rückgabe-Erinnerung (Runde 3, Punkt 3) und tägliche Wartung
(Runde 4: SQLite-Backup Punkt 24, Integritätsprüfung Punkt 45).

The job runs in an ``asyncio`` task started from ``main.py``.  It checks the
``export_meta.last_change`` column every minute.  If the timestamp is older than
30 minutes, the export is written to ``backend/export/`` and the column is
cleared.  Nach erfolgreichem Export wird (Punkt 16) automatisch zu Nextcloud
hochgeladen, falls konfiguriert.
"""

import asyncio
import csv
import json
import logging
import os
from datetime import datetime, timedelta
from typing import List

from sqlalchemy.orm import Session

from . import backup, crud, geodata, models, nextcloud, notify, xlsxio

logger = logging.getLogger(__name__)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

EXPORT_DIR = os.getenv("EXPORT_DIR", os.path.join(BASE_DIR, "export"))
EXPORT_INTERVAL = timedelta(minutes=30)

# Status for the public /healthz endpoint (item 49).
RUNNING = False
LAST_EXPORT: datetime | None = None
LAST_NEXTCLOUD_UPLOAD: datetime | None = None


def _export_interval(db: Session) -> timedelta:
    """Export interval: settings value ``export.interval_minutes`` wins
    over the default constant (Punkt 43)."""
    minutes = crud.get_setting_value(db, "export.interval_minutes")
    if isinstance(minutes, (int, float)) and not isinstance(minutes, bool) and minutes > 0:
        return timedelta(minutes=int(minutes))
    return EXPORT_INTERVAL


async def _export_task(db: Session) -> None:
    """Write JSON, CSV and XLSX files based on current band status."""
    os.makedirs(EXPORT_DIR, exist_ok=True)
    data: List[dict] = crud.generate_export_data(db)

    # JSON
    json_path = os.path.join(EXPORT_DIR, "export.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    # CSV (semicolon separated for easier Excel import)
    csv_path = os.path.join(EXPORT_DIR, "export.csv")
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, delimiter=";")
        writer.writerow(
            [
                "band_number",
                "status",
                "issued",
                "person_name",
                "person_birthdate",
                "person_gender",
                "issued_date",
                "returned_date",
            ]
        )
        for row in data:
            writer.writerow(
                [
                    row["band_number"],
                    row["status"],
                    row["issued"],
                    row["person_name"],
                    row["person_birthdate"],
                    row["person_gender"],
                    row["issued_date"],
                    row["returned_date"],
                ]
            )

    global LAST_EXPORT
    LAST_EXPORT = datetime.utcnow()

    # XLSX-Export (Punkt 17, Runde 4) – darf den JSON/CSV-Export nie brechen
    try:
        xlsx_bytes = xlsxio.write_export_xlsx(db)
        xlsx_path = os.path.join(EXPORT_DIR, "export.xlsx")
        with open(xlsx_path, "wb") as f:
            f.write(xlsx_bytes)
    except Exception:
        logger.exception("XLSX-Export fehlgeschlagen")

    # Automatischer Nextcloud-Upload (Punkt 16, Runde 4)
    _maybe_upload_nextcloud(db)


def _maybe_upload_nextcloud(db: Session) -> None:
    """Lädt die Export-Dateien zu Nextcloud hoch, falls konfiguriert.

    Fehler führen zu einer Benachrichtigung (Punkt 7) + Audit-Log (Punkt 44),
    brechen aber den Export-Worker nie ab.
    """
    global LAST_NEXTCLOUD_UPLOAD
    try:
        if nextcloud.get_config(db) is None:
            return
        files: dict = {}
        for name in ("export.json", "export.csv", "export.xlsx"):
            path = os.path.join(EXPORT_DIR, name)
            if os.path.isfile(path):
                with open(path, "rb") as f:
                    files[name] = f.read()
        if not files:
            return
        uploaded = nextcloud.upload_files(db, files)
        nextcloud.record_success(db, uploaded)
        LAST_NEXTCLOUD_UPLOAD = datetime.utcnow()
    except Exception as exc:
        logger.warning("Nextcloud-Upload fehlgeschlagen: %s", exc)
        try:
            nextcloud.notify_failure(db, str(exc))
            crud.add_audit_log(db, action="nextcloud.upload_failed", detail={"error": str(exc)})
        except Exception:
            logger.exception("Fehler-Meldung für Nextcloud-Upload schlug fehl")


async def export_worker(db_factory) -> None:
    """Continuously monitor ``export_meta`` and trigger export when idle.

    ``db_factory`` is a callable that returns a new ``Session`` (SQLAlchemy
    ``sessionmaker``).  Using a fresh session each loop avoids stale connections.
    """
    global RUNNING
    RUNNING = True
    try:
        while True:
            await asyncio.sleep(60)  # check every minute
            db: Session = db_factory()
            try:
                meta = db.query(models.ExportMeta).filter(models.ExportMeta.id == 1).first()
                if meta and meta.last_change:
                    interval = _export_interval(db)
                    if datetime.utcnow() - meta.last_change >= interval:
                        await _export_task(db)
                        # reset timestamp so we don't export repeatedly
                        meta.last_change = None
                        db.commit()
            finally:
                db.close()
    finally:
        RUNNING = False


# ---------------------------------------------------------------------------
# Rückgabe-Erinnerung (Runde 3, Punkt 3)
# ---------------------------------------------------------------------------

async def reminder_worker(db_factory) -> None:
    """Täglicher Erinnerungs-Lauf (Punkt 3).

    Prüft einmal pro Minute, ob die eingestellte Uhrzeit (Setting
    ``reminders.time``, Default 07:00, lokale Zeit) erreicht ist und der Lauf
    heute (Setting ``reminders.last_run``) noch nicht stattgefunden hat.
    Dann werden fällige Erinnerungen erzeugt (``notify.run_reminders``).
    """

    while True:
        await asyncio.sleep(60)
        try:
            _maybe_run_daily_reminders(db_factory)
        except Exception:
            logger.exception("Erinnerungs-Worker fehlgeschlagen")


# ---------------------------------------------------------------------------
# Tägliche Wartung (Runde 4: SQLite-Backup, Punkt 24; Integrität, Punkt 45)
# ---------------------------------------------------------------------------

async def maintenance_worker(db_factory) -> None:
    """Täglicher Wartungslauf: Backup + Integritätsprüfung.

    Uhrzeit über Setting ``backup.time`` (Default 03:00, lokale Zeit);
    Läuft nur einmal pro Tag (Setting ``backup.last_run``).
    """
    while True:
        await asyncio.sleep(60)
        try:
            _maybe_run_daily_maintenance(db_factory)
        except Exception:
            logger.exception("Wartungs-Worker fehlgeschlagen")


def _maybe_run_daily_maintenance(db_factory) -> None:
    db: Session = db_factory()
    try:
        time_raw = crud.get_setting_value(db, "backup.time")
        try:
            hour_str, minute_str = str(time_raw or "03:00").split(":")
            backup_minute = int(hour_str) * 60 + int(minute_str)
        except (ValueError, AttributeError):
            backup_minute = 3 * 60
        now = datetime.now()
        if now.hour * 60 + now.minute < backup_minute:
            return
        today = now.date().isoformat()
        if crud.get_setting_value(db, "backup.last_run") == today:
            return
        # Vorab sichern, damit ein Fehler nicht zu Mehrfachläufen führt.
        crud.update_settings(db, {"backup.last_run": today})

        # Punkt 24: SQLite-Backup (VACUUM INTO) + Aufbewahrung
        try:
            info = backup.run_backup(db)
            logger.info("Tägliches Backup OK: %s", info.get("path"))
        except Exception as exc:
            logger.warning("Tägliches Backup fehlgeschlagen: %s", exc)
            try:
                crud.add_notification(db, "backup_error", f"Tägliches Backup fehlgeschlagen: {exc}")
                crud.add_audit_log(db, action="backup.failed", detail={"error": str(exc)})
            except Exception:
                logger.exception("Fehler-Meldung für Backup schlug fehl")

        # Punkt 45: Integritätsprüfung (Alarm + Wiederherstellungs-Vorschlag)
        try:
            result = backup.run_integrity_check(db)
            if not result.get("ok"):
                logger.error("Integritätsprüfung: BEFUND (%s)", result.get("result"))
        except Exception:
            logger.exception("Integritätsprüfung fehlgeschlagen")
    finally:
        db.close()


def _maybe_run_daily_reminders(db_factory) -> None:
    db: Session = db_factory()
    try:
        if not notify.setting_truthy(crud.get_setting_value(db, "reminders.enabled")):
            return
        time_raw = crud.get_setting_value(db, "reminders.time")
        try:
            hour_str, minute_str = str(time_raw or "07:00").split(":")
            reminder_minute = int(hour_str) * 60 + int(minute_str)
        except (ValueError, AttributeError):
            reminder_minute = 7 * 60
        now = datetime.now()
        if now.hour * 60 + now.minute < reminder_minute:
            return
        today = now.date().isoformat()
        if crud.get_setting_value(db, "reminders.last_run") == today:
            return
        # Vorab sichern, damit ein Fehler nicht zu Mehrfachläufen führt.
        crud.update_settings(db, {"reminders.last_run": today})
        count = notify.run_reminders(db)
        if count:
            logger.info("Rückgabe-Erinnerung: %d Einträge fällig", count)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Geo-Referenzdaten: Auto-Update (PLZ/Ort/Vorwahl, opt-in)
# ---------------------------------------------------------------------------

async def geo_worker(db_factory) -> None:
    """Aktualisiert die Fremddaten (PLZ/Ort/Vorwahl) im Interval-Intervall.

    Prüft einmal pro Minute, ob ``geo.sync_enabled`` aktiv ist und
    ``geo.last_sync`` älter als ``geo.interval_days`` Tage (Default 14)
    ist.  Dann werden beide Quellen geladen und die Tabellen ersetzt
    (siehe ``geodata.run_sync``).  Ohne Aktivierung passiert nichts –
    die Anwendung bleibt damit vollständig offlinefähig.
    """
    while True:
        await asyncio.sleep(60)
        try:
            _maybe_geo_sync(db_factory)
        except Exception:
            logger.exception("Geo-Worker fehlgeschlagen")


def _maybe_geo_sync(db_factory) -> None:
    db: Session = db_factory()
    try:
        if not notify.setting_truthy(crud.get_setting_value(db, "geo.sync_enabled")):
            return
        interval_days = geodata.DEFAULT_INTERVAL_DAYS
        raw = crud.get_setting_value(db, "geo.interval_days")
        if isinstance(raw, (int, float)) and not isinstance(raw, bool) and raw > 0:
            interval_days = int(raw)
        last_raw = crud.get_setting_value(db, "geo.last_sync")
        if last_raw:
            try:
                last_dt = datetime.fromisoformat(str(last_raw).replace("Z", ""))
            except (ValueError, TypeError):
                last_dt = None
            if last_dt is not None and datetime.utcnow() - last_dt < timedelta(days=interval_days):
                return
        result = geodata.run_sync(db)
        logger.info(
            "Geo-Sync: %d Vorwahlen, %d PLZ-Einträge",
            result.get("area_codes", 0),
            result.get("plz_orte", 0),
        )
    finally:
        db.close()

