"""SQLAlchemy models and Pydantic schemas for the application.

All tables are defined in a single SQLite file (``data.db``).

Band status model
-----------------
Each band has a ``status`` column with one of the values from
:data:`BAND_STATUSES`:

* ``verfügbar``   – available, can be issued
* ``reserviert``  – reserved for a person
* ``ausgegeben``  – issued to a person
* ``verlust``     – reported lost

Every action (issue, return, reserve, cancel reservation, loss, restore,
swap) is additionally logged in the ``issues`` table as an audit trail /
history.
"""

import json
from datetime import datetime, date
from typing import Optional, List

from sqlalchemy import (
    Boolean,
    Column,
    Float,
    Integer,
    String,
    Text,
    Date,
    DateTime,
    ForeignKey,
    CheckConstraint,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship, declarative_base
from pydantic import BaseModel, Field, ConfigDict, field_validator, model_validator

Base = declarative_base()

# Valid values for ``Band.status`` (German, as shown in the UI)
BAND_STATUSES = ["verfügbar", "reserviert", "ausgegeben", "verlust"]


# ---------------------------------------------------------------------------
# Database tables
# ---------------------------------------------------------------------------

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, nullable=False, index=True)
    password_hash = Column(String, nullable=False)
    # Rollen (Punkt 10): "admin" (alles), "staff" (Tresen-Workflows, Personen
    # anlegen/bearbeiten, Import), "readonly" (nur Lesen). Legacy-Wert "user"
    # wird beim Start auf "staff" migriert (siehe _apply_migration in main.py).
    role = Column(String, nullable=False)
    # TOTP-Secret für Zwei-Faktor-Authentisierung (Punkt 9); NULL = deaktiviert
    totp_secret = Column(String, nullable=True)

    issues = relationship("Issue", back_populates="user")

    @property
    def totp_enabled(self) -> bool:
        return bool(self.totp_secret)


class UserIdentity(Base):
    """Verknüpfung eines lokalen Users mit einem externen OIDC-Identität
    (Punkt 8). ``provider`` ist der slugifyte Issuer-Host (z. B.
    ``iam.dlrg.net``), ``subject`` das stabile OIDC-``sub``-Kennung."""
    __tablename__ = "user_identities"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    provider = Column(String, nullable=False)
    subject = Column(String, nullable=False)
    email = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("provider", "subject", name="uq_identity_provider_subject"),
    )

    user = relationship("User")


class NumberRange(Base):
    __tablename__ = "number_ranges"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=True)
    range_start = Column(Integer, nullable=False)
    range_end = Column(Integer, nullable=False)
    valid_until = Column(Date, nullable=False, default=date(9999, 12, 31))
    color = Column(String, nullable=True)  # hex color, e.g. "#123456"
    entry_times = Column(String, nullable=True)  # JSON list of "HH:MM"
    note = Column(String, nullable=True)

    __table_args__ = (
        CheckConstraint("range_start <= range_end", name="ck_range_start_end"),
    )

    bands = relationship("Band", back_populates="range")

    def get_entry_times(self) -> List[str]:
        """Return the entry times as a list (JSON column)."""
        if not self.entry_times:
            return []
        try:
            value = json.loads(self.entry_times)
            return value if isinstance(value, list) else []
        except ValueError:
            return []


class AreaCode(Base):
    """Deutsche Ortsnetzkennzahl (Vorwahl) ohne führende Landeskennzahl.

    Wird per opt-in-Sync von der Bundesnetzagentur (OZRNB-Liste) befüllt
    (siehe ``geodata.py``); ohne Sync bleibt die Tabelle leer und die
    Vorwahl-Prüfung bleibt strukturell (siehe ``phonedata.py``).
    """
    __tablename__ = "area_codes"
    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, unique=True, nullable=False, index=True)  # z. B. "201" (= 0201 Essen)
    name = Column(String, nullable=True)                            # Ortsnetzname, z. B. "Essen"


class PlzOrt(Base):
    """Postleitzahl → Ort-Zuordnung (GeoNames „DE.zip“, CC BY 4.0).

    ``plz`` bleibt bewusst String (führende Nullen, z. B. "01945").
    Wird per opt-in-Sync befüllt (siehe ``geodata.py``).
    """
    __tablename__ = "plz_orte"
    id = Column(Integer, primary_key=True, index=True)
    plz = Column(String, nullable=False, index=True)   # 5-stellig, als String (leading zeros!)
    ort = Column(String, nullable=False)               # Ortsname
    bundesland = Column(String, nullable=True)         # admin name1 (z. B. "Brandenburg")


class Person(Base):
    """A person (club member / swimmer).

    Field mapping (CSV import column → attribute):
        DLRG-Manager-ID  → ``uid`` (Personen-ID-VMS, unique link key)
        DLRG-Account-Id  → ``user_account_id`` (User-Account-ID)
        DLRG-Account     → ``username`` (Username)
    """
    __tablename__ = "persons"
    id = Column(Integer, primary_key=True, index=True)
    uid = Column(String, unique=True, nullable=True, index=True)          # Personen-ID-VMS
    surname = Column(String, nullable=False)                              # Nachname
    given_name = Column(String, nullable=True)                            # Vorname
    birthdate = Column(Date, nullable=True)                               # Geb.-Datum
    gender = Column(String, nullable=True)                                # Geschlecht (Freitext)
    user_account_id = Column(String, nullable=True)                       # User-Account-ID
    username = Column(String, nullable=True)                              # Username
    email = Column(String, nullable=True)
    phone = Column(String, nullable=True)                                   # Telefon (international normalisiert)
    plz = Column(String, nullable=True)                                     # Postleitzahl (5-stellig, String)
    ort = Column(String, nullable=True)                                      # Ort/Ortsname

    bands = relationship("Band", back_populates="person")

    @property
    def full_name(self) -> str:
        return " ".join(part for part in (self.given_name, self.surname) if part).strip()


class Band(Base):
    __tablename__ = "bands"
    id = Column(Integer, primary_key=True, index=True)
    number = Column(Integer, unique=True, nullable=False, index=True)
    range_id = Column(Integer, ForeignKey("number_ranges.id"), nullable=False)
    status = Column(String, nullable=False, default="verfügbar")
    person_id = Column(Integer, ForeignKey("persons.id"), nullable=True)
    issued_date = Column(DateTime, nullable=True)
    returned_date = Column(DateTime, nullable=True)

    range = relationship("NumberRange", back_populates="bands")
    person = relationship("Person", back_populates="bands")
    issues = relationship("Issue", back_populates="band", order_by="Issue.timestamp")


class Issue(Base):
    """Audit entry for every band action (history).

    ``action`` is one of: ``ISSUE``, ``RETURN``, ``RESERVE``,
    ``CANCEL_RESERVE``, ``LOSS``, ``RESTORE``, ``SWAP_OUT``, ``SWAP_IN``.
    """
    __tablename__ = "issues"
    id = Column(Integer, primary_key=True, index=True)
    band_id = Column(Integer, ForeignKey("bands.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    action = Column(String, nullable=False)
    person_name = Column(String, nullable=False)
    person_id = Column(Integer, ForeignKey("persons.id"), nullable=True)
    timestamp = Column(DateTime, default=datetime.utcnow, nullable=False)
    # Runde 3 (Punkt 3): Zeitstempel der letzten Rückgabe-Erinnerung für
    # diese Ausgabe; verhindert Duplikate (erneute Erinnerung nach 7 Tagen).
    reminder_sent_at = Column(DateTime, nullable=True)

    band = relationship("Band", back_populates="issues")
    user = relationship("User", back_populates="issues")
    person = relationship("Person")


class TrainingGroup(Base):
    __tablename__ = "training_groups"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    members = relationship(
        "TrainingGroupMember",
        back_populates="group",
        cascade="all, delete-orphan",
    )


class TrainingGroupMember(Base):
    __tablename__ = "training_group_members"
    id = Column(Integer, primary_key=True, index=True)
    group_id = Column(Integer, ForeignKey("training_groups.id"), nullable=False)
    person_id = Column(Integer, ForeignKey("persons.id"), nullable=False)

    __table_args__ = (
        UniqueConstraint("group_id", "person_id", name="uq_group_person"),
    )

    group = relationship("TrainingGroup", back_populates="members")
    person = relationship("Person")


class ExportMeta(Base):
    __tablename__ = "export_meta"
    id = Column(Integer, primary_key=True, default=1)
    last_change = Column(DateTime, nullable=True)

    __table_args__ = (UniqueConstraint("id", name="uq_export_meta_id"),)


class Setting(Base):
    """Key/value settings stored as JSON text (item 43)."""
    __tablename__ = "settings"
    key = Column(String, primary_key=True)
    value = Column(Text, nullable=False)  # JSON-encoded
    updated_at = Column(DateTime, nullable=True)


class AuditLog(Base):
    """Audit trail for logins and all CUD operations (item 44)."""
    __tablename__ = "audit_log"
    id = Column(Integer, primary_key=True, index=True)
    ts = Column(DateTime, nullable=False, index=True)
    user_id = Column(Integer, nullable=True, index=True)
    action = Column(String, nullable=False, index=True)
    entity = Column(String, nullable=True)
    entity_id = Column(Integer, nullable=True)
    detail = Column(Text, nullable=True)  # JSON-encoded
    ip = Column(String, nullable=True)


class Notification(Base):
    """In-App-Benachrichtigungszentrum (Runde 3, Punkt 7).

    ``user_id`` ist ``NULL`` für Benachrichtigungen, die allen Admins
    gelten (Verlust, Erinnerung, Webhook-Fehler); sonst konkrete Nutzer.
    """
    __tablename__ = "notifications"
    id = Column(Integer, primary_key=True, index=True)
    ts = Column(DateTime, nullable=False, index=True)
    user_id = Column(Integer, nullable=True, index=True)
    type = Column(String, nullable=False, index=True)
    message = Column(Text, nullable=False)
    read = Column(Boolean, nullable=False, default=False)


class IdempotencyKey(Base):
    """Idempotenzschlüssel für Offline-Sync (Runde 7, Punkt 35).

    Der Client sendet bei Schreib-Operationen (Tresen-Workflows) einen
    ``Idempotency-Key``-Header mit; verarbeitete Schlüssel werden mit
    TTL gespeichert, sodass doppelte Sync-Anläufe (z. B. nach Abbruch
    während der Übertragung) keine Duplikate erzeugen.
    """
    __tablename__ = "idempotency_keys"
    key = Column(String, primary_key=True)
    ts = Column(Float, nullable=False, index=True)  # epoch seconds
    response_body = Column(Text, nullable=False)    # JSON der ersten Antwort
    status_code = Column(Integer, nullable=False, default=200)


# ---------------------------------------------------------------------------
# Pydantic schemas (used for request / response bodies)
# ---------------------------------------------------------------------------

class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"
    # TOTP-Zwei-Faktor (Punkt 9): bei gesetztem Secret liefert der
    # Passwort-Login nur noch ein ``pending_token``; das eigentliche
    # Access-Token gibt ``POST /api/login/totp`` nach Code-Prüfung zurück.
    pending_token: Optional[str] = None
    totp_required: bool = False
    totp_setup_required: bool = False


class UserCreate(BaseModel):
    username: str = Field(..., min_length=3, max_length=30)
    password: str = Field(..., min_length=5)
    # Legacy-Wert "user" wird zu "staff" normalisiert (Punkt 10);
    # "selfservice" sieht nur die eigene Person/das eigene Band.
    role: str = Field(..., pattern="^(admin|staff|readonly|selfservice|user)$")


class UserRead(BaseModel):
    id: int
    username: str
    role: str
    totp_enabled: bool = False

    model_config = ConfigDict(from_attributes=True)


class TotpEnrollOut(BaseModel):
    """Antwort auf den TOTP-Einrichtungsstart (Punkt 9)."""
    secret: str
    otpauth_uri: str
    qr_svg: str


class TotpEnrollStart(BaseModel):
    """Einrichtungsstart: per Pending-Token (Login-Flow) oder per
    Authorization-Header (Self-Service für angemeldete Nutzer)."""
    pending_token: Optional[str] = None


class TotpEnrollConfirm(BaseModel):
    """Einrichtung bestätigen: Code muss zum mitgeteilten Secret passen."""
    pending_token: Optional[str] = None
    secret: str = Field(..., min_length=8)
    code: str = Field(..., min_length=6, max_length=6)


class TotpCode(BaseModel):
    """Pending-Token + 6-stelliger TOTP-Code (Punkt 9)."""
    pending_token: str
    code: str = Field(..., min_length=6, max_length=6)


class NumberRangeCreate(BaseModel):
    name: Optional[str] = None
    range_start: int
    range_end: int
    valid_until: Optional[date] = None
    color: Optional[str] = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")
    entry_times: List[str] = []
    note: Optional[str] = None


class NumberRangeUpdate(BaseModel):
    name: Optional[str] = None
    range_start: Optional[int] = None
    range_end: Optional[int] = None
    valid_until: Optional[date] = None
    color: Optional[str] = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")
    entry_times: Optional[List[str]] = None
    note: Optional[str] = None


class NumberRangeRead(BaseModel):
    id: int
    name: Optional[str] = None
    range_start: int
    range_end: int
    valid_until: date
    color: Optional[str] = None
    entry_times: List[str] = []
    note: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)

    @field_validator("entry_times", mode="before")
    @classmethod
    def _parse_entry_times(cls, value):
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
                return parsed if isinstance(parsed, list) else []
            except ValueError:
                return []
        return value or []


class BandCreate(BaseModel):
    number: int
    range_id: int


class BandRead(BaseModel):
    id: int
    number: int
    range_id: int
    status: str = "verfügbar"
    person_id: Optional[int] = None
    person_name: Optional[str] = None
    issued: bool = False
    issued_date: Optional[datetime] = None
    returned_date: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)

    @model_validator(mode="after")
    def _derive_issued(self):
        """``issued`` spiegelt den Status ``ausgegeben`` (Abwärtskompatibilität)."""
        if self.issued is False:
            object.__setattr__(self, "issued", self.status == "ausgegeben")
        return self


class IssueCreate(BaseModel):
    """Payload for ``POST /api/bands/{id}/issue``.

    Either ``person_id`` (preferred, person from the person database) or a
    legacy free-text ``person_name`` may be supplied.
    """
    person_id: Optional[int] = None
    person_name: Optional[str] = None


class SwapCreate(BaseModel):
    target_band_id: int


class ReserveCreate(BaseModel):
    person_id: int


class PersonIssueCreate(BaseModel):
    """Issue an available band to a person (from the person view)."""

    band_id: int


class IssueRead(BaseModel):
    id: int
    band_id: int
    user_id: int
    action: str
    person_name: str
    person_id: Optional[int] = None
    username: Optional[str] = None
    timestamp: datetime
    # Runde 6 (Punkt 36): ID des Audit-Log-Eintrags dieser Aktion, damit
    # das Frontend „Rückgängig" innerhalb von 5 Minuten anbieten kann.
    audit_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)


class UndoRequest(BaseModel):
    """Body für ``POST /api/undo`` (Runde 6, Punkt 36)."""

    action_id: int  # ID des Audit-Log-Eintrags der rückgängig zu machenden Aktion


class WrongBandCreate(BaseModel):
    """Body für ``POST /api/bands/{id}/wrong-band`` (Runde 6, Punkt 37)."""

    correct_band_id: int
    reason: str


class SearchPersonHit(BaseModel):
    id: int
    name: str
    email: Optional[str] = None
    phone: Optional[str] = None


class SearchBandHit(BaseModel):
    id: int
    number: int
    status: str
    person_name: Optional[str] = None
    range_name: Optional[str] = None


class SearchEventHit(BaseModel):
    id: int
    action: str
    person_name: str
    band_number: Optional[int] = None
    timestamp: datetime


class SearchResults(BaseModel):
    """Gruppierte, paginierte Trefferliste der globalen Suche (Punkt 34)."""

    q: str
    persons: List[SearchPersonHit]
    bands: List[SearchBandHit]
    events: List[SearchEventHit]


class PersonCreate(BaseModel):
    uid: Optional[str] = None                 # Personen-ID-VMS
    surname: str = Field(..., min_length=1)   # Nachname (Pflichtfeld)
    given_name: Optional[str] = None          # Vorname
    birthdate: Optional[date] = None          # Geb.-Datum
    gender: Optional[str] = None              # Geschlecht
    user_account_id: Optional[str] = None     # User-Account-ID
    username: Optional[str] = None            # Username
    email: Optional[str] = None
    phone: Optional[str] = None               # Telefon (wird normalisiert)
    plz: Optional[str] = None                 # Postleitzahl (5-stellig)
    ort: Optional[str] = None                 # Ort/Ortsname


class PersonUpdate(BaseModel):
    uid: Optional[str] = None
    surname: Optional[str] = None
    given_name: Optional[str] = None
    birthdate: Optional[date] = None
    gender: Optional[str] = None
    user_account_id: Optional[str] = None
    username: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    plz: Optional[str] = None
    ort: Optional[str] = None


class PersonBandRead(BaseModel):
    """A band currently linked to a person (issued or reserved)."""
    id: int
    number: int
    status: str
    issued_date: Optional[datetime] = None


class PersonRead(BaseModel):
    id: int
    uid: Optional[str] = None
    surname: str
    given_name: Optional[str] = None
    birthdate: Optional[date] = None
    gender: Optional[str] = None
    user_account_id: Optional[str] = None
    username: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    plz: Optional[str] = None
    ort: Optional[str] = None
    warnings: List[str] = []
    full_name: str
    bands: List[PersonBandRead] = []

    model_config = ConfigDict(from_attributes=True)


class TrainingGroupCreate(BaseModel):
    name: str = Field(..., min_length=1)


class TrainingGroupMemberCreate(BaseModel):
    person_id: int


class TrainingGroupMemberRead(BaseModel):
    person_id: int
    person_name: Optional[str] = None


class TrainingGroupRead(BaseModel):
    id: int
    name: str
    members: List[TrainingGroupMemberRead] = []


# ---------------------------------------------------------------------------
# Settings (item 43)
# ---------------------------------------------------------------------------

class SettingUpdate(BaseModel):
    """PUT body for /api/settings – a flat mapping ``key -> value``.

    Secrets (e.g. SMTP password, Nextcloud token): an empty string means
    "leave unchanged", ``None`` means "reset to empty".
    """
    settings: dict = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Audit log (item 44)
# ---------------------------------------------------------------------------

class AuditLogRead(BaseModel):
    id: int
    ts: datetime
    user_id: Optional[int] = None
    username: Optional[str] = None
    action: str
    entity: Optional[str] = None
    entity_id: Optional[int] = None
    detail: Optional[dict] = None
    ip: Optional[str] = None


class AuditLogPage(BaseModel):
    items: List[AuditLogRead]
    total: int
    limit: int
    offset: int


class NotificationRead(BaseModel):
    """In-App-Benachrichtigung (Runde 3, Punkt 7)."""
    id: int
    ts: datetime
    user_id: Optional[int] = None
    type: str
    message: str
    read: bool


class NotificationPage(BaseModel):
    items: List[NotificationRead]
    total: int
    limit: int
    offset: int
    unread: int


class WebhookTarget(BaseModel):
    """Ein konfigurierter Webhook (Runde 3, Punkt 21)."""
    name: str = ""
    url: str
    events: List[str] = []
    secret: str = ""
