"""CRUD helper functions used by the FastAPI routes.

All functions receive a SQLAlchemy ``Session`` object.  They raise
``HTTPException`` with German error messages when a business rule is violated.
"""

import json
import re
import time
from datetime import date, datetime
from typing import List, Optional

from fastapi import HTTPException, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from . import models, auth, phonedata

BAND_AVAILABLE = "verfügbar"
BAND_RESERVED = "reserviert"
BAND_ISSUED = "ausgegeben"
BAND_LOST = "verlust"


# ---------------------------------------------------------------------------
# Kontaktprüfung/-normalisierung (E-Mail, Telefon)
# ---------------------------------------------------------------------------

# Grundmuster für E-Mail-Adressen: lokaler Teil @ Domain mit mindestens
# einem Punkt. Bewusst grob (RFC-5322-Vollständigkeit wäre ein Rabbit
# Hole); Ziel ist das Auffangen von Tippfehlern wie „max@mustermann“
# oder „max mustermann@…“, nicht die RFC-Erfüllung.
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def is_valid_email(value: Optional[str]) -> bool:
    """Prüft, ob ``value`` eine (grobe) gültige E-Mail-Adresse ist.

    Leere Werte (``None``/``""``) gelten als gültig – das Feld ist optional.
    """
    value = (value or "").strip()
    if not value:
        return True
    return bool(_EMAIL_RE.match(value))


def validate_email(value: Optional[str]) -> Optional[str]:
    """E-Mail-Adresse prüfen; bei ungültigem Wert HTTP 400 (deutsch).

    Gibt die bereinigte Adresse (oder ``None``) zurück, damit Aufrufer
    das Ergebnis direkt übernehmen können.
    """
    value = (value or "").strip()
    if value and not _EMAIL_RE.match(value):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ungültige E-Mail-Adresse",
        )
    return value or None


def _validate_german_national(national: str) -> None:
    """Deutsche Nationalnummer prüfen (ohne +49, ohne führende „0“).

    Regeln (siehe ``phonedata``-Modul): Mindestlänge für alle deutschen
    Nummern; führende „1“ muss zu einer Mobilfunk-Familie (015x/016x/
    017x) gehören. Ortsnetzbereiche (führende Ziffer 2–9) werden
    strukturell akzeptiert – eine unvollständige Vorwahl-Liste soll
    keine echte Nummer abweisen.

    Raises:
        HTTPException: 400 bei zu kurzer Nummer oder unbekanntem
            Mobilfunk-Vorwahlbereich.
    """
    if len(national) < phonedata.PHONE_MIN_NATIONAL_LEN:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Ungültige Telefonnummer: Nummer zu kurz "
                f"(deutsche Rufnummern haben mindestens "
                f"{phonedata.PHONE_MIN_NATIONAL_LEN} Ziffern)"
            ),
        )
    if national.startswith("1") and not national.startswith(
        phonedata.DE_MOBILE_PREFIXES
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Ungültige Telefonnummer: Vorwahlbereich unbekannt "
                "(gültige Mobilfunk-Bereiche: 015x, 016x, 017x)"
            ),
        )


def normalize_phone(value: Optional[str]) -> Optional[str]:
    """Telefonnummer ins internationale Format (E.164) bringen und prüfen.

    Regeln (bewusst ohne externe Bibliothek, damit der Raspberry Pi
    (ARMv6) keine neuen Build-Abhängigkeiten braucht):

    - Leerer Wert → ``None``.
    - Zuerst werden **alle** Nichtziffern entfernt (Leerzeichen,
      Schrägstrich, Klammern, Bindestrich, Punkt). Die deutsche
      Erkennung arbeitet danach auf den reinen Ziffern, dadurch
      verhält sich ``(02173) 77918`` exakt wie ``02173 77918``.
    - Beginnt mit ``+`` → nur die Ziffern behalten (E.164). ``+49…``
      wird als deutsche Nummer geprüft (Mindestlänge, Mobilfunk-
      familien; siehe ``_validate_german_national``).
    - Beginnt mit ``00`` → internationales Vorwahl-Null-Null-Präfix,
      z. B. ``0049 170 123456`` → ``+49170123456``; ``0049…`` wird
      geprüft.
    - Beginnt mit ``0`` → deutsche Nationalnummer, führende Null
      gestrichen und Länderkennung ergänzt: ``02173 77918`` →
      ``+49217377918``. Wird geprüft (Mindestlänge, Mobilfunk-
      familien).
    - Sonstige Ziffernfolgen ohne Länderkennung werden von
      Trennzeichen bereinigt und unverändert übernommen – ohne
      Länderangabe lässt sich die Ländervorwahl nicht sicher erraten.

    Raises:
        HTTPException: 400, wenn eine deutsche Nummer ungültig ist.
    """
    value = (value or "").strip()
    if not value:
        return None
    had_plus = value.startswith("+")
    digits = re.sub(r"\D", "", value)
    if not digits:
        return None
    if had_plus:
        if digits.startswith("49"):
            _validate_german_national(digits[2:])
        return "+" + digits
    if digits.startswith("00"):
        intl = digits[2:]
        if intl.startswith("49"):
            _validate_german_national(intl[2:])
        return ("+" + intl) if intl else None
    if digits.startswith("0"):
        national = digits[1:]
        _validate_german_national(national)
        return ("+49" + national) if national else None
    return digits


# ---------------------------------------------------------------------------
# PLZ/Ort/Vorwahl (Fremddaten, opt-in – siehe geodata.py)
# ---------------------------------------------------------------------------

_PLZ_RE = re.compile(r"^\d{5}$")


def validate_plz(value: Optional[str]) -> Optional[str]:
    """Postleitzahl prüfen: wenn non-empty, genau 5 Ziffern ((HTTP 400).

    Die existence-Paar-Prüfung (PLZ ↔ Ort) erfolgt separat in
    ``validate_person_location``, weil sie die Geo-Datenbank braucht.
    """
    value = (value or "").strip()
    if value and not _PLZ_RE.match(value):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ungültige Postleitzahl: erwartet genau 5 Ziffern",
        )
    return value or None


def _geo_table_ready(db: Session) -> bool:
    """Ob die PLZ/Ort-Tabelle gefüllt ist (Opt-in: nur dann scharfe Prüfung)."""
    return db.query(models.PlzOrt.id).first() is not None


def plz_orte_for(db: Session, plz: str) -> Optional[List[str]]:
    """Alle Ort-Namen zu einer PLZ (``None`` = Tabelle leer/nicht aktiv)."""
    if not _geo_table_ready(db):
        return None
    rows = (
        db.query(models.PlzOrt.ort)
        .filter(models.PlzOrt.plz == plz)
        .distinct()
        .all()
    )
    return [r[0] for r in rows]


def validate_person_location(
    db: Session, plz: Optional[str], ort: Optional[str]
) -> "tuple[Optional[str], Optional[str]]":
    """PLZ/Ort validieren (scharf: HTTP 400 bei Fehler).

    Regeln:

    * PLZ non-empty → muss genau 5 Ziffern sein (immer, unabhängig vom Sync).
    * Nur wenn die Geo-Tabelle gefüllt ist (Opt-in-Sync):
      - PLZ non-empty → muss in der PLZ/Ort-Liste existieren.
      - PLZ **und** Ort non-empty → der Ort muss zu dieser PLZ gehören.

    Returns:
        Bereinigtes ``(plz, ort)``-Paar (leere Strings → ``None``).
    """
    plz = validate_plz(plz)
    ort = (ort or "").strip() or None
    if plz and _geo_table_ready(db):
        names = plz_orte_for(db, plz)
        if not names:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unbekannte Postleitzahl: {plz}",
            )
        if ort:
            wanted = ort.casefold()
            if not any(name.casefold() == wanted for name in names):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        f"Postleitzahl {plz} gehört nicht zum Ort „{ort}“"
                    ),
                )
    return plz, ort


def area_code_name(db: Session, code: str) -> Optional[str]:
    """Ortsnetzname zur Vorwahl (ohne führende „0“), oder ``None``."""
    if not code:
        return None
    row = db.query(models.AreaCode.name).filter(models.AreaCode.code == code).first()
    return row[0] if row else None


def person_warnings(db: Session, person: models.Person) -> List[str]:
    """Weiche Warnungen zu einer Person (z. B. Vorwahl↔Ort-Missmatch).

    Bewusst **nur Warnung** (kein HTTP-Fehler): Ortsnetzkennzahlen und
    Ort/PLZ müssen nicht zwangsläufig zusammenpassen (z. B. Firmen-DC,
    umgezogene Personen).  Geprüft wird nur, wenn die Vorwahl-Liste
    (opt-in-Sync) gefüllt ist und ein Ort gesetzt ist.
    """
    warnings: List[str] = []
    phone = (person.phone or "").strip()
    ort = (person.ort or "").strip()
    if not phone.startswith("+49") or not ort:
        return warnings
    national = phone[3:]  # „+49…“ → Nationalnummer ohne Länderkennung
    if national.startswith("1"):
        return warnings  # Mobilfunk (015x/016x/017x) hat keine Ortsvorwahl
    # Längster Treffer gewinnt (Vorwahlen sind 2–5 Stellen lang).
    for length in (5, 4, 3, 2):
        code = national[:length]
        if len(code) < length:
            continue
        name = area_code_name(db, code)
        if name is None:
            continue
        if name.casefold() != ort.casefold():
            warnings.append(
                f"Vorwahl 0{code} gehört laut Bundesnetzagentur zum "
                f"Ortsnetz „{name}“, nicht zum angegebenen Ort „{ort}“."
            )
        break
    return warnings


def replace_area_codes(db: Session, rows: List["tuple[str, Optional[str]]"]) -> None:
    """Ortsnetzkennzahlen-Tabelle komplett ersetzen (Bulk, ein Commit)."""
    db.query(models.AreaCode).delete()
    if rows:
        db.add_all([models.AreaCode(code=code, name=name) for code, name in rows])
    db.commit()


def replace_plz_orte(db: Session, rows: List["tuple[str, str, Optional[str]]"]) -> None:
    """PLZ/Ort-Tabelle komplett ersetzen (Bulk, ein Commit)."""
    db.query(models.PlzOrt).delete()
    if rows:
        db.add_all(
            [models.PlzOrt(plz=plz, ort=ort, bundesland=bl) for plz, ort, bl in rows]
        )
    db.commit()


def count_area_codes(db: Session) -> int:
    return db.query(models.AreaCode.id).count()


def count_plz_orte(db: Session) -> int:
    return db.query(models.PlzOrt.id).count()


def plz_suggest(db: Session, q: str, limit: int = 30) -> List[dict]:
    """Autovervollständigung für das PLZ/Ort-Feld.

    Reine Ziffernanfrage → PLZ-Präfix; sonst Ortsname-Teiltreffer
    (case-insensitive).  Leere Tabelle (Opt-in aus) → leere Liste.
    """
    q = (q or "").strip()
    if not q:
        return []
    query = db.query(models.PlzOrt.plz, models.PlzOrt.ort)
    if q.isdigit():
        query = query.filter(models.PlzOrt.plz.like(q + "%"))
    else:
        query = query.filter(func.lower(models.PlzOrt.ort).like(f"%{q.lower()}%"))
    rows = query.order_by(models.PlzOrt.plz).limit(limit).all()
    return [{"plz": plz, "ort": ort} for plz, ort in rows]



# ---------------------------------------------------------------------------
# User handling
# ---------------------------------------------------------------------------

def normalize_role(role: str) -> str:
    """Rollen-Werte normalisieren (Punkt 10).

    Der Legacy-Wert ``"user"`` (bis Runde 2 einzige Nicht-Admin-Rolle)
    wird auf ``"staff"`` abgebildet; unbekannte Werte fallen auf ``"staff"``
    zurück, damit keine ungültige Rolle in der DB landet.
    """
    role = (role or "").strip().lower()
    if role in ("admin", "staff", "readonly", "selfservice"):
        return role
    return "staff"


def create_user(db: Session, username: str, password: str, role: str = "staff") -> models.User:
    existing = db.query(models.User).filter(models.User.username == username).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Benutzername bereits vergeben",
        )
    password_hash = auth.get_password_hash(password)
    user = models.User(username=username, password_hash=password_hash, role=normalize_role(role))
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def get_all_users(db: Session) -> List[models.User]:
    return db.query(models.User).all()


def get_user(db: Session, user_id: int) -> models.User:
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    return user


def get_user_by_username(db: Session, username: str) -> Optional[models.User]:
    return db.query(models.User).filter(models.User.username == username).first()


def update_user(db: Session, user_id: int, username: Optional[str] = None, password: Optional[str] = None, role: Optional[str] = None) -> models.User:
    user = get_user(db, user_id)
    if username:
        user.username = username
    if password:
        user.password_hash = auth.get_password_hash(password)
    if role:
        user.role = normalize_role(role)
    db.commit()
    db.refresh(user)
    return user


def delete_user(db: Session, user_id: int) -> None:
    user = get_user(db, user_id)
    # Verknüpfte externe Identitäten (Punkt 8) erst entfernen, sonst
    # zeigen UserIdentity-Zeilen ins Leere.
    db.query(models.UserIdentity).filter(models.UserIdentity.user_id == user_id).delete()
    db.delete(user)
    db.commit()


def set_totp_secret(db: Session, user_id: int, secret: Optional[str]) -> models.User:
    """TOTP-Secret setzen (``None`` = deaktivieren; Punkt 9)."""
    user = get_user(db, user_id)
    user.totp_secret = secret
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, username: str, password: str) -> Optional[models.User]:
    user = db.query(models.User).filter(models.User.username == username).first()
    if not user:
        return None
    if not auth.verify_password(password, user.password_hash):
        return None
    return user


# ---------------------------------------------------------------------------
# Externe Identitäten (OIDC-Login, Punkt 8)
# ---------------------------------------------------------------------------

def get_identity(db: Session, provider: str, subject: str) -> Optional[models.UserIdentity]:
    return (
        db.query(models.UserIdentity)
        .filter(
            models.UserIdentity.provider == provider,
            models.UserIdentity.subject == subject,
        )
        .first()
    )


def find_user_by_identity(db: Session, provider: str, subject: str, email: Optional[str], username: Optional[str]) -> Optional[models.User]:
    """Bestehenden lokalen Nutzer zu einer externen Identität finden.

    Reihenfolge: bereits verknüpfte Identität (provider+subject) →
    Username-Treffer (DLRG-Account-Name ↔ lokaler Username, exakt).
    Der lokale User hat keine E-Mail-Spalte, deshalb wird nicht über
    E-Mail verknüpft; die E-Mail der externen Identität wird nur
    protokolliert (UserIdentity.email) und für die Admin-Liste
    (``oidc.admin_idents``) ausgewertet.
    """
    identity = get_identity(db, provider, subject)
    if identity is not None:
        try:
            return get_user(db, identity.user_id)
        except HTTPException:
            pass
    if username:
        user = (
            db.query(models.User)
            .filter(models.User.username == username)
            .first()
        )
        if user is not None:
            return user
    return None


def create_identity(db: Session, user_id: int, provider: str, subject: str, email: Optional[str]) -> models.UserIdentity:
    identity = get_identity(db, provider, subject)
    if identity is None:
        identity = models.UserIdentity(user_id=user_id, provider=provider, subject=subject, email=email)
        db.add(identity)
        db.commit()
        db.refresh(identity)
    elif email and not identity.email:
        identity.email = email
        db.commit()
        db.refresh(identity)
    return identity


# ---------------------------------------------------------------------------
# Number ranges
# ---------------------------------------------------------------------------

def create_number_range(
    db: Session,
    start: int,
    end: int,
    name: Optional[str] = None,
    valid_until: Optional[date] = None,
    color: Optional[str] = None,
    entry_times: Optional[List[str]] = None,
    note: Optional[str] = None,
) -> models.NumberRange:
    import json
    nr = models.NumberRange(
        name=name,
        range_start=start,
        range_end=end,
        valid_until=valid_until or date(9999, 12, 31),
        color=color,
        entry_times=json.dumps(entry_times or [], ensure_ascii=False),
        note=note,
    )
    db.add(nr)
    db.commit()
    db.refresh(nr)
    return nr


def get_all_number_ranges(db: Session) -> List[models.NumberRange]:
    return db.query(models.NumberRange).all()


def get_number_range(db: Session, range_id: int) -> models.NumberRange:
    nr = db.query(models.NumberRange).filter(models.NumberRange.id == range_id).first()
    if not nr:
        raise HTTPException(status_code=404, detail="Nummernkreis nicht gefunden")
    return nr


def update_number_range(
    db: Session,
    range_id: int,
    name: Optional[str] = None,
    range_start: Optional[int] = None,
    range_end: Optional[int] = None,
    valid_until: Optional[date] = None,
    color: Optional[str] = None,
    entry_times: Optional[List[str]] = None,
    note: Optional[str] = None,
) -> models.NumberRange:
    import json
    nr = get_number_range(db, range_id)
    if name is not None:
        nr.name = name
    if range_start is not None:
        nr.range_start = range_start
    if range_end is not None:
        nr.range_end = range_end
    if valid_until is not None:
        nr.valid_until = valid_until
    if color is not None:
        nr.color = color
    if entry_times is not None:
        nr.entry_times = json.dumps(entry_times, ensure_ascii=False)
    if note is not None:
        nr.note = note
    db.commit()
    db.refresh(nr)
    return nr


def delete_number_range(db: Session, range_id: int) -> None:
    nr = get_number_range(db, range_id)
    has_bands = db.query(models.Band).filter(models.Band.range_id == nr.id).first()
    if has_bands:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nummernkreis enthält Bänder und kann nicht gelöscht werden",
        )
    db.delete(nr)
    db.commit()


# ---------------------------------------------------------------------------
# Bands
# ---------------------------------------------------------------------------

def create_band(db: Session, number: int, range_id: int) -> models.Band:
    if db.query(models.Band).filter(models.Band.number == number).first():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bandnummer bereits vergeben",
        )
    get_number_range(db, range_id)  # 404, if the range does not exist
    band = models.Band(number=number, range_id=range_id, status=BAND_AVAILABLE)
    db.add(band)
    db.commit()
    db.refresh(band)
    return band


def create_bands_for_range(db: Session, range_id: int) -> int:
    """Create all bands ``range_start … range_end`` that do not exist yet.

    Returns the number of created bands (existing numbers are skipped).
    """
    nr = get_number_range(db, range_id)
    existing = {
        row[0]
        for row in db.query(models.Band.number)
        .filter(models.Band.number >= nr.range_start, models.Band.number <= nr.range_end)
        .all()
    }
    created = 0
    for number in range(nr.range_start, nr.range_end + 1):
        if number in existing:
            continue
        db.add(models.Band(number=number, range_id=nr.id, status=BAND_AVAILABLE))
        created += 1
    db.commit()
    return created


def get_all_bands(db: Session) -> List[models.Band]:
    return db.query(models.Band).order_by(models.Band.number).all()


def get_band(db: Session, band_id: int) -> models.Band:
    band = db.query(models.Band).filter(models.Band.id == band_id).first()
    if not band:
        raise HTTPException(status_code=404, detail="Band nicht gefunden")
    return band


def get_band_by_number(db: Session, number: int) -> models.Band:
    band = db.query(models.Band).filter(models.Band.number == number).first()
    if not band:
        raise HTTPException(status_code=404, detail="Band nicht gefunden")
    return band


def _last_issue(db: Session, band_id: int) -> Optional[models.Issue]:
    return (
        db.query(models.Issue)
        .filter(models.Issue.band_id == band_id)
        .order_by(models.Issue.timestamp.desc())
        .first()
    )


def _log(
    db: Session,
    band: models.Band,
    user_id: int,
    action: str,
    person: Optional[models.Person] = None,
    person_name: Optional[str] = None,
) -> models.Issue:
    """Create an audit entry and touch the export meta timestamp."""
    issue = models.Issue(
        band_id=band.id,
        user_id=user_id,
        action=action,
        person_name=person_name if person_name is not None else (person.full_name if person else ""),
        person_id=person.id if person else None,
        timestamp=datetime.utcnow(),
    )
    db.add(issue)
    _touch_export_meta(db)
    return issue


def band_read(db: Session, band: models.Band) -> models.Band:
    return band


def _resolve_person_by_name(db: Session, name: str) -> models.Person:
    """Find a person by full name (case-insensitive, trimmed).

    If no person matches, a new person record is created that uses the
    given string as surname — this keeps free-text issues traceable and
    makes name lookups (Tauschen, Personen-Historie) possible.
    """
    target = " ".join((name or "").split())
    for p in db.query(models.Person).all():
        if p.full_name.strip().lower() == target.lower():
            return p
    person = models.Person(surname=target)
    db.add(person)
    db.commit()
    db.refresh(person)
    return person


def issue_band(
    db: Session,
    band_id: int,
    user_id: int,
    person: Optional[models.Person] = None,
    person_name: Optional[str] = None,
) -> models.Issue:
    band = get_band(db, band_id)
    if band.status != BAND_AVAILABLE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Band ist nicht verfügbar (Status: {band.status})",
        )
    if person is None and person_name:
        person = _resolve_person_by_name(db, person_name)
    if person is None:
        raise HTTPException(status_code=400, detail="Person ist erforderlich")
    issue = _log(db, band, user_id, "ISSUE", person=person, person_name=person_name)
    band.status = BAND_ISSUED
    band.person_id = person.id
    band.issued_date = issue.timestamp
    band.returned_date = None
    db.commit()
    db.refresh(issue)
    return issue


def return_band(db: Session, band_id: int, user_id: int) -> models.Issue:
    band = get_band(db, band_id)
    if band.status != BAND_ISSUED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Band ist nicht ausgegeben",
        )
    person = _person_of_band(db, band)
    ret = _log(db, band, user_id, "RETURN", person=person)
    band.status = BAND_AVAILABLE
    band.person_id = None
    band.returned_date = ret.timestamp
    db.commit()
    db.refresh(ret)
    return ret


def reserve_band(
    db: Session, band_id: int, user_id: int, person: models.Person
) -> models.Issue:
    band = get_band(db, band_id)
    if band.status != BAND_AVAILABLE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Band ist nicht verfügbar (Status: {band.status})",
        )
    issue = _log(db, band, user_id, "RESERVE", person=person)
    band.status = BAND_RESERVED
    band.person_id = person.id
    db.commit()
    db.refresh(issue)
    return issue


def cancel_reserve(db: Session, band_id: int, user_id: int) -> models.Issue:
    band = get_band(db, band_id)
    if band.status != BAND_RESERVED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Band ist nicht reserviert",
        )
    person = _person_of_band(db, band)
    issue = _log(db, band, user_id, "CANCEL_RESERVE", person=person)
    band.status = BAND_AVAILABLE
    band.person_id = None
    db.commit()
    db.refresh(issue)
    return issue


def lose_band(db: Session, band_id: int, user_id: int) -> models.Issue:
    """Mark an issued band as lost (Verlust)."""
    band = get_band(db, band_id)
    if band.status != BAND_ISSUED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nur ausgegebene Bänder können als verloren markiert werden",
        )
    person = _person_of_band(db, band)
    issue = _log(db, band, user_id, "LOSS", person=person)
    band.status = BAND_LOST
    db.commit()
    db.refresh(issue)
    return issue


def restore_band(db: Session, band_id: int, user_id: int) -> models.Issue:
    """Restore a band that was marked as lost.

    If the band was issued to a person when it was lost, it goes back to
    ``ausgegeben`` for the same person; otherwise it becomes available.
    """
    band = get_band(db, band_id)
    if band.status != BAND_LOST:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Band ist nicht als verloren markiert",
        )
    person = _person_of_band(db, band)
    issue = _log(db, band, user_id, "RESTORE", person=person)
    if person and band.issued_date is not None:
        band.status = BAND_ISSUED
    else:
        band.status = BAND_AVAILABLE
        band.person_id = None
    db.commit()
    db.refresh(issue)
    return issue


def swap_bands(
    db: Session,
    band_id: int,
    target_band_id: int,
    user_id: int,
) -> dict:
    """Swap two bands of the same person (e.g. 50 → 811).

    The first band must be issued to a person; the target band must be
    available.  Result: the target band is issued to the same person, the
    first band becomes available again.
    """
    if band_id == target_band_id:
        raise HTTPException(status_code=400, detail="Zwei verschiedene Bänder erforderlich")
    band = get_band(db, band_id)
    target = get_band(db, target_band_id)
    if band.status != BAND_ISSUED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Band ist nicht ausgegeben – Tausch nicht möglich",
        )
    if target.status != BAND_AVAILABLE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ziel-Band ist nicht verfügbar (Status: %s)" % target.status,
        )
    person = _person_of_band(db, band)
    if person is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Band ist nicht einer Person zugeordnet – Tausch nicht möglich",
        )
    out = _log(db, band, user_id, "SWAP_OUT", person=person)
    band.status = BAND_AVAILABLE
    band.person_id = None
    band.returned_date = out.timestamp
    new_issue = _log(db, target, user_id, "SWAP_IN", person=person)
    target.status = BAND_ISSUED
    target.person_id = person.id
    target.issued_date = new_issue.timestamp
    target.returned_date = None
    db.commit()
    return {"band_id": band.id, "target_band_id": target.id, "person_id": person.id}


def _person_of_band(db: Session, band: models.Band) -> Optional[models.Person]:
    if band.person_id is None:
        return None
    return db.get(models.Person, band.person_id)


# ---------------------------------------------------------------------------
# History
# ---------------------------------------------------------------------------

def get_band_history(db: Session, band_id: int) -> List[dict]:
    """Return the audit trail of a band (newest first)."""
    get_band(db, band_id)
    issues = (
        db.query(models.Issue)
        .filter(models.Issue.band_id == band_id)
        .order_by(models.Issue.timestamp.desc(), models.Issue.id.desc())
        .all()
    )
    return [_issue_dict(i) for i in issues]


def get_person_history(db: Session, person_id: int) -> List[dict]:
    """Return all audit entries where the person was involved."""
    get_person(db, person_id)
    issues = (
        db.query(models.Issue)
        .filter(models.Issue.person_id == person_id)
        .order_by(models.Issue.timestamp.desc(), models.Issue.id.desc())
        .all()
    )
    return [_issue_dict(i) for i in issues]


def _issue_dict(issue: models.Issue) -> dict:
    return {
        "id": issue.id,
        "band_id": issue.band_id,
        "band_number": issue.band.number if issue.band else None,
        "user_id": issue.user_id,
        "username": issue.user.username if issue.user else None,
        "action": issue.action,
        "person_id": issue.person_id,
        "person_name": issue.person_name,
        "timestamp": issue.timestamp,
    }


def get_person_bands(db: Session, person_id: int) -> List[models.Band]:
    """Bands currently linked to the person (issued or reserved)."""
    get_person(db, person_id)
    return (
        db.query(models.Band)
        .filter(
            models.Band.person_id == person_id,
            models.Band.status.in_([BAND_ISSUED, BAND_RESERVED]),
        )
        .order_by(models.Band.number)
        .all()
    )


# ---------------------------------------------------------------------------
# Persons
# ---------------------------------------------------------------------------

def create_person(
    db: Session,
    surname: str,
    given_name: Optional[str] = None,
    uid: Optional[str] = None,
    birthdate: Optional[date] = None,
    gender: Optional[str] = None,
    user_account_id: Optional[str] = None,
    username: Optional[str] = None,
    email: Optional[str] = None,
    phone: Optional[str] = None,
    plz: Optional[str] = None,
    ort: Optional[str] = None,
) -> models.Person:
    plz, ort = validate_person_location(db, plz, ort)
    person = models.Person(
        surname=surname,
        given_name=given_name,
        # Leerer String als UID -> NULL: SQLite zählt '' bei UNIQUE-Indizes als
        # Wert, sonst würde die zweite Person ohne UID mit 500 abgewiesen.
        uid=uid or None,
        birthdate=birthdate,
        gender=gender,
        user_account_id=user_account_id,
        username=username,
        email=validate_email(email),
        phone=normalize_phone(phone),
        plz=plz,
        ort=ort,
    )
    db.add(person)
    db.commit()
    db.refresh(person)
    return person


def upsert_person(
    db: Session,
    surname: str,
    given_name: Optional[str] = None,
    uid: Optional[str] = None,
    birthdate: Optional[date] = None,
    gender: Optional[str] = None,
    user_account_id: Optional[str] = None,
    username: Optional[str] = None,
    email: Optional[str] = None,
    phone: Optional[str] = None,
    plz: Optional[str] = None,
    ort: Optional[str] = None,
) -> "tuple[models.Person, bool]":
    """Create a person, or update the existing one when ``uid`` matches."""
    existing = None
    if uid:
        existing = db.query(models.Person).filter(models.Person.uid == uid).first()
    if existing:
        person = existing
        person.surname = surname
        if given_name is not None:
            person.given_name = given_name
        if birthdate is not None:
            person.birthdate = birthdate
        if gender is not None:
            person.gender = gender
        if user_account_id is not None:
            person.user_account_id = user_account_id
        if username is not None:
            person.username = username
        if email is not None:
            person.email = validate_email(email)
        if phone is not None:
            person.phone = normalize_phone(phone)
        if plz is not None or ort is not None:
            person.plz, person.ort = validate_person_location(
                db,
                plz if plz is not None else person.plz,
                ort if ort is not None else person.ort,
            )
        db.commit()
        db.refresh(person)
        return person, False
    person = create_person(
        db,
        surname=surname,
        given_name=given_name,
        uid=uid,
        birthdate=birthdate,
        gender=gender,
        user_account_id=user_account_id,
        username=username,
        email=email,
        phone=phone,
        plz=plz,
        ort=ort,
    )
    return person, True



def get_all_persons(db: Session) -> List[models.Person]:
    return db.query(models.Person).order_by(models.Person.surname, models.Person.given_name).all()


def get_person(db: Session, person_id: int) -> models.Person:
    person = db.query(models.Person).filter(models.Person.id == person_id).first()
    if not person:
        raise HTTPException(status_code=404, detail="Person nicht gefunden")
    return person


def get_person_by_uid(db: Session, uid: str) -> Optional[models.Person]:
    return db.query(models.Person).filter(models.Person.uid == uid).first()


def find_person_by_username(db: Session, username: Optional[str]) -> Optional[models.Person]:
    """Person zum Benutzernamen finden (optionale Verbindung zwischen
    Benutzerverwaltung und Personen, Stichwort „Account-Name“).

    Verknüpfung für die Rolle ``selfservice`` und für OAuth-Neuanlagen:
    ``Person.username`` (DLRG-Account) wird case-insensitive mit dem
    Benutzernamen verglichen.
    """
    username = (username or "").strip()
    if not username:
        return None
    return (
        db.query(models.Person)
        .filter(func.lower(models.Person.username) == username.lower())
        .first()
    )


def update_person(
    db: Session,
    person_id: int,
    surname: Optional[str] = None,
    given_name: Optional[str] = None,
    uid: Optional[str] = None,
    birthdate: Optional[date] = None,
    gender: Optional[str] = None,
    user_account_id: Optional[str] = None,
    username: Optional[str] = None,
    email: Optional[str] = None,
    phone: Optional[str] = None,
    plz: Optional[str] = None,
    ort: Optional[str] = None,
) -> models.Person:
    person = get_person(db, person_id)
    if surname is not None:
        person.surname = surname
    if given_name is not None:
        person.given_name = given_name
    if uid is not None:
        # s. create_person: '' -> NULL (UNIQUE-Index zählt leeren String als Wert)
        person.uid = uid or None
    if birthdate is not None:
        person.birthdate = birthdate
    if gender is not None:
        person.gender = gender
    if user_account_id is not None:
        person.user_account_id = user_account_id
    if username is not None:
        person.username = username
    if email is not None:
        person.email = validate_email(email)
    if phone is not None:
        person.phone = normalize_phone(phone)
    if plz is not None or ort is not None:
        person.plz, person.ort = validate_person_location(
            db,
            plz if plz is not None else person.plz,
            ort if ort is not None else person.ort,
        )
    db.commit()
    db.refresh(person)
    return person


def delete_person(db: Session, person_id: int) -> None:
    person = get_person(db, person_id)
    open_bands = db.query(models.Band).filter(
        models.Band.person_id == person_id,
        models.Band.status.in_([BAND_ISSUED, BAND_RESERVED, BAND_LOST]),
    ).first()
    if open_bands:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Person hat noch Bänder in Verwendung (ausgegeben/reserviert/verloren) und kann nicht gelöscht werden",
        )
    for member in db.query(models.TrainingGroupMember).filter(
        models.TrainingGroupMember.person_id == person_id
    ).all():
        db.delete(member)
    db.delete(person)
    db.commit()


def _touch_export_meta(db: Session) -> None:
    meta = db.query(models.ExportMeta).filter(models.ExportMeta.id == 1).first()
    if not meta:
        meta = models.ExportMeta(id=1, last_change=datetime.utcnow())
        db.add(meta)
    else:
        meta.last_change = datetime.utcnow()
    db.flush()


# ---------------------------------------------------------------------------
# Training groups
# ---------------------------------------------------------------------------

def create_training_group(db: Session, name: str) -> models.TrainingGroup:
    name = name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name des Vereins ist erforderlich")
    existing = db.query(models.TrainingGroup).filter(models.TrainingGroup.name == name).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Gruppenname bereits vergeben",
        )
    group = models.TrainingGroup(name=name)
    db.add(group)
    db.commit()
    db.refresh(group)
    return group


def get_all_training_groups(db: Session) -> List[models.TrainingGroup]:
    return (
        db.query(models.TrainingGroup)
        .order_by(models.TrainingGroup.name)
        .all()
    )


def get_training_group(db: Session, group_id: int) -> models.TrainingGroup:
    group = db.query(models.TrainingGroup).filter(models.TrainingGroup.id == group_id).first()
    if not group:
        raise HTTPException(status_code=404, detail="Trainingsgruppe nicht gefunden")
    return group


def update_training_group(db: Session, group_id: int, name: str) -> models.TrainingGroup:
    group = get_training_group(db, group_id)
    name = name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name der Gruppe ist erforderlich")
    other = (
        db.query(models.TrainingGroup)
        .filter(models.TrainingGroup.name == name, models.TrainingGroup.id != group_id)
        .first()
    )
    if other:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Gruppenname bereits vergeben",
        )
    group.name = name
    db.commit()
    db.refresh(group)
    return group


def delete_training_group(db: Session, group_id: int) -> None:
    group = get_training_group(db, group_id)
    db.delete(group)
    db.commit()


def add_group_member(db: Session, group_id: int, person_id: int) -> models.TrainingGroupMember:
    group = get_training_group(db, group_id)
    person = get_person(db, person_id)
    existing = (
        db.query(models.TrainingGroupMember)
        .filter(
            models.TrainingGroupMember.group_id == group.id,
            models.TrainingGroupMember.person_id == person.id,
        )
        .first()
    )
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Person ist bereits Mitglied der Gruppe",
        )
    member = models.TrainingGroupMember(group_id=group.id, person_id=person.id)
    db.add(member)
    db.commit()
    db.refresh(member)
    return member


def remove_group_member(db: Session, group_id: int, person_id: int) -> None:
    group = get_training_group(db, group_id)
    get_person(db, person_id)
    member = (
        db.query(models.TrainingGroupMember)
        .filter(
            models.TrainingGroupMember.group_id == group.id,
            models.TrainingGroupMember.person_id == person_id,
        )
        .first()
    )
    if not member:
        raise HTTPException(status_code=404, detail="Person ist nicht Mitglied der Gruppe")
    db.delete(member)
    db.commit()


# ---------------------------------------------------------------------------
# Export helpers (used by the scheduler)
# ---------------------------------------------------------------------------

def generate_export_data(db: Session) -> List[dict]:
    """Return a list of dicts with the current status of every band.

    Each dict contains ``band_number``, ``status``, ``issued`` (bool, kept
    for backward compatibility), person data and the issue/return dates.
    This structure can be serialized directly to JSON or CSV.
    """
    from datetime import date as _date

    data = []
    for band in db.query(models.Band).order_by(models.Band.number).all():
        person = _person_of_band(db, band)
        issued = band.status == BAND_ISSUED
        data.append(
            {
                "band_number": band.number,
                "status": band.status,
                "issued": issued,
                "person_id": person.id if person else None,
                "person_name": (person.full_name if person else ""),
                "person_birthdate": person.birthdate.isoformat() if (person and person.birthdate) else "",
                "person_gender": person.gender if (person and person.gender) else "",
                "person_phone": person.phone if (person and person.phone) else "",
                "issued_date": band.issued_date.isoformat(sep=" ", timespec="seconds") if band.issued_date else "",
                "returned_date": band.returned_date.isoformat(sep=" ", timespec="seconds") if band.returned_date else "",
            }
        )
    return data


# ---------------------------------------------------------------------------
# Settings (Punkt 43)
# ---------------------------------------------------------------------------

def get_all_settings(db: Session) -> dict:
    """Return all settings as ``{key: decoded_value}``."""
    result = {}
    for setting in db.query(models.Setting).all():
        try:
            result[setting.key] = json.loads(setting.value)
        except (ValueError, TypeError):
            result[setting.key] = setting.value
    return result


def get_setting_value(db: Session, key: str):
    """Return the decoded value of a single setting (``None`` if unset)."""
    setting = db.query(models.Setting).filter(models.Setting.key == key).first()
    if not setting:
        return None
    try:
        return json.loads(setting.value)
    except (ValueError, TypeError):
        return setting.value


def update_settings(db: Session, settings: dict) -> dict:
    """Create or update settings in a single commit.

    Secrets (values that are ``None`` or empty string in the request and
    exist in the database) are left unchanged unless the caller explicitly
    passes ``None`` to reset them.  For simplicity we treat:

    * value ``None`` in the dict → store JSON ``null`` (secret cleared),
    * value ``""`` in the dict   → leave existing value unchanged (secret kept),
    * any other value            → stored as JSON.
    """
    for key, value in settings.items():
        if not isinstance(key, str) or not key:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Ungültiger Einstellungs-Key")
        existing = db.query(models.Setting).filter(models.Setting.key == key).first()
        if value == "" and existing is not None:
            # Secret left unchanged (empty string = "unchanged" convention)
            continue
        encoded = json.dumps(value)
        if existing is None:
            db.add(models.Setting(key=key, value=encoded, updated_at=datetime.utcnow()))
        else:
            existing.value = encoded
            existing.updated_at = datetime.utcnow()
    db.commit()
    return get_all_settings(db)


# ---------------------------------------------------------------------------
# Audit log (Punkt 44)
# ---------------------------------------------------------------------------

def add_audit_log(
    db: Session,
    action: str,
    user_id: Optional[int] = None,
    entity: Optional[str] = None,
    entity_id: Optional[int] = None,
    detail: Optional[dict] = None,
    ip: Optional[str] = None,
) -> models.AuditLog:
    """Append an entry to the audit log (does not commit – caller commits).

    Runde 6 (Punkt 36): gibt den Eintrag zurück, damit die Aufrufer die
    Eintrags-ID für „Rückgängig" verwenden können.
    """
    entry = models.AuditLog(
        ts=datetime.utcnow(),
        user_id=user_id,
        action=action,
        entity=entity,
        entity_id=entity_id,
        detail=json.dumps(detail, ensure_ascii=False) if detail is not None else None,
        ip=ip,
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry


def get_audit_log(
    db: Session,
    entity: Optional[str] = None,
    action: Optional[str] = None,
    user: Optional[str] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    limit: int = 50,
    offset: int = 0,
) -> dict:
    """Return a paginated, filtered slice of the audit log."""
    query = db.query(models.AuditLog)
    if entity:
        query = query.filter(models.AuditLog.entity == entity)
    if action:
        query = query.filter(models.AuditLog.action == action)
    if user:
        user_sub = (
            db.query(models.User.id).filter(models.User.username == user).subquery()
        )
        query = query.filter(models.AuditLog.user_id.in_(user_sub))
    if date_from:
        query = query.filter(models.AuditLog.ts >= datetime.combine(date_from, datetime.min.time()))
    if date_to:
        query = query.filter(models.AuditLog.ts < datetime.combine(date_to + date.resolution, datetime.min.time()))

    total = query.count()
    rows = (
        query.order_by(models.AuditLog.ts.desc(), models.AuditLog.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    user_ids = {row.user_id for row in rows if row.user_id is not None}
    username_map = {}
    if user_ids:
        for uid, uname in db.query(models.User.id, models.User.username).filter(models.User.id.in_(user_ids)).all():
            username_map[uid] = uname

    items = []
    for row in rows:
        detail = None
        if row.detail:
            try:
                detail = json.loads(row.detail)
            except (ValueError, TypeError):
                detail = {"raw": row.detail}
        items.append(
            {
                "id": row.id,
                "ts": row.ts,
                "user_id": row.user_id,
                "username": username_map.get(row.user_id) if row.user_id is not None else None,
                "action": row.action,
                "entity": row.entity,
                "entity_id": row.entity_id,
                "detail": detail,
                "ip": row.ip,
            }
        )
    return {"items": items, "total": total, "limit": limit, "offset": offset}


# ---------------------------------------------------------------------------
# In-App-Benachrichtigungszentrum (Runde 3, Punkt 7)
# ---------------------------------------------------------------------------

def add_notification(
    db: Session,
    type: str,
    message: str,
    user_id: Optional[int] = None,
) -> models.Notification:
    """In-App-Benachrichtigung anlegen (``user_id=None`` = alle Admins)."""
    note = models.Notification(
        ts=datetime.utcnow(),
        user_id=user_id,
        type=type,
        message=message,
        read=False,
    )
    db.add(note)
    db.commit()
    db.refresh(note)
    return note


def _notification_visibility(db: Session, user_id: Optional[int], is_admin: bool):
    """Sichtbarkeitsfilter: eigene Benachrichtigungen oder (für Admins)
    die globalen (``user_id IS NULL``)."""
    query = db.query(models.Notification)
    if is_admin:
        query = query.filter(
            (models.Notification.user_id == user_id)
            | (models.Notification.user_id.is_(None))
        )
    else:
        query = query.filter(models.Notification.user_id == user_id)
    return query


def get_notifications(
    db: Session,
    user_id: Optional[int],
    is_admin: bool = False,
    unread_only: bool = False,
    limit: int = 50,
    offset: int = 0,
) -> dict:
    """Paginierte Benachrichtigungen (neueste zuerst) + ungelesen-Zähler."""
    query = _notification_visibility(db, user_id, is_admin)
    if unread_only:
        query = query.filter(models.Notification.read.is_(False))
    total = query.count()
    rows = (
        query.order_by(models.Notification.ts.desc(), models.Notification.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    unread = (
        _notification_visibility(db, user_id, is_admin)
        .filter(models.Notification.read.is_(False))
        .count()
    )
    return {
        "items": [
            {
                "id": row.id,
                "ts": row.ts,
                "user_id": row.user_id,
                "type": row.type,
                "message": row.message,
                "read": bool(row.read),
            }
            for row in rows
        ],
        "total": total,
        "limit": limit,
        "offset": offset,
        "unread": unread,
    }


def count_unread_notifications(db: Session, user_id: Optional[int], is_admin: bool = False) -> int:
    return (
        _notification_visibility(db, user_id, is_admin)
        .filter(models.Notification.read.is_(False))
        .count()
    )


def mark_all_notifications_read(db: Session, user_id: Optional[int], is_admin: bool = False) -> int:
    """Alle sichtbaren ungelesenen Benachrichtigungen als gelesen markieren."""
    count = (
        _notification_visibility(db, user_id, is_admin)
        .filter(models.Notification.read.is_(False))
        .count()
    )
    if count:
        _notification_visibility(db, user_id, is_admin).filter(
            models.Notification.read.is_(False)
        ).update({models.Notification.read: True}, synchronize_session=False)
        db.commit()
    return count


def delete_notification(db: Session, notification_id: int, user_id: Optional[int], is_admin: bool = False) -> bool:
    """Eine Benachrichtigung löschen (nur wenn für den Nutzer sichtbar)."""
    note = (
        _notification_visibility(db, user_id, is_admin)
        .filter(models.Notification.id == notification_id)
        .first()
    )
    if note is None:
        return False
    db.delete(note)
    db.commit()
    return True


# ---------------------------------------------------------------------------
# Rückgabe-Erinnerung (Runde 3, Punkt 3)
# ---------------------------------------------------------------------------

def last_issue_for_band(db: Session, band_id: int) -> Optional[models.Issue]:
    """Letzter History-Eintrag (beliebige Aktion) eines Bändchens."""
    return (
        db.query(models.Issue)
        .filter(models.Issue.band_id == band_id)
        .order_by(models.Issue.timestamp.desc(), models.Issue.id.desc())
        .first()
    )


def set_reminder_sent(db: Session, issue_id: int) -> None:
    """``issues.reminder_sent_at`` auf jetzt setzen (Duplikat-Schutz)."""
    issue = db.query(models.Issue).filter(models.Issue.id == issue_id).first()
    if issue is not None:
        issue.reminder_sent_at = datetime.utcnow()
        db.commit()


# ---------------------------------------------------------------------------
# Runde 6: globale Suche, Rückgängig, „Falsches Bändchen" (Punkte 34, 36, 37)
# ---------------------------------------------------------------------------

def search_all(db: Session, q: str, limit: int = 10) -> dict:
    """Teiltreffer-basierte globale Suche (Punkt 34), gruppiert nach Typ.

    Durchsucht Personen (Name, Vorname, E-Mail, Telefon), Bändchen
    (Nummer, Nummernkreis-Name) und Ereignisse (Person + Bändchen-Nummer).
    ``limit`` gilt je Gruppe.  Wie groß die Datenbasis auch ist –
    ``LIKE``/``ILIKE`` ist auf dieser Größenordnung problemlos
    index-freundlich genug.
    """
    q = (q or "").strip()
    like = f"%{q}%"

    person_rows = (
        db.query(models.Person)
        .filter(
            or_(
                models.Person.surname.ilike(like),
                models.Person.given_name.ilike(like),
                models.Person.email.ilike(like),
                models.Person.phone.ilike(like),
            )
        )
        .order_by(models.Person.surname, models.Person.given_name, models.Person.id)
        .limit(limit)
        .all()
    )

    band_rows = (
        db.query(models.Band)
        .outerjoin(models.NumberRange, models.Band.range_id == models.NumberRange.id)
        .filter(
            or_(
                models.Band.number.like(like),
                models.NumberRange.name.ilike(like),
            )
        )
        .order_by(models.Band.number, models.Band.id)
        .limit(limit)
        .all()
    )

    event_rows = (
        db.query(models.Issue)
        .outerjoin(models.Band, models.Issue.band_id == models.Band.id)
        .filter(
            or_(
                models.Issue.person_name.ilike(like),
                models.Band.number.like(like),
            )
        )
        .order_by(models.Issue.timestamp.desc(), models.Issue.id.desc())
        .limit(limit)
        .all()
    )

    return {
        "q": q,
        "persons": [
            {"id": p.id, "name": p.full_name, "email": p.email, "phone": p.phone}
            for p in person_rows
        ],
        "bands": [
            {
                "id": b.id,
                "number": b.number,
                "status": b.status,
                "person_name": b.person.full_name if b.person is not None else None,
                "range_name": b.range.name if b.range is not None else None,
            }
            for b in band_rows
        ],
        "events": [
            {
                "id": i.id,
                "action": i.action,
                "person_name": i.person_name,
                "band_number": i.band.number if i.band is not None else None,
                "timestamp": i.timestamp,
            }
            for i in event_rows
        ],
    }


def get_audit_entry(db: Session, audit_id: int) -> Optional[models.AuditLog]:
    """Einzelnen Audit-Log-Eintrag laden (für Undo-Prüfung, Punkt 36)."""
    return db.query(models.AuditLog).filter(models.AuditLog.id == audit_id).first()


def is_action_undone(db: Session, action_id: int) -> bool:
    """Prüft, ob für einen Audit-Eintrag bereits ein Undo-Eintrag existiert."""
    return (
        db.query(models.AuditLog)
        .filter(
            models.AuditLog.action == "undo",
            models.AuditLog.entity == "audit_log",
            models.AuditLog.entity_id == action_id,
        )
        .count()
        > 0
    )


def wrong_band_correction(
    db: Session,
    band_id: int,
    correct_band_id: int,
    user_id: int,
) -> dict:
    """„Falsches Bändchen"-Korrektur (Punkt 37).

    Das falsch ausgegebene Bändchen (``band_id``, muss ausgegeben sein) wird
    zurückgenommen und das korrekt gemeinte Bändchen (``correct_band_id``,
    muss verfügbar sein) an dieselbe Person ausgegeben.  Beide Schritte
    laufen über die bestehende Issue/Return-Logik, sodass der Verlauf
    (Statistik) konsistent bleibt.
    """
    if band_id == correct_band_id:
        raise HTTPException(status_code=400, detail="Zwei verschiedene Bänder erforderlich")
    band = get_band(db, band_id)
    correct = get_band(db, correct_band_id)
    if band.status != BAND_ISSUED:
        raise HTTPException(
            status_code=400,
            detail="Ursprungsbändchen ist nicht ausgegeben – Korrektur nicht möglich",
        )
    if correct.status != BAND_AVAILABLE:
        raise HTTPException(
            status_code=400,
            detail="Ziel-Bändchen ist nicht verfügbar (Status: %s)" % correct.status,
        )
    person = _person_of_band(db, band)
    if person is None:
        raise HTTPException(
            status_code=400,
            detail="Ursprungsbändchen ist nicht einer Person zugeordnet – Korrektur nicht möglich",
        )
    # Falsch ausgegebenes Band zurücknehmen, korrekt gemeintes ausgeben.
    # Beide Schritte laufen über die bestehende Issue/Return-Logik, damit
    # der Verlauf (Statistik) konsistent bleibt.
    return_band(db, band_id, user_id)
    issue_band(db, correct_band_id, user_id, person=person)
    return {"band_id": band.id, "correct_band_id": correct.id, "person_id": person.id}


# ---------------------------------------------------------------------------
# Idempotenz for offline sync (Runde 7, Punkt 35)
# ---------------------------------------------------------------------------

def get_idempotency(db: Session, key: str) -> Optional[models.IdempotencyKey]:
    """Liefert den gespeicherten Idempotenzschlüssel (falls nicht abgelaufen)."""
    return db.query(models.IdempotencyKey).filter(models.IdempotencyKey.key == key).first()


def store_idempotency(
    db: Session,
    key: str,
    status_code: int,
    response_body: str,
    ttl_seconds: float,
) -> None:
    """Speichert einen verarbeiteten Idempotenzschlüssel (mit TTL).

    Zusammen mit dem TTL-Aufäumen bleibt die Tabelle klein; abgelaufene
    Schlüssel werden beim nächsten Speichern entfernt.
    """
    now = time.time()
    # Abgelaufene Schlüssel wegwerfen (lazy, hält die Tabelle klein).
    db.query(models.IdempotencyKey).filter(models.IdempotencyKey.ts < now - ttl_seconds).delete()
    existing = db.query(models.IdempotencyKey).filter(models.IdempotencyKey.key == key).first()
    if existing is not None:
        # Gleicher Schlüssel erneut (Race) → ersten Stand behalten.
        return
    db.add(
        models.IdempotencyKey(
            key=key,
            ts=now,
            response_body=response_body,
            status_code=status_code,
        )
    )
    db.commit()


