"""Benachrichtigungen & Kommunikation (Runde 3: Punkte 1, 2, 3, 21).

Zentrale Bausteine:

* **SMTP-E-Mail-Versand** (Punkt 1) – Konfiguration über die Settings
  ``email.*``; Versand über stdlib :mod:`smtplib` in einem Daemon-Thread
  (kein neuer sync-DB-Pfad in der Request-Ebene, Pi-kompatibel).
* **E-Mail-Vorlagen** (Punkt 2) – Vorlagen liegen als Settings
  ``templates.<ereignis>`` (JSON mit ``subject``/``body``); fehlende
  Platzhalter werden fail-safe zu leeren Strings.
* **Ereignis-Hooks** (Punkt 1) – Toggle pro Ereignistyp über Settings
  ``events.<ereignis>`` (Default: aus).
* **Webhooks** (Punkt 21) – Settings ``webhooks.list`` (JSON-Liste mit
  ``name``, ``url``, ``events``, ``secret``); POST JSON mit Header
  ``X-Webhook-Signature`` (HMAC-SHA256), Timeout 10 s, ein Retry. Fehler
  erzeugen eine In-App-Benachrichtigung + Audit-Log-Eintrag.
* **Benachrichtigungszentrum** (Punkt 7) – Tabelle ``notifications``;
  Schreibpunkte: Verlust, fällige Erinnerungen, Webhook-Fehler.
* **Rückgabe-Erinnerung** (Punkt 3) – ``run_reminders()`` meldet offene
  Ausgaben, die älter als ``reminders.days`` Tage sind; Duplikate werden
  über ``issues.reminder_sent_at`` verhindert (erneute Erinnerung nach
  7 Tagen). Der tägliche Ablauf startet aus
  :func:`backend.app.scheduler.reminder_worker`.
"""

import hashlib
import hmac
import json
import logging
import queue
import smtplib
import ssl
import threading
import urllib.request
from datetime import datetime, timedelta
from email.message import EmailMessage
from typing import List, Optional

from . import crud, models

logger = logging.getLogger(__name__)

# Ereignistypen, für die es einen E-Mail-Toggle (events.<ereignis>) und
# eine E-Mail-Vorlage (templates.<ereignis>) gibt.
EVENTS = ["issue", "return", "loss", "person_created", "reminder"]

# Standard-E-Mail-Vorlagen (Punkt 2). Platzhalter: {name}, {band},
# {person}, {datum} (zusätzlich {tage} bei der Erinnerung).
DEFAULT_TEMPLATES = {
    "issue": {
        "subject": "Armband ausgegeben (Nr. {band})",
        "body": (
            "Hallo {name},\n\n"
            "dir wurde am {datum} das Armband mit der Nummer {band} ausgegeben.\n"
            "Bitte gib es nach dem Training wieder ab.\n\n"
            "Viele Grüße\nDein Verein"
        ),
    },
    "return": {
        "subject": "Armband zurückgegeben (Nr. {band})",
        "body": (
            "Hallo {name},\n\n"
            "das Armband mit der Nummer {band} wurde am {datum} zurückgenommen.\n"
            "Vielen Dank!\n\n"
            "Viele Grüße\nDein Verein"
        ),
    },
    "loss": {
        "subject": "Armband als verloren gemeldet (Nr. {band})",
        "body": (
            "Hallo {name},\n\n"
            "das Armband mit der Nummer {band} wurde am {datum} als verloren gemeldet.\n"
            "Bitte melde dich bei deiner Trainerin oder deinem Trainer.\n\n"
            "Viele Grüße\nDein Verein"
        ),
    },
    "person_created": {
        "subject": "Willkommen beim Drehkreuz-Armbändchen",
        "body": (
            "Hallo {name},\n\n"
            "du wurdest am {datum} in die Mitgliederliste aufgenommen.\n"
            "Dein Armband lässt sich am Drehkreuz ausgeben.\n\n"
            "Viele Grüße\nDein Verein"
        ),
    },
    "reminder": {
        "subject": "Bitte Armband zurückgeben (Nr. {band})",
        "body": (
            "Hallo {name},\n\n"
            "das Armband mit der Nummer {band} ist bereits seit über {tage} Tagen "
            "bei dir ausgegeben (ausgegeben am {datum}).\n"
            "Bitte gib es zurück oder melde einen Verlust.\n\n"
            "Viele Grüße\nDein Verein"
        ),
    },
}


def setting_truthy(value) -> bool:
    """Settings-Werte robust als Boolde auswerten (JSON-Bool, Zahl, String)."""
    return value is True or value == 1 or (isinstance(value, str) and value.lower() == "true")


# ---------------------------------------------------------------------------
# Vorlagen (Punkt 2)
# ---------------------------------------------------------------------------

class _SafeDict(dict):
    """Fehlende Platzhalter werden zu leeren Strings (fail-safe)."""

    def __missing__(self, key):  # noqa: D105 – dict-Hook
        return ""


def render_template(text, context: dict) -> str:
    """``str.format_map`` mit Fail-safe: unbekannte Platzhalter → ""."""
    if text is None:
        return ""
    try:
        return str(text).format_map(_SafeDict(context or {}))
    except (KeyError, IndexError, ValueError):
        # Ungültige Platzhalter-Syntax: Vorlage unverändert lassen.
        return str(text)


def get_template(db, event: str) -> dict:
    """Die aktive Vorlage (Setting ``templates.<event>`` oder Standard)."""
    default = DEFAULT_TEMPLATES.get(event, {"subject": "", "body": ""})
    raw = crud.get_setting_value(db, f"templates.{event}")
    if isinstance(raw, dict):
        subject = raw.get("subject")
        body = raw.get("body")
        return {
            "subject": subject if isinstance(subject, str) else default["subject"],
            "body": body if isinstance(body, str) else default["body"],
        }
    return dict(default)


# ---------------------------------------------------------------------------
# SMTP-Versand (Punkt 1)
# ---------------------------------------------------------------------------

def email_config(db) -> Optional[dict]:
    """SMTP-Konfiguration aus den Settings; ``None`` wenn deaktiviert/unvollständig."""
    if not setting_truthy(crud.get_setting_value(db, "email.enabled")):
        return None
    host = crud.get_setting_value(db, "email.smtp_host")
    if not host:
        return None
    port_raw = crud.get_setting_value(db, "email.smtp_port")
    try:
        port = int(port_raw) if port_raw not in (None, "") else 587
    except (TypeError, ValueError):
        port = 587
    sender = crud.get_setting_value(db, "email.from") or crud.get_setting_value(db, "email.smtp_user") or ""
    return {
        "host": str(host),
        "port": port,
        "user": crud.get_setting_value(db, "email.smtp_user") or None,
        "password": crud.get_setting_value(db, "email.smtp_password") or None,
        "sender": str(sender),
        "use_tls": setting_truthy(crud.get_setting_value(db, "email.smtp_use_tls")),
    }


def send_email_sync(cfg: dict, to_addrs: List[str], subject: str, body: str) -> None:
    """SMTP-Versand über stdlib :mod:`smtplib` (blockierend; nur im Worker-Thread rufen)."""
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = cfg.get("sender") or ""
    msg["To"] = ", ".join(to_addrs)
    msg.set_content(body)
    with smtplib.SMTP(cfg["host"], cfg["port"], timeout=15) as smtp:
        if cfg.get("use_tls"):
            smtp.starttls(context=ssl.create_default_context())
        if cfg.get("user"):
            smtp.login(cfg["user"], cfg.get("password") or "")
        smtp.send_message(msg)


def _split_recipients(text) -> List[str]:
    """Komma-/Semikolon-/Leerzeichen-getrennte Empfängerliste."""
    if not text:
        return []
    parts = [p.strip() for p in str(text).replace(";", ",").replace("|", ",").split(",")]
    if len(parts) <= 1 and text:
        parts = str(text).split()
    return [p for p in parts if p and "@" in p]


def _email_recipients(db, event: str, context: dict) -> List[str]:
    """Empfänger eines Ereignisses: Personen-Adresse, sonst Admin-Liste."""
    recipients: List[str] = []
    person_email = context.get("email")
    if person_email:
        recipients.append(str(person_email))
    if not recipients:
        recipients.extend(_split_recipients(crud.get_setting_value(db, "email.admin_recipients")))
    # Duplikate behalten (kann gewollt sein), aber leeren Sender-Kram filtern.
    return [r for r in recipients if r]


# ---------------------------------------------------------------------------
# Webhooks (Punkt 21)
# ---------------------------------------------------------------------------

def get_webhook_targets(db) -> List[dict]:
    """Konfigurierte Webhooks als Liste ``{name, url, events, secret}``.

    Primär: Setting ``webhooks.list`` (JSON-Liste). Fallback auf die
    einfachen Einzel-Keys ``webhooks.url`` / ``webhooks.events`` /
    ``webhooks.secret`` (Bestandsinstallationen).
    """
    if not setting_truthy(crud.get_setting_value(db, "webhooks.enabled")):
        return []
    targets: List[dict] = []
    raw = crud.get_setting_value(db, "webhooks.list")
    if isinstance(raw, list):
        for entry in raw:
            if not isinstance(entry, dict):
                continue
            url = str(entry.get("url") or "").strip()
            if not url:
                continue
            events_raw = entry.get("events")
            if isinstance(events_raw, str):
                events = [e.strip() for e in events_raw.split(",") if e.strip()]
            elif isinstance(events_raw, list):
                events = [str(e).strip() for e in events_raw if str(e).strip()]
            else:
                events = []
            targets.append(
                {
                    "name": str(entry.get("name") or "").strip(),
                    "url": url,
                    "events": events,
                    "secret": str(entry.get("secret") or ""),
                }
            )
        if targets:
            return targets
    # Fallback: Einzel-Webhook über die einfachen Keys
    url = crud.get_setting_value(db, "webhooks.url")
    if url:
        events_raw = crud.get_setting_value(db, "webhooks.events")
        if isinstance(events_raw, str):
            events = [e.strip() for e in events_raw.split(",") if e.strip()]
        elif isinstance(events_raw, list):
            events = [str(e).strip() for e in events_raw if str(e).strip()]
        else:
            events = []
        targets.append(
            {
                "name": "webhook",
                "url": str(url).strip(),
                "events": events,
                "secret": str(crud.get_setting_value(db, "webhooks.secret") or ""),
            }
        )
    return targets


def webhook_signature(secret: str, body: bytes) -> str:
    """HMAC-SHA256 (hex) über den rohen Request-Body (Punkt 21)."""
    return hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def post_webhook_sync(target: dict, payload: dict) -> None:
    """Webhook POST (blockierend; nur im Worker-Thread rufen). Timeout 10 s, ein Retry."""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "drehkreuz-armbaendchen/webhook",
    }
    if target.get("secret"):
        headers["X-Webhook-Signature"] = webhook_signature(target["secret"], body)
    last_error: Optional[Exception] = None
    for _attempt in range(2):  # ein Retry (Punkt 21)
        try:
            req = urllib.request.Request(target["url"], data=body, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=10) as resp:
                resp.read(2048)
                return
        except Exception as exc:  # noqa: BLE001 – Webhook-Fehler abfangen
            last_error = exc
    raise RuntimeError(f"Webhook {target.get('name') or target['url']} fehlgeschlagen: {last_error}")


# ---------------------------------------------------------------------------
# Ereignis-Queue + Worker-Thread (Punkte 1, 21)
# ---------------------------------------------------------------------------

_event_queue: "queue.Queue[dict]" = queue.Queue()


def enqueue_event(event: str, context: Optional[dict] = None) -> None:
    """Ereignis in die Queue legen (threadsicher, blockiert nie)."""
    _event_queue.put({"event": event, "context": context or {}, "ts": datetime.utcnow()})


def start_worker(session_factory) -> None:
    """Daemon-Thread starten, der Ereignissen nachgeht (Email + Webhook)."""
    thread = threading.Thread(
        target=_worker_loop,
        args=(session_factory,),
        daemon=True,
        name="notify-worker",
    )
    thread.start()


def _worker_loop(session_factory) -> None:  # pragma: no cover – Dauerthread
    while True:
        try:
            item = _event_queue.get(timeout=1.0)
        except queue.Empty:
            continue
        try:
            _process_event(session_factory, item)
        except Exception:
            logger.exception("Benachrichtigungs-Worker: Ereignis fehlgeschlagen")
        finally:
            _event_queue.task_done()


def _process_event(session_factory, item: dict) -> None:
    """Ein Ereignis verarbeiten: In-App-Benachrichtigung, E-Mail, Webhooks."""
    db = session_factory()
    try:
        event = str(item.get("event") or "")
        context = dict(item.get("context") or {})
        context.setdefault("datum", datetime.utcnow().strftime("%d.%m.%Y"))
        context.setdefault("name", "")
        context.setdefault("band", "")
        context.setdefault("person", "")
        actor = context.get("actor") or ""

        # In-App-Benachrichtigung: Verlust immer (Punkt 7), unabhängig vom
        # E-Mail-Toggle.
        if event == "loss":
            crud.add_notification(db, "loss", render_template(get_template(db, "loss")["body"], context))

        # E-Mail (Punkt 1/2): Toggle events.<ereignis>, Default aus.
        if setting_truthy(crud.get_setting_value(db, f"events.{event}")):
            cfg = email_config(db)
            recipients = _email_recipients(db, event, context)
            if cfg and recipients:
                template = get_template(db, event)
                try:
                    send_email_sync(
                        cfg,
                        recipients,
                        render_template(template["subject"], context),
                        render_template(template["body"], context),
                    )
                except Exception as exc:
                    logger.warning("E-Mail-Versand (%s) fehlgeschlagen: %r", event, exc)

        # Webhooks (Punkt 21): Fehler → Benachrichtigung + Audit-Log.
        for target in get_webhook_targets(db):
            if target["events"] and event not in target["events"]:
                continue
            payload = {
                "event": event,
                "ts": item.get("ts") or datetime.utcnow(),
                "actor": actor,
                "payload": context,
            }
            # datetime ist nicht JSON-serialisierbar → in ISO umwandeln.
            payload["ts"] = (
                payload["ts"].isoformat() + "Z"
                if isinstance(payload["ts"], datetime)
                else str(payload["ts"])
            )
            try:
                post_webhook_sync(target, payload)
            except Exception as exc:
                logger.warning("Webhook-Fehler: %r", exc)
                crud.add_notification(
                    db,
                    "webhook_error",
                    f"Webhook „{target['name'] or target['url']}“ fehlgeschlagen: {exc}",
                )
                crud.add_audit_log(
                    db,
                    action="notify.webhook_failed",
                    entity="webhook",
                    detail={"name": target["name"], "url": target["url"], "event": event},
                )
        db.commit()
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Rückgabe-Erinnerung (Punkt 3)
# ---------------------------------------------------------------------------

REMINDER_RESEND_DAYS = 7
DEFAULT_REMINDER_DAYS = 14


def run_reminders(db) -> int:
    """Offene Ausgaben older als ``reminders.days`` Tage melden.

    Legt pro fälligem Bändchen eine In-App-Benachrichtigung an, stellt die
    E-Mail-Erinnerung in die Queue (Toggle ``events.reminder``) und setzt
    ``issues.reminder_sent_at`` (verhindert Duplikate; erneute Erinnerung
    frühestens nach :data:`REMINDER_RESEND_DAYS` Tagen). Gibt die Anzahl
    gemeldeter Bändchen zurück.
    """
    days_raw = crud.get_setting_value(db, "reminders.days")
    try:
        days = int(days_raw) if days_raw not in (None, "") else DEFAULT_REMINDER_DAYS
    except (TypeError, ValueError):
        days = DEFAULT_REMINDER_DAYS
    now = datetime.utcnow()
    cutoff = now - timedelta(days=days)
    bands = (
        db.query(models.Band)
        .filter(
            models.Band.status == "ausgegeben",
            models.Band.issued_date.isnot(None),
            models.Band.issued_date < cutoff,
        )
        .all()
    )
    reminded = 0
    for band in bands:
        issue = crud.last_issue_for_band(db, band.id)
        if issue is not None and issue.reminder_sent_at is not None:
            if issue.reminder_sent_at > now - timedelta(days=REMINDER_RESEND_DAYS):
                continue
        person = band.person
        context = {
            "name": person.full_name if person is not None else (issue.person_name if issue is not None else ""),
            "band": str(band.number),
            "person": person.full_name if person is not None else "",
            "datum": (band.issued_date or now).strftime("%d.%m.%Y"),
            "tage": str(days),
            "email": person.email if person is not None else None,
            "actor": "",
        }
        template = get_template(db, "reminder")
        crud.add_notification(
            db,
            "reminder",
            render_template(template["body"], context),
        )
        enqueue_event("reminder", context)
        if issue is not None:
            crud.set_reminder_sent(db, issue.id)
        reminded += 1
    db.commit()
    return reminded
