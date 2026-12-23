"""A4-Druckbericht mit fpdf2 (Runde 4, Punkt 18).

Liefert Tages- und Wochenbericht als PDF-Bytes: Kopfzeile, Zeitraum,
Kennzahlen (ausgeliehen, zurückgegeben, verloren, verfügbar) und Tabelle
der Vorgänge des Zeitraums. Schrift: DejaVu Sans (Standard auf Raspberry
OS) mit Fallback auf die fpdf2-Kernschrift, falls keine TTF vorhanden ist.
"""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta
from typing import Optional

from sqlalchemy.orm import Session

from . import models

# Bekannte Speicherorte von DejaVu Sans (Raspberry OS / Debian)
_FONT_CANDIDATES = [
    os.path.join(os.path.dirname(__file__), "fonts", "DejaVuSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

_ACTION_LABELS = {
    "ISSUE": "Ausgabe",
    "RETURN": "Rückgabe",
    "RESERVE": "Reservierung",
    "CANCEL_RESERVE": "Reservierung storniert",
    "LOSS": "Verlust",
    "RESTORE": "Wiederherstellung",
    "SWAP_OUT": "Tausch ( raus)",
    "SWAP_IN": "Tausch ( rein)",
}


def _find_font() -> Optional[str]:
    for path in _FONT_CANDIDATES:
        if path and os.path.isfile(path):
            return path
    return None


def _load_logo() -> Optional[str]:
    """Logo aus ``client/public`` verwenden, falls vorhanden (Punkt 18)."""
    here = os.path.dirname(os.path.abspath(__file__))
    for candidate in (
        os.path.join(here, "..", "..", "client", "public", "logo.png"),
        os.path.join(here, "logo.png"),
    ):
        if os.path.isfile(candidate):
            return os.path.abspath(candidate)
    return None


class _Report:
    """Hilfsklasse für den gemeinsamen Berichtsaufbau."""

    def __init__(self, title: str, period_label: str):
        from fpdf import FPDF

        self.pdf = FPDF(orientation="P", unit="mm", format="A4")
        self.pdf.add_page()
        self.pdf.set_auto_page_break(auto=True, margin=18)
        self.pdf.set_margins(left=15, top=15, right=15)
        font = _find_font()
        if font:
            self.pdf.add_font("DejaVu", "", font)
            self.pdf.add_font("DejaVu", "B", font)  # Bold via gleicher TTF
            self.family = "DejaVu"
        else:
            self.family = "Helvetica"
        self.pdf.set_font(self.family, "", 11)

        # Kopfzeile
        self.pdf.set_font(self.family, "B", 16)
        logo = _load_logo()
        if logo:
            try:
                self.pdf.image(logo, x=15, y=12, w=18, h=18)
                self.pdf.set_xy(38, 15)
            except Exception:
                self.pdf.set_xy(15, 15)
        self.pdf.cell(0, 10, "Drehkreuz-Armbändchen", new_x="LMARGIN", new_y="NEXT")
        self.pdf.set_font(self.family, "", 12)
        self.pdf.cell(0, 8, title, new_x="LMARGIN", new_y="NEXT")
        self.pdf.set_font(self.family, "", 10)
        self.pdf.cell(0, 6, f"Zeitraum: {period_label}", new_x="LMARGIN", new_y="NEXT")
        self.pdf.cell(0, 6, f"Erstellt: {datetime.now().strftime('%d.%m.%Y %H:%M')} Uhr", new_x="LMARGIN", new_y="NEXT")
        self.pdf.ln(4)

    def metrics(self, entries: list) -> None:
        from fpdf import FPDF  # noqa: F401  (Stil-Konsistenz)

        self.pdf.set_font(self.family, "B", 12)
        self.pdf.cell(0, 8, "Kennzahlen", new_x="LMARGIN", new_y="NEXT")
        self.pdf.set_font(self.family, "", 11)
        col_w = 62
        for i in range(0, len(entries), 3):
            row = entries[i : i + 3]
            for label, value in row:
                self.pdf.cell(col_w, 8, f"{label}: {value}")
            self.pdf.ln(8)
        self.pdf.ln(2)

    def table(self, header: list, rows: list, widths: list) -> None:
        self.pdf.set_font(self.family, "B", 10)
        for label, width in zip(header, widths):
            self.pdf.cell(width, 7, label)
        self.pdf.ln()
        self.pdf.set_font(self.family, "", 10)
        if not rows:
            self.pdf.cell(0, 7, "Keine Vorgänge im Zeitraum.")
            self.pdf.ln()
            return
        for row in rows:
            for value, width in zip(row, widths):
                text = str(value)
                # Zellen notfalls kürzen (feste Spaltenbreiten, kein Multi-Cell)
                while len(text) > 0 and self.pdf.get_string_width(text) > width - 2:
                    text = text[:-1]
                self.pdf.cell(width, 6, text)
            self.pdf.ln()

    def output(self) -> bytes:
        return bytes(self.pdf.output())


def _period_entries(db: Session, start: datetime, end: datetime) -> list:
    """Issue-Journal-Einträge in ``[start, end)`` als Tabellenzeilen."""
    rows = []
    query = (
        db.query(models.Issue)
        .filter(models.Issue.timestamp >= start, models.Issue.timestamp < end)
        .order_by(models.Issue.timestamp)
        .all()
    )
    for issue in query:
        band = db.query(models.Band).filter(models.Band.id == issue.band_id).first()
        rows.append([
            band.number if band else "",
            issue.person_name or "",
            _ACTION_LABELS.get(issue.action, issue.action or ""),
            issue.timestamp.strftime("%d.%m.%Y %H:%M") if issue.timestamp else "",
        ])
    return rows


def _count(db: Session, model, *conditions) -> int:
    return db.query(model).filter(*conditions).count()


def build_stats_pdf(db, days: int = 30) -> bytes:
    """Statistik-Bericht (Punkt 32): Kennzahlen, Tagesverlauf, Top-Personen,
    Trainingsgruppen. Wiederverwendet die Berichtskomponente aus Punkt 18."""
    from . import stats as stats_mod

    summary = stats_mod.summary(db)
    ser = stats_mod.series(db, "day", days)
    top_persons = stats_mod.top(db, "persons", days)
    groups = stats_mod.group_stats(db, days)

    today = date.today()
    monday = today - timedelta(days=today.weekday())
    period = f"Letzte {days} Tage (ab {monday.strftime('%d.%m.%Y')})"
    report = _Report("Statistik", period)
    report.metrics([
        ("Heute ausgegeben", summary["issued_today"]),
        ("Monat ausgegeben", summary["issued_month"]),
        ("Derzeit ausgeliehen", summary["currently_out"]),
        ("Derzeit verfügbar", summary["available"]),
        ("Derzeit Verlust", summary["lost"]),
        ("Bänder gesamt", summary["total"]),
    ])

    # Tagesverlauf (aggregiert auf Wochen, damit die Tabelle passt)
    report.pdf.set_font(report.family, "B", 12)
    report.pdf.cell(0, 8, "Tagesverlauf", new_x="LMARGIN", new_y="NEXT")
    report.table(
        ["Datum", "Ausgaben", "Rückgaben"],
        [[label, issued, returned] for label, issued, returned in
         zip(ser["labels"], ser["issued"], ser["returned"])][-40:],
        [60, 40, 40],
    )
    report.pdf.ln(4)

    report.pdf.set_font(report.family, "B", 12)
    report.pdf.cell(0, 8, f"Top-Personen ({days} Tage)", new_x="LMARGIN", new_y="NEXT")
    report.table(
        ["Person", "Nutzungen", "Tragezeit ges. (h)", "Mittel (h)"],
        [[i["name"], i["nutzungen"],
          i.get("tragzeit_gesamt_stunden", ""), i.get("tragzeit_mittel_stunden", "")]
         for i in top_persons["items"]],
        [80, 30, 40, 30],
    )
    report.pdf.ln(4)

    report.pdf.set_font(report.family, "B", 12)
    report.pdf.cell(0, 8, "Trainingsgruppen", new_x="LMARGIN", new_y="NEXT")
    report.table(
        ["Gruppe", "Mitglieder", f"Ausgaben ({days} Tage)"],
        [[g["gruppe"], g["mitglieder"], g["ausgaben_zeitraum"]] for g in groups],
        [80, 40, 50],
    )
    return report.output()


def build_daily_report(db: Session, day: Optional[date] = None) -> bytes:
    """Tagesbericht (Punkt 18): Kennzahlen + Tabelle des Tages."""
    day = day or date.today()
    start = datetime(day.year, day.month, day.day)
    end = start + timedelta(days=1)

    issued = _count(db, models.Issue, models.Issue.action == "ISSUE",
                    models.Issue.timestamp >= start, models.Issue.timestamp < end)
    returned = _count(db, models.Issue, models.Issue.action == "RETURN",
                      models.Issue.timestamp >= start, models.Issue.timestamp < end)
    lost = _count(db, models.Issue, models.Issue.action == "LOSS",
                  models.Issue.timestamp >= start, models.Issue.timestamp < end)
    currently_out = _count(db, models.Band, models.Band.status == "ausgegeben")
    available = _count(db, models.Band, models.Band.status == "verfügbar")
    total_lost = _count(db, models.Band, models.Band.status == "verlust")

    report = _Report(
        f"Tagesbericht – {day.strftime('%d.%m.%Y')}",
        day.strftime("%d.%m.%Y"),
    )
    report.metrics([
        ("Heute ausgegeben", issued),
        ("Heute zurückgegeben", returned),
        ("Heute verloren", lost),
        ("Derzeit ausgeliehen", currently_out),
        ("Derzeit verfügbar", available),
        ("Derzeit Verlust", total_lost),
    ])
    report.table(
        ["Band", "Person", "Aktion", "Zeit"],
        _period_entries(db, start, end),
        [25, 70, 45, 40],
    )
    return report.output()


def build_weekly_report(db: Session, day: Optional[date] = None) -> bytes:
    """Wochenbericht (Punkt 18): Kalenderwoche (Mo–So) um ``day``."""
    day = day or date.today()
    monday = day - timedelta(days=day.weekday())
    sunday_end = monday + timedelta(days=7)
    start = datetime(monday.year, monday.month, monday.day)
    end = datetime(sunday_end.year, sunday_end.month, sunday_end.day)

    iso = monday.isocalendar()
    issued = _count(db, models.Issue, models.Issue.action == "ISSUE",
                    models.Issue.timestamp >= start, models.Issue.timestamp < end)
    returned = _count(db, models.Issue, models.Issue.action == "RETURN",
                      models.Issue.timestamp >= start, models.Issue.timestamp < end)
    lost = _count(db, models.Issue, models.Issue.action == "LOSS",
                  models.Issue.timestamp >= start, models.Issue.timestamp < end)
    currently_out = _count(db, models.Band, models.Band.status == "ausgegeben")
    available = _count(db, models.Band, models.Band.status == "verfügbar")
    total_lost = _count(db, models.Band, models.Band.status == "verlust")

    report = _Report(
        f"Wochenbericht – KW {iso[1]}/{iso[0]}",
        f"{monday.strftime('%d.%m.%Y')} – {(sunday_end - timedelta(days=1)).strftime('%d.%m.%Y')}",
    )
    report.metrics([
        ("Woche ausgegeben", issued),
        ("Woche zurückgegeben", returned),
        ("Woche verloren", lost),
        ("Derzeit ausgeliehen", currently_out),
        ("Derzeit verfügbar", available),
        ("Derzeit Verlust", total_lost),
    ])
    report.table(
        ["Band", "Person", "Aktion", "Zeit"],
        _period_entries(db, start, end),
        [25, 70, 45, 40],
    )
    return report.output()
