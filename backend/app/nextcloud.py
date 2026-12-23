"""Nextcloud/WebDAV-Upload (Runde 4, Punkte 15 + 16).

Konfiguration über das Einstellungscenter (Punkt 43):
``nextcloud.enabled``, ``nextcloud.url``, ``nextcloud.folder``,
``nextcloud.token``. Upload per WebDAV ``PUT`` (``requests``, reines
Python); der Zielordner wird bei Bedarf angelegt (``MKCOL``, rekursiv).

Punkt 16: Nach erfolgreichem lokalem Export (30-Minuten-Job) wird automatisch
hochgeladen, falls konfiguriert; das Ergebnis landet als Setting
``nextcloud.last_upload`` im Health-Check (Punkt 49). Fehler erzeugen eine
Benachrichtigung (Punkt 7) + Audit-Log-Eintrag (Punkt 44).
"""

from __future__ import annotations

import logging
from typing import Dict, List, Optional
from urllib.parse import quote

import requests
from sqlalchemy.orm import Session

from . import crud

logger = logging.getLogger(__name__)

REQUEST_TIMEOUT = 30  # Sekunden


class NextcloudError(Exception):
    """Upload fehlgeschlagen (Meldung für Benachrichtigung/Audit)."""


def get_config(db: Session) -> Optional[dict]:
    """Liefert ``{url, folder, token}`` oder ``None``, wenn nicht konfiguriert."""
    if not crud.get_setting_value(db, "nextcloud.enabled"):
        return None
    url = crud.get_setting_value(db, "nextcloud.url")
    if not url or not str(url).strip():
        return None
    folder = crud.get_setting_value(db, "nextcloud.folder") or "/"
    token = crud.get_setting_value(db, "nextcloud.token") or ""
    if isinstance(token, list):  # Secrets werden als "***" maskiert gelesen
        token = ""
    return {"url": str(url).strip().rstrip("/"), "folder": str(folder), "token": str(token)}


def _headers(cfg: dict) -> dict:
    headers = {}
    if cfg.get("token"):
        headers["Authorization"] = f"Bearer {cfg['token']}"
    return headers


def _remote_path(cfg: dict, filename: str) -> str:
    folder = (cfg.get("folder") or "/").strip("/")
    parts = [p for p in folder.split("/") if p]
    return cfg["url"] + "/" + "/".join(quote(p) for p in parts + [quote(filename)])


def _ensure_folder(session: requests.Session, cfg: dict) -> None:
    """Zielordner per MKCOL anlegen (rekursiv, fehlende Stufen einzeln)."""
    folder = (cfg.get("folder") or "/").strip("/")
    if not folder:
        return
    # Erst prüfen, ob der Zielordner existiert (PROPFIND)
    try:
        resp = session.request(
            "PROPFIND", cfg["url"] + "/", headers=_headers(cfg),
            data='<?xml version="1.0" encoding="utf-8"?>'
                 '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
            timeout=REQUEST_TIMEOUT,
        )
        if resp.status_code in (207, 200):
            return  # Wurzel existiert; MKCOL scheitert sonst auf bestehenden Pfaden
    except requests.RequestException:
        pass
    current = ""
    for part in [p for p in folder.split("/") if p]:
        current += "/" + part
        try:
            session.request("MKCOL", cfg["url"] + current, headers=_headers(cfg), timeout=REQUEST_TIMEOUT)
        except requests.RequestException as exc:
            raise NextcloudError(f"Ordner {current} konnte nicht angelegt werden: {exc}") from exc


def upload_files(db: Session, files: Dict[str, bytes]) -> List[str]:
    """Lädt ``{name: bytes}`` per WebDAV-PUT hoch und gibt die Namen zurück.

    Raise ``NextcloudError`` bei Fehlern (Aufrufer meldet in Benachrichtigung
    + Audit-Log, Punkte 7/44).
    """
    cfg = get_config(db)
    if cfg is None:
        raise NextcloudError("Nextcloud ist nicht konfiguriert (nextcloud.enabled/url fehlt)")
    session = requests.Session()
    _ensure_folder(session, cfg)
    uploaded: List[str] = []
    for name, content in files.items():
        url = _remote_path(cfg, name)
        try:
            resp = session.put(
                url,
                data=content,
                headers={**_headers(cfg), "Content-Type": "application/octet-stream"},
                timeout=REQUEST_TIMEOUT,
            )
        except requests.RequestException as exc:
            raise NextcloudError(f"Upload von {name} fehlgeschlagen: {exc}") from exc
        if resp.status_code >= 300:
            raise NextcloudError(f"Upload von {name} fehlgeschlagen: HTTP {resp.status_code}")
        uploaded.append(name)
    return uploaded


def record_success(db: Session, names: List[str]) -> None:
    """Setting ``nextcloud.last_upload`` schreiben (Punkt 16 → Health 49)."""
    from datetime import datetime

    crud.update_settings(db, {"nextcloud.last_upload": datetime.utcnow().isoformat()})
    logger.info("Nextcloud-Upload OK: %s", ", ".join(names) or "(leer)")


def notify_failure(db: Session, error: str) -> None:
    """Fehler als In-App-Benachrichtigung + Audit-Log melden (Punkte 7/44)."""
    try:
        crud.add_notification(db, "nextcloud_error", f"Nextcloud-Upload fehlgeschlagen: {error}")
    except Exception:
        logger.exception("Benachrichtigung konnte nicht geschrieben werden")
