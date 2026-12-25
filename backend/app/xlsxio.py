"""XLSX-Lese-/Schreib-Helfer (Runde 4).

- **Punkt 17:** Export als ``export.xlsx`` mit den Blättern Personen,
  Bändchen, Ausgaben, Nummernkreise, Gruppen (``openpyxl``, reines Python).
- **Punkt 22:** Import-Reader für XLSX-Dateien: liefert dieselbe
  ``(fieldnames, rows)``-Struktur wie die CSV/XML/JSON-Parser in ``main.py``,
  sodass die bestehende Upsert-Schleife unverändert wiederverwendet werden kann.
"""

from __future__ import annotations

import io
from typing import List, Tuple

from sqlalchemy.orm import Session

from . import models

# Blattreihenfolge des Exports (Punkt 17)
EXPORT_SHEETS = ["Personen", "Bändchen", "Ausgaben", "Nummernkreise", "Gruppen"]


# ---------------------------------------------------------------------------
# Export (Punkt 17)
# ---------------------------------------------------------------------------

def _sheet_rows(db: Session, name: str) -> List[list]:
    """Daten für ein Export-Blatt als ``[kopf, *zeilen]`` sammeln."""
    if name == "Personen":
        header = ["Nachname", "Vorname", "Geburtsdatum", "Geschlecht", "UID", "Benutzername", "E-Mail", "Telefon"]
        rows = []
        for p in db.query(models.Person).order_by(models.Person.surname, models.Person.id).all():
            rows.append([
                p.surname or "",
                p.given_name or "",
                p.birthdate.isoformat() if p.birthdate else "",
                p.gender or "",
                p.uid or "",
                p.username or "",
                p.email or "",
                p.phone or "",
            ])
        return [header] + rows
    if name == "Bändchen":
        header = ["Nummer", "Status", "Nummernkreis", "Ausgegeben", "Zurückgegeben", "Person"]
        rows = []
        for b in db.query(models.Band).order_by(models.Band.number).all():
            rows.append([
                b.number,
                b.status or "",
                (b.range.name if b.range else "") or "",
                b.issued_date.isoformat(sep=" ", timespec="seconds") if b.issued_date else "",
                b.returned_date.isoformat(sep=" ", timespec="seconds") if b.returned_date else "",
                b.person.full_name if b.person else "",
            ])
        return [header] + rows
    if name == "Ausgaben":
        # Verlaufsjournal (Tabelle ``Issue``: eine Zeile je Aktion)
        header = ["Band-Nummer", "Person", "Aktion", "Zeitstempel", "Erinnert"]
        rows = []
        for i in db.query(models.Issue).order_by(models.Issue.id).all():
            band = db.query(models.Band).filter(models.Band.id == i.band_id).first()
            rows.append([
                band.number if band else "",
                i.person_name or "",
                i.action or "",
                i.timestamp.isoformat(sep=" ", timespec="seconds") if i.timestamp else "",
                i.reminder_sent_at.isoformat(sep=" ", timespec="seconds") if i.reminder_sent_at else "",
            ])
        return [header] + rows
    if name == "Nummernkreise":
        header = ["Name", "Start", "Ende", "Gültig bis", "Notiz"]
        rows = []
        for r in db.query(models.NumberRange).order_by(models.NumberRange.id).all():
            rows.append([
                r.name or "",
                r.range_start,
                r.range_end,
                r.valid_until.isoformat() if r.valid_until else "",
                r.note or "",
            ])
        return [header] + rows
    if name == "Gruppen":
        header = ["Gruppe", "Mitglieder"]
        rows = []
        for g in db.query(models.TrainingGroup).order_by(models.TrainingGroup.id).all():
            members = db.query(models.TrainingGroupMember).filter(
                models.TrainingGroupMember.group_id == g.id
            ).all()
            names = []
            for m in members:
                p = db.query(models.Person).filter(models.Person.id == m.person_id).first()
                if p:
                    names.append(p.full_name)
            rows.append([g.name or "", "; ".join(names)])
        return [header] + rows
    return []


def write_export_xlsx(db: Session) -> bytes:
    """Erzeugt die XLSX-Datei (Punkt 17) und liefert ihre Bytes."""
    from openpyxl import Workbook

    wb = Workbook(write_only=False)
    # Standard-Blatt entfernen, dann in fester Reihenfolge anlegen
    default = wb.active
    if default is not None:
        wb.remove(default)
    for name in EXPORT_SHEETS:
        ws = wb.create_sheet(title=name)
        for row in _sheet_rows(db, name):
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Import (Punkt 22)
# ---------------------------------------------------------------------------

def is_xlsx(data: bytes) -> bool:
    """ZIP-Magie erkennen – XLSX ist ein ZIP-Container."""
    return data[:4] == b"PK\x03\x04"


def read_xlsx_rows(data: bytes) -> Tuple[List[str], List[dict]]:
    """XLSX einlesen: erstes Blatt (oder „personenTable“) liefert

    ``(fieldnames, rows)`` mit ``rows[i] = {spaltenname: zellwert}`` –
    dieselbe Struktur, die die übrigen Import-Parser in ``main.py`` bauen.
    """
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        ws = None
        if "personenTable" in wb.sheetnames:
            ws = wb["personenTable"]
        else:
            ws = wb[wb.sheetnames[0]]
        rows_iter = ws.iter_rows(values_only=True)
        try:
            header = next(rows_iter)
        except StopIteration:
            return [], []
        fieldnames = [("" if h is None else str(h)).strip() for h in header]
        rows: List[dict] = []
        for raw in rows_iter:
            if raw is None:
                continue
            row = {}
            any_value = False
            for idx, value in enumerate(raw):
                if idx >= len(fieldnames):
                    break
                key = fieldnames[idx]
                if not key:
                    continue
                text = "" if value is None else str(value).strip()
                if text:
                    any_value = True
                row[key] = text
            if any_value:
                rows.append(row)
        return fieldnames, rows
    finally:
        wb.close()
