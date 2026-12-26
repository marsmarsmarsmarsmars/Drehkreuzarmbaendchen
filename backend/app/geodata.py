"""Fremde Referenzdaten für PLZ/Ort/Vorwahl-Prüfung (bewusst **opt-in**).

Zwei Quellen werden nur geladen, wenn ein Admin die Nutzung aktiviert
(Setting ``geo.sync_enabled``) oder manuell synchronisiert
(``POST /api/geo/sync``):

1. **Bundesnetzagentur – OZRNB-Liste** (Offene Telekommunikations-
   Verordnung, Anlage „Ortsnetzkennzahlen“): amtliche Liste aller
   deutschen Ortsnetzkennzahlen (Vorwahlen ohne führende Landeskennzahl
   „0“).  ``;``-getrenntes CSV, UTF-8.
2. **GeoNames „DE.zip“** (https://download.geonames.org/export/zip/):
   Postleitzahl → Ort-Zuordnung für Deutschland.  TSV, UTF-8.
   Lizenz: **CC BY 4.0** – Namensnennung erforderlich
   (https://creativecommons.org/licenses/by/4.0/, © GeoNames,
   https://www.geonames.org/).

Heruntergeladene Dateien landen in ``backend/data/geo/`` – das
Verzeichnis liegt unter der gitignoreten ``backend/data/``-Ebene und
gehört daher nicht zum Repository (Governance: Fremddaten nur auf der
Pi-/Server-Platte, nie im Git).

Der **Fingerprint** (SHA-256 über den Download-Inhalt) wird als Setting
gespeichert.  Weicht er bei einem späteren Sync ab, entsteht eine
In-App-Benachrichtigung (Quellenwechsel-Warnung).

Alle Datenbankzugriffe laufen über die CRUD-Schicht (``crud.py``).
"""

import hashlib
import logging
import os
import threading
import zipfile
from datetime import datetime
from typing import List, Optional, Tuple

import requests
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from . import crud, notify

logger = logging.getLogger(__name__)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
GEO_DIR = os.path.join(BASE_DIR, "data", "geo")

# Downloads sind groß genug, dass ein hängender Request nicht ewig warten darf.
DOWNLOAD_TIMEOUT = 120  # Sekunden

# Standard-Intervall für den automatischen Sync (Tage).
DEFAULT_INTERVAL_DAYS = 14

SOURCES: List[dict] = [
    {
        "key": "ozrnb",
        "name": "Bundesnetzagentur: Ortsnetzkennzahlen (OZRNB)",
        "url": (
            "https://data.bundesnetzagentur.de/Bundesnetzagentur/DE/"
            "Fachthemen/Telekommunikation/Nummerierung/ONRufnr/"
            "NVONB.INTERNET.OZRNB.zip"
        ),
        "license": "Amtliche Veröffentlichung der Bundesnetzagentur (Open Data)",
    },
    {
        "key": "geonames",
        "name": "GeoNames: Postleitzahlen Deutschland (DE.zip)",
        "url": "https://download.geonames.org/export/zip/DE.zip",
        "license": "CC BY 4.0 – © GeoNames (https://www.geonames.org/)",
    },
]

# Verhindert parallele Syncs (manueller Trigger + Worker gleichzeitig).
_sync_lock = threading.Lock()


def _fingerprint(path: str) -> str:
    """SHA-256 über den Dateiinhalt (stabiler Quellen-Fingerprint)."""
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_source(source: dict) -> Tuple[str, str, Optional[str]]:
    """Lädt eine Quelle nach ``backend/data/geo/`` (atomar).

    Returns:
        ``(pfad, fingerprint, last_modified)`` – ``last_modified`` aus dem
        HTTP-Header (oder ``None``).
    """
    os.makedirs(GEO_DIR, exist_ok=True)
    dest = os.path.join(GEO_DIR, source["key"] + ".zip")
    tmp = dest + ".part"
    try:
        with requests.get(source["url"], timeout=DOWNLOAD_TIMEOUT, stream=True) as resp:
            resp.raise_for_status()
            with open(tmp, "wb") as f:
                for chunk in resp.iter_content(chunk_size=65536):
                    if chunk:
                        f.write(chunk)
            last_modified = resp.headers.get("Last-Modified")
        os.replace(tmp, dest)
    except Exception:
        # Teil-Download aufräumen, damit der nächste Versuch frisch startet.
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    return dest, _fingerprint(dest), last_modified


def parse_ozrnb(path: str) -> List[Tuple[str, str]]:
    """OZRNB-ZIP parsen → Liste von ``(code, name)``.

    Das ZIP enthält eine ``NVONB.INTERNET.*.OZRNB.csv``-Datei
    (``;``-getrennt, UTF-8, CRLF).  Die erste Spalte ist die
    Ortsnetzkennzahl **ohne** führende Landeskennzahl „0“.  Zeilen ohne
    mindestens zwei Felder werden verworfen (bekannte defekte Zeile in
    der amtlichen Liste); Codes ohne Ziffern ebenfalls.
    """
    rows: List[Tuple[str, str]] = []
    seen = set()
    with zipfile.ZipFile(path) as zf:
        csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
        if not csv_names:
            raise ValueError("OZRNB-ZIP enthält keine CSV-Datei")
        # Großes ZIP, mehrere Einträge möglich → größte CSV-Datei nehmen.
        csv_names.sort(key=lambda n: zf.getinfo(n).file_size, reverse=True)
        with zf.open(csv_names[0]) as fh:
            text = fh.read().decode("utf-8-sig", errors="replace")
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split(";")]
        if len(parts) < 2:
            continue  # defekte/Header-Zeile
        code, name = parts[0], parts[1]
        if not code or not code.isdigit():
            continue  # Header („Ortsnetzkennzahl“) oder Müll
        if code in seen:
            continue
        seen.add(code)
        rows.append((code, name or None))
    return rows


def parse_geonames(path: str) -> List[Tuple[str, str, Optional[str]]]:
    """GeoNames-``DE.zip`` parsen → Liste von ``(plz, ort, bundesland)``.

    Das ZIP enthält ``DE.txt`` (TSV, UTF-8): Spalte 1 = Land, 2 = PLZ,
    3 = Ortsname, 4 = Verwaltungseinheit (Bundesland).  PLZ bleibt
    **String** (führende Nullen, z. B. ``01945``); Einträge ohne gültige
    5-stellige PLZ werden verworfen.
    """
    rows: List[Tuple[str, str, Optional[str]]] = []
    with zipfile.ZipFile(path) as zf:
        names = [n for n in zf.namelist() if n.lower().endswith(".txt")]
        if not names:
            raise ValueError("GeoNames-ZIP enthält keine TXT-Datei")
        names.sort(key=lambda n: zf.getinfo(n).file_size, reverse=True)
        with zf.open(names[0]) as fh:
            text = fh.read().decode("utf-8", errors="replace")
    for line in text.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) < 4:
            continue
        plz = (parts[1] or "").strip()
        ort = (parts[2] or "").strip()
        bundesland = (parts[3] or "").strip() or None
        if not plz.isdigit() or len(plz) != 5:
            continue
        if not ort:
            continue
        rows.append((plz, ort, bundesland))
    return rows


def run_sync(db: Session) -> dict:
    """Alle Quellen laden, parsen und in die Datenbank übernehmen.

    Wird vom Auto-Update-Worker (alle ``geo.interval_days`` Tage, Default
    14) und vom manuellen ``POST /api/geo/sync`` aufgerufen.  Liefert eine
    Zusammenfassung; ein komplettes Fehlschlagen beider Quellen ergibt
    HTTP 502 (deutsch), Teilerfolge werden im Ergebnis ausgewiesen.

    Raises:
        HTTPException: 409 wenn bereits ein Sync läuft; 502 wenn keine
            Quelle geladen werden konnte.
    """
    if not _sync_lock.acquire(blocking=False):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Synchronisierung läuft bereits",
        )
    try:
        result = {
            "started_at": datetime.utcnow().isoformat() + "Z",
            "sources": [],
            "area_codes": 0,
            "plz_orte": 0,
            "errors": [],
        }
        for source in SOURCES:
            entry = {"key": source["key"], "name": source["name"], "ok": False}
            try:
                path, fingerprint, last_modified = download_source(source)
                old_fp = crud.get_setting_value(
                    db, f"geo.source.{source['key']}.fingerprint"
                )
                changed = old_fp not in (None, "", fingerprint)
                if source["key"] == "ozrnb":
                    rows = parse_ozrnb(path)
                    crud.replace_area_codes(db, rows)
                    result["area_codes"] = len(rows)
                    entry["rows"] = len(rows)
                else:
                    rows = parse_geonames(path)
                    crud.replace_plz_orte(db, rows)
                    result["plz_orte"] = len(rows)
                    entry["rows"] = len(rows)
                values = {
                    f"geo.source.{source['key']}.fingerprint": fingerprint,
                    f"geo.source.{source['key']}.last_modified": last_modified or "",
                    f"geo.source.{source['key']}.checked_at": (
                        datetime.utcnow().isoformat() + "Z"
                    ),
                }
                if changed:
                    values[f"geo.source.{source['key']}.changed_at"] = (
                        datetime.utcnow().isoformat() + "Z"
                    )
                crud.update_settings(db, values)
                if changed:
                    # Governance: Quellenwechsel ist dem Admin zu melden.
                    crud.add_notification(
                        db,
                        "geo_source_changed",
                        (
                            f"Quelle geändert: {source['name']} – der "
                            "Inhalts-Fingerprint weicht ab. Bitte den "
                            "Quellenwechsel prüfen."
                        ),
                    )
                    logger.info("Quellenwechsel erkannt: %s", source["key"])
                entry.update(
                    {
                        "ok": True,
                        "fingerprint": fingerprint,
                        "last_modified": last_modified,
                        "changed": changed,
                    }
                )
            except Exception as exc:
                logger.warning("Geo-Sync-Quelle fehlgeschlagen (%s): %s", source["key"], exc)
                entry["ok"] = False
                entry["error"] = str(exc)
                result["errors"].append({"key": source["key"], "error": str(exc)})
            result["sources"].append(entry)

        succeeded = any(s["ok"] for s in result["sources"])
        if not succeeded:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=(
                    "Geo-Synchronisierung fehlgeschlagen: keine der Quellen "
                    "konnte geladen werden (Netzwerk prüfen)"
                ),
            )
        # Zeitstempel nur bei Teilerfolg/Erfolg setzen – sonst versucht der
        # Worker in der nächsten Minute erneut (kein 14-Tage-Loch bei
        # kurzfristigem Netzfehler).
        crud.update_settings(db, {"geo.last_sync": datetime.utcnow().isoformat() + "Z"})
        crud.add_audit_log(
            db,
            action="geo.sync",
            entity="geo",
            detail={
                "area_codes": result["area_codes"],
                "plz_orte": result["plz_orte"],
                "errors": len(result["errors"]),
            },
        )
        return result
    finally:
        _sync_lock.release()


def status(db: Session) -> dict:
    """Zusammenfassung für ``GET /api/geo/status`` (Admin)."""
    enabled = bool(notify.setting_truthy(crud.get_setting_value(db, "geo.sync_enabled")))
    interval = crud.get_setting_value(db, "geo.interval_days")
    if not isinstance(interval, (int, float)) or isinstance(interval, bool) or interval <= 0:
        interval = DEFAULT_INTERVAL_DAYS
    sources = []
    for source in SOURCES:
        sources.append(
            {
                "key": source["key"],
                "name": source["name"],
                "url": source["url"],
                "license": source["license"],
                "fingerprint": crud.get_setting_value(
                    db, f"geo.source.{source['key']}.fingerprint"
                ),
                "last_modified": crud.get_setting_value(
                    db, f"geo.source.{source['key']}.last_modified"
                ),
                "changed_at": crud.get_setting_value(
                    db, f"geo.source.{source['key']}.changed_at"
                ),
            }
        )
    return {
        "enabled": enabled,
        "interval_days": int(interval),
        "last_sync": crud.get_setting_value(db, "geo.last_sync"),
        "area_codes": crud.count_area_codes(db),
        "plz_orte": crud.count_plz_orte(db),
        "sources": sources,
    }
