"""Background job that creates JSON and CSV exports after 30 min idle.

The job runs in an ``asyncio`` task started from ``main.py``.  It checks the
``export_meta.last_change`` column every minute.  If the timestamp is older than
30 minutes, the export is written to ``backend/export/`` and the column is
cleared.
"""

import asyncio
import csv
import json
import os
from datetime import datetime, timedelta
from typing import List

from sqlalchemy.orm import Session

from . import crud, models

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

EXPORT_DIR = os.getenv("EXPORT_DIR", os.path.join(BASE_DIR, "export"))
EXPORT_INTERVAL = timedelta(minutes=30)

# Status for the public /healthz endpoint (item 49).
RUNNING = False
LAST_EXPORT: datetime | None = None


def _export_interval(db: Session) -> timedelta:
    """Export interval: settings value ``export.interval_minutes`` wins
    over the default constant (Punkt 43)."""
    minutes = crud.get_setting_value(db, "export.interval_minutes")
    if isinstance(minutes, (int, float)) and not isinstance(minutes, bool) and minutes > 0:
        return timedelta(minutes=int(minutes))
    return EXPORT_INTERVAL


async def _export_task(db: Session) -> None:
    """Write JSON and CSV files based on current band status."""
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