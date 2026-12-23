"""Statistik-Auswertungen (Runde 5, Punkte 25, 26, 27, 29, 30, 32).

Alle Auswertungen laufen ausschließlich über die bestehenden Tabellen
``Issue`` (Verlaufsjournal), ``Band``, ``Person`` und
``TrainingGroupMember`` – keine zusätzlichen Historien-Tabellen, kein
Schema-Change. ``Issue`` hält eine Zeile je Aktion (``action``:
ISSUE/RETURN/RESERVE/CANCEL_RESERVE/LOSS/RESTORE/SWAP_OUT/SWAP_IN) mit
``timestamp``; Tragezeiten werden aus aufeinanderfolgenden ISSUE→RETURN-
Paaren rekonstruiert.
"""

from __future__ import annotations

import csv
import io
import statistics
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional

from sqlalchemy.orm import Session

from . import models

# Ende eines Tages in UTC-Hilfsfunktionen ----------------------------------

def _day_start(day: date) -> datetime:
    return datetime(day.year, day.month, day.day)


def _month_start(day: date) -> datetime:
    return datetime(day.year, day.month, 1)


def _week_start(day: date) -> datetime:
    monday = day - timedelta(days=day.weekday())
    return datetime(monday.year, monday.month, monday.day)


def _iso_week_key(ts: datetime) -> str:
    y, w, _ = ts.isocalendar()
    return f"{w}-W"  # kompakter Schlüssel für die Gruppierung


# Punkt 25: Kennzahlen-Kacheln ------------------------------------------------

def summary(db: Session) -> dict:
    now = datetime.utcnow()
    today = _day_start(now.date())
    month = _month_start(now.date())
    issued_today = (
        db.query(models.Issue)
        .filter(models.Issue.action == "ISSUE", models.Issue.timestamp >= today)
        .count()
    )
    issued_month = (
        db.query(models.Issue)
        .filter(models.Issue.action == "ISSUE", models.Issue.timestamp >= month)
        .count()
    )
    currently_out = db.query(models.Band).filter(models.Band.status == "ausgegeben").count()
    available = db.query(models.Band).filter(models.Band.status == "verfügbar").count()
    lost = db.query(models.Band).filter(models.Band.status == "verlust").count()
    return {
        "issued_today": issued_today,
        "issued_month": issued_month,
        "currently_out": currently_out,
        "available": available,
        "lost": lost,
        "total": currently_out + available + lost,
    }


# Punkt 26: Verlaufs-Diagramm -------------------------------------------------

def series(db: Session, granularity: str = "day", days: int = 30) -> dict:
    """``{labels[], issued[], returned[]}`` für Tag/Woche/Monat."""
    if granularity not in ("day", "week", "month"):
        granularity = "day"
    days = max(1, min(days, 3650))
    end = datetime.utcnow()
    start = end - timedelta(days=days)

    issued_by: Dict[str, int] = defaultdict(int)
    returned_by: Dict[str, int] = defaultdict(int)
    q = (
        db.query(models.Issue.timestamp, models.Issue.action)
        .filter(models.Issue.timestamp >= start)
        .all()
    )
    for ts, action in q:
        if action == "ISSUE":
            issued_by[_bucket(ts, granularity)] += 1
        elif action == "RETURN":
            returned_by[_bucket(ts, granularity)] += 1

    # Vollständige Achse: alle Buckets zwischen start und heute, auch leere
    labels: List[str] = []
    cursor = _bucket(start, granularity)
    last = _bucket(end, granularity)
    guard = 0
    while True:
        labels.append(cursor)
        if cursor == last or guard > 2000:
            break
        cursor = _next_bucket(cursor, granularity)
        guard += 1

    return {
        "granularity": granularity,
        "labels": labels,
        "issued": [issued_by.get(label, 0) for label in labels],
        "returned": [returned_by.get(label, 0) for label in labels],
    }


def _bucket(ts: datetime, granularity: str) -> str:
    if granularity == "month":
        return f"{ts.year}-{ts.month:02d}"
    if granularity == "week":
        y, w, _ = ts.isocalendar()
        return f"{y}-W{w:02d}"
    return ts.strftime("%Y-%m-%d")


def _next_bucket(key: str, granularity: str) -> str:
    try:
        if granularity == "month":
            y, m = (int(p) for p in key.split("-"))
            d = date(y + (1 if m == 12 else 0), 1 if m == 12 else m + 1, 1)
            return f"{d.year}-{d.month:02d}"
        if granularity == "week":
            # Nächster Montag aus dem Wochen-Schlüssel
            y, w = key.split("-W")
            monday = date.fromisocalendar(int(y), int(w), 1) + timedelta(days=7)
            y2, w2, _ = monday.isocalendar()
            return f"{y2}-W{w2:02d}"
        d = date.fromisoformat(key) + timedelta(days=1)
        return d.isoformat()
    except (ValueError, TypeError):
        return key


# Punkt 27: Verfügbarkeitskurve ------------------------------------------------

def availability(db: Session, days: int = 7) -> dict:
    """Proben alle 6 h: ``{labels[], available[], total[]}``.

    Rekonstruktion aus dem Issue-Journal: zu jedem Probenzeitpunkt gilt ein
    Band als „draußen“, wenn seit der letzten ISSUE-Aktion (ohne nachfolgende
    RETURN-/LOSS-Aktion für dasselbe Band) mehr nicht zurückgemeldet wurde.
    """
    days = max(1, min(days, 365))
    end = datetime.utcnow().replace(minute=0, second=0, microsecond=0)
    # Proben: alle 6 Stunden, beginnend am ersten Probenzeitpunkt <= start
    start = end - timedelta(days=days)
    samples: List[datetime] = []
    cursor = start.replace(minute=0, second=0, microsecond=0)
    while cursor <= end:
        samples.append(cursor)
        cursor += timedelta(hours=6)

    # events: vollständiges Journal (klein genug für Rekonstruktion im Speicher)
    events: Dict[int, List[tuple]] = defaultdict(list)
    q = (
        db.query(models.Issue.band_id, models.Issue.timestamp, models.Issue.action)
        .order_by(models.Issue.timestamp)
        .all()
    )
    # Zustand „draußen“ je Band zu jedem Event-Zeitpunkt mitführen
    out_state: Dict[int, int] = defaultdict(int)  # 1 = draußen
    event_idx = 0
    sample_avail: List[int] = []
    total_bands = db.query(models.Band).count()
    for sample in samples:
        # alle Events bis zum Probenzeitpunkt verarbeiten
        while event_idx < len(q) and q[event_idx][1] <= sample:
            _band_id, _ts, action = q[event_idx]
            if action == "ISSUE":
                out_state[_band_id] = 1
            elif action in ("RETURN", "RESTORE", "CANCEL_RESERVE"):
                out_state[_band_id] = 0
            elif action == "LOSS":
                out_state[_band_id] = 2  # verloren = nicht verfügbar
            event_idx += 1
        out_now = sum(1 for v in out_state.values() if v != 0)
        sample_avail.append(max(0, total_bands - out_now))

    return {
        "labels": [s.strftime("%d.%m. %H:%M") for s in samples],
        "available": sample_avail,
        "total": [total_bands] * len(samples),
    }


# Punkt 29: Top-Listen ----------------------------------------------------------

def _wear_times(db: Session, since: datetime) -> List[float]:
    """Tragezeiten (Stunden) aus ISSUE→RETURN-Paaren je Person rekonstruiert.

    Liefert eine Liste von (person_id, stunden) – aufsteigend sortiert.
    """
    open_issue: Dict[int, datetime] = {}
    durations: Dict[int, List[float]] = defaultdict(list)
    q = (
        db.query(models.Issue.person_id, models.Issue.timestamp, models.Issue.action)
        .filter(models.Issue.timestamp >= since, models.Issue.person_id.isnot(None))
        .order_by(models.Issue.timestamp)
        .all()
    )
    for person_id, ts, action in q:
        if action == "ISSUE":
            open_issue.setdefault(person_id, ts)
        elif action == "RETURN":
            start = open_issue.pop(person_id, None)
            if start is not None:
                hours = (ts - start).total_seconds() / 3600.0
                if hours >= 0:
                    durations[person_id].append(hours)
    result = []
    for person_id, hours in durations.items():
        result.append((person_id, sum(hours), len(hours), hours))
    # nach Gesamtzeit sortieren
    result.sort(key=lambda r: r[1], reverse=True)
    return result


def top(db: Session, metric: str = "persons", days: int = 30, limit: int = 10) -> dict:
    days = max(1, min(days, 3650))
    since = datetime.utcnow() - timedelta(days=days)
    if metric == "bands":
        rows = (
            db.query(models.Band.number, models.Issue.timestamp, models.Issue.action)
            .join(models.Issue, models.Issue.band_id == models.Band.id)
            .filter(models.Issue.timestamp >= since, models.Issue.action == "ISSUE")
            .all()
        )
        counts: Dict[int, int] = defaultdict(int)
        for number, _ts, _action in rows:
            counts[number] += 1
        items = [
            {"nummer": number, "nutzungen": count}
            for number, count in sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[:limit]
        ]
        return {"metric": metric, "days": days, "items": items}

    # Personen: Nutzungszählung + Tragezeiten
    counts: Dict[Optional[int], int] = defaultdict(int)
    q = (
        db.query(models.Issue.person_id, models.Issue.person_name, models.Issue.action)
        .filter(models.Issue.timestamp >= since, models.Issue.action == "ISSUE")
        .all()
    )
    for person_id, person_name, _action in q:
        counts[person_id if person_id is not None else f"name:{person_name}"] += 1
    wear = {r[0]: r for r in _wear_times(db, since)}
    items = []
    for key, count in sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[:limit]:
        person = db.query(models.Person).filter(models.Person.id == key).first() if isinstance(key, int) else None
        entry: dict = {
            "person_id": key if isinstance(key, int) else None,
            "name": person.full_name if person else str(key).removeprefix("name:"),
            "nutzungen": count,
        }
        if isinstance(key, int) and key in wear:
            _pid, total_hours, n, hours = wear[key]
            entry["tragzeit_gesamt_stunden"] = round(total_hours, 1)
            entry["tragzeit_mittel_stunden"] = round(statistics.mean(hours), 1) if hours else 0
            entry["tragzeit_min_stunden"] = round(min(hours), 1) if hours else 0
            entry["tragzeit_max_stunden"] = round(max(hours), 1) if hours else 0
        items.append(entry)
    return {"metric": metric, "days": days, "items": items}


# Punkt 30: Statistik pro Trainingsgruppe ----------------------------------------

def group_stats(db: Session, days: int = 30) -> List[dict]:
    days = max(1, min(days, 3650))
    since = datetime.utcnow() - timedelta(days=days)
    groups = db.query(models.TrainingGroup).order_by(models.TrainingGroup.name).all()
    result = []
    for g in groups:
        member_ids = [
            m.person_id
            for m in db.query(models.TrainingGroupMember).filter(models.TrainingGroupMember.group_id == g.id).all()
        ]
        if member_ids:
            issued = (
                db.query(models.Issue)
                .filter(
                    models.Issue.timestamp >= since,
                    models.Issue.action == "ISSUE",
                    models.Issue.person_id.in_(member_ids),
                )
                .count()
            )
        else:
            issued = 0
        result.append({
            "gruppe": g.name,
            "mitglieder": len(member_ids),
            "ausgaben_zeitraum": issued,
        })
    return result


# Punkt 32: Statistik-Export (CSV) ------------------------------------------------

def export_csv(db: Session, days: int = 30) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(["# Kennzahlen (aktuell)"])
    s = summary(db)
    writer.writerow(["Heute ausgegeben", s["issued_today"]])
    writer.writerow(["Monat ausgegeben", s["issued_month"]])
    writer.writerow(["Derzeit ausgeliehen", s["currently_out"]])
    writer.writerow(["Derzeit verfügbar", s["available"]])
    writer.writerow(["Derzeit verloren", s["lost"]])
    writer.writerow([])
    writer.writerow(["# Verlauf (Tag, letzte Tage)"])
    ser = series(db, "day", days)
    writer.writerow(["Datum", "Ausgaben", "Rückgaben"])
    for label, issued, returned in zip(ser["labels"], ser["issued"], ser["returned"]):
        writer.writerow([label, issued, returned])
    writer.writerow([])
    writer.writerow([f"# Top-Personen ({days} Tage)"])
    tp = top(db, "persons", days)
    writer.writerow(["Person", "Nutzungen", "Tragezeit gesamt (h)", "Tragezeit Mittel (h)"])
    for item in tp["items"]:
        writer.writerow([
            item["name"], item["nutzungen"],
            item.get("tragzeit_gesamt_stunden", ""), item.get("tragzeit_mittel_stunden", ""),
        ])
    writer.writerow([])
    writer.writerow([f"# Trainingsgruppen ({days} Tage)"])
    writer.writerow(["Gruppe", "Mitglieder", "Ausgaben im Zeitraum"])
    for g in group_stats(db, days):
        writer.writerow([g["gruppe"], g["mitglieder"], g["ausgaben_zeitraum"]])
    return buf.getvalue().encode("utf-8-sig")