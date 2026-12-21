"""Entry point for the FastAPI application.

The file sets up the database engine, creates tables on first start, applies
additive migrations for pre-existing databases (``data.db``), registers the
router with all endpoints and launches the background export worker.
"""

import asyncio
import csv
import io
import json
import os
import xml.etree.ElementTree as ET
from datetime import date, datetime
from typing import Generator

import jwt
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from fastapi.staticfiles import StaticFiles
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import Session, sessionmaker

from . import auth, crud, i18n, models, scheduler
from .models import (
    AuditLogPage,
    AuditLogRead,
    BandCreate,
    BandRead,
    IssueCreate,
    IssueRead,
    NumberRangeCreate,
    NumberRangeRead,
    NumberRangeUpdate,
    PersonCreate,
    PersonIssueCreate,
    PersonRead,
    PersonUpdate,
    ReserveCreate,
    SettingUpdate,
    SwapCreate,
    Token,
    TrainingGroupCreate,
    TrainingGroupMemberCreate,
    TrainingGroupMemberRead,
    TrainingGroupRead,
    UserCreate,
    UserRead,
)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA_DIR = os.path.join(BASE_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)
SQLITE_PATH = os.path.join(BASE_DIR, "data", "data.db")
engine = create_engine(f"sqlite:///" + SQLITE_PATH, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Create tables if they do not exist yet
models.Base.metadata.create_all(bind=engine)


# ---------------------------------------------------------------------------
# Additive migration for pre-existing databases
# ---------------------------------------------------------------------------

def _apply_migration() -> None:
    """Bring an old ``data.db`` up to the current schema, in place.

    New columns are added with ``ALTER TABLE … ADD COLUMN`` (SQLite), new
    tables (training groups) have already been created by
    ``create_all`` above.  All steps are idempotent and never drop data.
    """
    insp = inspect(engine)
    tables = set(insp.get_table_names())

    def columns(table: str) -> set:
        try:
            return {c["name"] for c in insp.get_columns(table)}
        except Exception:
            return set()

    with engine.begin() as conn:
        # ---- number_ranges -------------------------------------------------
        if "number_ranges" in tables:
            cols = columns("number_ranges")
            for col, decl in (
                ("name", "VARCHAR"),
                ("color", "VARCHAR"),
                ("entry_times", "TEXT"),
                ("note", "TEXT"),
            ):
                if col not in cols:
                    conn.execute(text(f"ALTER TABLE number_ranges ADD COLUMN {col} {decl}"))

        # ---- persons --------------------------------------------------------
        if "persons" in tables:
            cols = columns("persons")
            for col, decl in (
                ("uid", "VARCHAR"),
                ("surname", "VARCHAR"),
                ("given_name", "VARCHAR"),
                ("birthdate", "DATE"),
                ("gender", "VARCHAR"),
                ("user_account_id", "VARCHAR"),
                ("username", "VARCHAR"),
            ):
                if col not in cols:
                    conn.execute(text(f"ALTER TABLE persons ADD COLUMN {col} {decl}"))
            if "uid" in columns("persons") and "uid_UNIQUE" not in {
                i["name"] for i in insp.get_indexes("persons") if "uid" in (i.get("column_names") or [])
            }:
                # best effort: unique index for the VMS uid (import upsert key)
                try:
                    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_persons_uid ON persons (uid)"))
                except Exception:
                    pass
            # backfill surname/given_name from the legacy `name` column
            if "name" in columns("persons"):
                rows = conn.execute(
                    text(
                        "SELECT id, name FROM persons "
                        "WHERE (surname IS NULL OR surname = '') AND name IS NOT NULL AND name != ''"
                    )
                ).all()
                for (pid, name) in rows:
                    parts = (name or "").split()
                    surname = parts[-1] if parts else (name or "").strip()
                    given = " ".join(parts[:-1]) if len(parts) > 1 else None
                    conn.execute(
                        text("UPDATE persons SET surname = :s, given_name = :g WHERE id = :i"),
                        {"s": surname, "g": given, "i": pid},
                    )

        # ---- bands ----------------------------------------------------------
        if "bands" in tables:
            cols = columns("bands")
            if "status" not in cols:
                conn.execute(
                    text("ALTER TABLE bands ADD COLUMN status VARCHAR NOT NULL DEFAULT 'verfügbar'")
                )
            if "person_id" not in cols:
                conn.execute(text("ALTER TABLE bands ADD COLUMN person_id INTEGER REFERENCES persons (id)"))
            if "issued_date" not in cols:
                conn.execute(text("ALTER TABLE bands ADD COLUMN issued_date DATETIME"))
            if "returned_date" not in cols:
                conn.execute(text("ALTER TABLE bands ADD COLUMN returned_date DATETIME"))
            # backfill status/issued_date from the old issue log:
            # a band whose last logged action was ISSUE is "ausgegeben" again;
            # its person (if any) is matched best-effort by full name.
            bands = conn.execute(
                text(
                    "SELECT b.id, "
                    "(SELECT i.action FROM issues i WHERE i.band_id = b.id "
                    "  ORDER BY i.timestamp DESC, i.id DESC LIMIT 1) AS last_action, "
                    "(SELECT i.timestamp FROM issues i WHERE i.band_id = b.id "
                    "  AND i.action = 'ISSUE' ORDER BY i.timestamp DESC, i.id DESC LIMIT 1) AS issued_ts, "
                    "(SELECT i.person_name FROM issues i WHERE i.band_id = b.id "
                    "  ORDER BY i.timestamp DESC, i.id DESC LIMIT 1) AS last_person "
                    "FROM bands b"
                )
            ).all()
            for (band_id, last_action, issued_ts, _last_person) in bands:
                if last_action == "ISSUE":
                    conn.execute(
                        text(
                            "UPDATE bands SET status = 'ausgegeben', issued_date = :ts "
                            "WHERE id = :id AND status = 'verfügbar'"
                        ),
                        {"ts": issued_ts, "id": band_id},
                    )
                # anything else stays "verfügbar"
            # second pass: link persons to issued bands by full name
            issued = conn.execute(
                text("SELECT id, status FROM bands WHERE status = 'ausgegeben' AND person_id IS NULL")
            ).all()
            persons = conn.execute(text("SELECT id, given_name, surname FROM persons")).all()
            for (band_id, _status) in issued:
                person_name = conn.execute(
                    text(
                        "SELECT person_name FROM issues WHERE band_id = :id AND action = 'ISSUE' "
                        "ORDER BY timestamp DESC, id DESC LIMIT 1"
                    ),
                    {"id": band_id},
                ).scalar()
                if not person_name:
                    continue
                wanted = " ".join(person_name.split())
                for (pid, given, surname) in persons:
                    full = " ".join(p for p in (given, surname) if p)
                    if full and full.lower() == wanted.lower():
                        conn.execute(
                            text("UPDATE bands SET person_id = :pid WHERE id = :id"),
                            {"pid": pid, "id": band_id},
                        )
                        break

        # ---- issues -----------------------------------------------------------
        if "issues" in tables:
            cols = columns("issues")
            if "person_id" not in cols:
                conn.execute(text("ALTER TABLE issues ADD COLUMN person_id INTEGER REFERENCES persons (id)"))

        # ---- export_meta ----------------------------------------------------
        if "export_meta" in tables:
            if conn.execute(text("SELECT 1 FROM export_meta WHERE id = 1")).first() is None:
                conn.execute(text("INSERT INTO export_meta (id, last_change) VALUES (1, NULL)"))


_apply_migration()

app = FastAPI(title="DLRG Drehkreuz‑Armbändchen API", version="0.1.0")

# Allow the frontend (different port) to call the API
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Serve built frontend (mount will be done later)

dist_dir = os.path.abspath(os.path.join(BASE_DIR, "..", "client", "dist"))


# Dependency – provides a DB session per request
def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _require_admin(current_user: models.User) -> None:
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Diese Aktion ist nur für Admins erlaubt")


def _client_ip(request: Request | None) -> str | None:
    if request is None or request.client is None:
        return None
    return request.client.host


def _audit(
    db: Session,
    action: str,
    current_user: models.User | None,
    entity: str | None = None,
    entity_id: int | None = None,
    detail: dict | None = None,
    request: Request | None = None,
) -> None:
    """Audit-Eintrag schreiben (Punkt 44). Darf die Hauptoperation nie brechen."""
    try:
        crud.add_audit_log(
            db,
            action=action,
            user_id=current_user.id if current_user is not None else None,
            entity=entity,
            entity_id=entity_id,
            detail=detail,
            ip=_client_ip(request),
        )
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Authentication endpoints
# ---------------------------------------------------------------------------

@app.post("/api/login", response_model=Token)
def login(request: Request, form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = crud.authenticate_user(db, form_data.username, form_data.password)
    if not user:
        _audit(db, "login_failed", None, detail={"username": form_data.username}, request=request)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=i18n.MESSAGES["invalid_credentials"],
            headers={"WWW-Authenticate": "Bearer"},
        )
    _audit(db, "login", user, request=request)
    access_token = auth.create_access_token(data={"sub": user.username})
    return Token(access_token=access_token)


# ---------------------------------------------------------------------------
# Helper – get current user from JWT
# ---------------------------------------------------------------------------

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/login", auto_error=False)


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> models.User:
    try:
        payload = jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    except Exception:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    user = db.query(models.User).filter(models.User.username == username).first()
    if user is None:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["user_not_found"])
    return user


@app.get("/api/me")
def me_endpoint(current_user: models.User = Depends(get_current_user)):
    """Profil des eingeloggten Nutzers (Rolle für die UI-Einfachung)."""
    return {"username": current_user.username, "role": current_user.role}


@app.post("/api/logout")
def logout_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    # JWT ist stateless – Logout protokolliert das Ereignis nur im Audit-Log
    # (Punkt 14) und bestätigt es an den Client.
    _audit(db, "logout", current_user, request=request)
    return {"detail": "Abgemeldet"}


# ---------------------------------------------------------------------------
# User management
# ---------------------------------------------------------------------------

@app.get("/api/users", response_model=list[UserRead])
def list_users(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    return crud.get_all_users(db)


@app.get("/api/users/{user_id}", response_model=UserRead)
def get_user_endpoint(user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    return crud.get_user(db, user_id)


@app.put("/api/users/{user_id}", response_model=UserRead)
def update_user_endpoint(user_id: int, user: UserCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    updated = crud.update_user(db, user_id, username=user.username, password=user.password, role=user.role)
    _audit(db, "user.update", current_user, entity="user", entity_id=updated.id, detail={"username": user.username}, request=request)
    return updated


@app.delete("/api/users/{user_id}")
def delete_user_endpoint(user_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    crud.delete_user(db, user_id)
    _audit(db, "user.delete", current_user, entity="user", entity_id=user_id, request=request)
    return {"detail": "Benutzer gelöscht"}


@app.post("/api/users", response_model=UserRead)
def create_user(user: UserCreate, request: Request, db: Session = Depends(get_db), token: str = Depends(oauth2_scheme)):
    # Allow creation of first user without authentication
    if db.query(models.User).first() is None:
        created = crud.create_user(db, username=user.username, password=user.password, role=user.role)
        _audit(db, "user.create", None, entity="user", entity_id=created.id, detail={"username": user.username}, request=request)
        return created
    # If token missing or invalid, raise authentication error
    if not token:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    try:
        current_user = get_current_user(token, db)
    except HTTPException:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    _require_admin(current_user)
    created = crud.create_user(db, username=user.username, password=user.password, role=user.role)
    _audit(db, "user.create", current_user, entity="user", entity_id=created.id, detail={"username": user.username}, request=request)
    return created


# ---------------------------------------------------------------------------
# Number range endpoints
# ---------------------------------------------------------------------------

@app.post("/api/ranges", response_model=NumberRangeRead)
def create_range(range_in: NumberRangeCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    nr = crud.create_number_range(
        db,
        range_in.range_start,
        range_in.range_end,
        name=range_in.name,
        valid_until=range_in.valid_until,
        color=range_in.color,
        entry_times=range_in.entry_times,
        note=range_in.note,
    )
    _audit(db, "range.create", current_user, entity="range", entity_id=nr.id, detail={"name": nr.name}, request=request)
    return nr


@app.get("/api/ranges", response_model=list[NumberRangeRead])
def list_ranges(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return crud.get_all_number_ranges(db)


@app.get("/api/ranges/{range_id}", response_model=NumberRangeRead)
def get_range(range_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return crud.get_number_range(db, range_id)


@app.put("/api/ranges/{range_id}", response_model=NumberRangeRead)
def update_range(range_id: int, payload: NumberRangeUpdate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    updated = crud.update_number_range(
        db,
        range_id,
        name=payload.name,
        range_start=payload.range_start,
        range_end=payload.range_end,
        valid_until=payload.valid_until,
        color=payload.color,
        entry_times=payload.entry_times,
        note=payload.note,
    )
    _audit(db, "range.update", current_user, entity="range", entity_id=updated.id, request=request)
    return updated


@app.delete("/api/ranges/{range_id}")
def delete_range(range_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    crud.delete_number_range(db, range_id)
    _audit(db, "range.delete", current_user, entity="range", entity_id=range_id, request=request)
    return {"detail": "Nummernkreis gelöscht"}


@app.post("/api/ranges/{range_id}/bands")
def create_bands_for_range(range_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Create all bands of the range that do not exist yet (server-side)."""
    _require_admin(current_user)
    created = crud.create_bands_for_range(db, range_id)
    nr = crud.get_number_range(db, range_id)
    total = crud.get_all_bands(db)
    _audit(db, "range.create_bands", current_user, entity="range", entity_id=range_id, detail={"created": created}, request=request)
    return {
        "detail": f"{created} Bänder angelegt",
        "created": created,
        "range_start": nr.range_start,
        "range_end": nr.range_end,
    }


# ---------------------------------------------------------------------------
# Band endpoints
# ---------------------------------------------------------------------------

def _band_read(band: models.Band) -> BandRead:
    return BandRead(
        id=band.id,
        number=band.number,
        range_id=band.range_id,
        status=band.status,
        person_id=band.person_id,
        person_name=band.person.full_name if band.person else None,
        issued=band.status == "ausgegeben",
        issued_date=band.issued_date,
        returned_date=band.returned_date,
    )


@app.post("/api/bands", response_model=BandRead)
def create_band(band_in: BandCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    band = crud.create_band(db, band_in.number, band_in.range_id)
    _audit(db, "band.create", current_user, entity="band", entity_id=band.id, detail={"number": band_in.number}, request=request)
    return _band_read(band)


@app.get("/api/bands", response_model=list[BandRead])
def list_bands(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return [_band_read(band) for band in crud.get_all_bands(db)]


@app.get("/api/bands/{band_id}", response_model=BandRead)
def get_band(band_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return _band_read(crud.get_band(db, band_id))


@app.post("/api/bands/{band_id}/issue", response_model=IssueRead)
def issue_band(band_id: int, payload: IssueCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    person = None
    person_name = payload.person_name
    if payload.person_id is not None:
        person = crud.get_person(db, payload.person_id)
        person_name = person.full_name
    issue = crud.issue_band(db, band_id, current_user.id, person=person, person_name=person_name)
    _audit(db, "band.issue", current_user, entity="band", entity_id=band_id, detail={"person_name": person_name}, request=request)
    return issue


@app.post("/api/bands/{band_id}/return", response_model=IssueRead)
def return_band(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    ret = crud.return_band(db, band_id, current_user.id)
    _audit(db, "band.return", current_user, entity="band", entity_id=band_id, request=request)
    return ret


@app.post("/api/bands/{band_id}/reserve", response_model=IssueRead)
def reserve_band_endpoint(band_id: int, payload: ReserveCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    person = crud.get_person(db, payload.person_id)
    issue = crud.reserve_band(db, band_id, current_user.id, person)
    _audit(db, "band.reserve", current_user, entity="band", entity_id=band_id, detail={"person_name": person.full_name}, request=request)
    return issue


@app.post("/api/bands/{band_id}/cancel-reserve", response_model=IssueRead)
def cancel_reserve_endpoint(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    ret = crud.cancel_reserve(db, band_id, current_user.id)
    _audit(db, "band.cancel_reserve", current_user, entity="band", entity_id=band_id, request=request)
    return ret


@app.post("/api/bands/{band_id}/loss", response_model=IssueRead)
def loss_band_endpoint(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    ret = crud.lose_band(db, band_id, current_user.id)
    _audit(db, "band.loss", current_user, entity="band", entity_id=band_id, request=request)
    return ret


@app.post("/api/bands/{band_id}/restore", response_model=IssueRead)
def restore_band_endpoint(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    ret = crud.restore_band(db, band_id, current_user.id)
    _audit(db, "band.restore", current_user, entity="band", entity_id=band_id, request=request)
    return ret


@app.post("/api/bands/{band_id}/swap")
def swap_band_endpoint(band_id: int, payload: SwapCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    ret = crud.swap_bands(db, band_id, payload.target_band_id, current_user.id)
    _audit(db, "band.swap", current_user, entity="band", entity_id=band_id, detail={"target_band_id": payload.target_band_id}, request=request)
    return ret


@app.get("/api/bands/{band_id}/history")
def band_history_endpoint(band_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return crud.get_band_history(db, band_id)


# ---------------------------------------------------------------------------
# Export endpoints
# ---------------------------------------------------------------------------

EXPORT_CSV_HEADER = [
    "band_number",
    "status",
    "issued",
    "person_name",
    "person_birthdate",
    "person_gender",
    "issued_date",
    "returned_date",
]


@app.get("/api/export")
def export_endpoint(request: Request, format: str = "json", db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    data = crud.generate_export_data(db)
    _audit(db, "export", current_user, detail={"format": format}, request=request)
    if format == "csv":
        lines = [";".join(EXPORT_CSV_HEADER)]
        for row in data:
            issued = "true" if row["issued"] else "false"
            person = (row["person_name"] or "").replace(";", ",")
            lines.append(
                f"{row['band_number']};"
                f"{row['status']};"
                f"{issued};"
                f"{person};"
                f"{row['person_birthdate']};"
                f"{row['person_gender']};"
                f"{row['issued_date']};"
                f"{row['returned_date']}"
            )
        return PlainTextResponse(
            "\n".join(lines),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": "attachment; filename=export.csv"},
        )
    return JSONResponse(data)


@app.get("/api/first-setup")
def first_setup_endpoint(db: Session = Depends(get_db)):
    # Returns true when no users exist (first setup needed)
    has_user = db.query(models.User).first() is not None
    return {"first_setup": not has_user}


# ---------------------------------------------------------------------------
# Settings, audit log & health (Punkte 43, 44, 49)
# ---------------------------------------------------------------------------

def _is_secret_key(key: str) -> bool:
    """Settings-Keys, deren Werte niemals im Klartext zurückgegeben werden
    (z. B. „email.smtp_password“, „nextcloud.token“)."""
    lowered = (key or "").lower()
    return "password" in lowered or "token" in lowered


def _mask_settings(values: dict) -> dict:
    """Secrets werden als „***“ (gesetzt) bzw. ``None`` (nicht gesetzt) maskiert."""
    return {
        key: ("***" if _is_secret_key(key) and value not in (None, "") else value)
        for key, value in values.items()
    }


@app.get("/api/settings")
def get_settings(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Alle Einstellungen (Admin). Secrets werden maskiert zurückgegeben."""
    _require_admin(current_user)
    return _mask_settings(crud.get_all_settings(db))


@app.put("/api/settings")
def put_settings(payload: SettingUpdate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Einstellungen aktualisieren (Admin).

    Konvention: leerer String = unverändert, ``None`` = leeren.
    """
    _require_admin(current_user)
    updated = crud.update_settings(db, payload.settings)
    changed = [key for key, value in payload.settings.items() if value != ""]
    _audit(db, "settings.update", current_user, entity="settings", detail={"keys": changed}, request=request)
    return _mask_settings(updated)


@app.get("/api/audit-log", response_model=AuditLogPage)
def audit_log_endpoint(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
    entity: str | None = None,
    action: str | None = None,
    user: str | None = None,
    date_from: date | None = Query(None, alias="from"),
    date_to: date | None = Query(None, alias="to"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
):
    """Audit-Log mit Filtern (Admin). Sortiert nach Zeit, absteigend."""
    _require_admin(current_user)
    page = crud.get_audit_log(
        db,
        entity=entity,
        action=action,
        user=user,
        date_from=date_from,
        date_to=date_to,
        limit=limit,
        offset=offset,
    )
    return AuditLogPage(**page)


@app.get("/healthz")
def healthz_endpoint(db: Session = Depends(get_db)):
    """Öffentlicher Health-Check (Punkt 49): Datenbank, Scheduler,
    letzter Export, letztes Backup, API-Version."""
    try:
        db.execute(text("SELECT 1"))
        db_status = "ok"
    except Exception:
        db_status = "error"
    last_export = scheduler.LAST_EXPORT
    return {
        "db": db_status,
        "scheduler": "running" if scheduler.RUNNING else "stopped",
        "last_export": last_export.isoformat() + "Z" if last_export is not None else None,
        "last_backup": None,
        "version": app.version,
    }


# ---------------------------------------------------------------------------
# Startup – launch background export worker
# ---------------------------------------------------------------------------

@app.on_event("startup")
def start_background_tasks():
    # No default admin user is created automatically.
    # The frontend should prompt the user to create the first account.
    loop = asyncio.get_event_loop()
    loop.create_task(scheduler.export_worker(SessionLocal))


# ---------------------------------------------------------------------------
# Person endpoints
# ---------------------------------------------------------------------------

@app.get("/api/persons", response_model=list[PersonRead])
def list_persons(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    # Every logged-in user may read the person list (needed for issue dialog);
    # changes are admin-only.
    return crud.get_all_persons(db)


@app.get("/api/persons/{person_id}", response_model=PersonRead)
def get_person_endpoint(person_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return crud.get_person(db, person_id)


@app.post("/api/persons", response_model=PersonRead)
def create_person_endpoint(person: PersonCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    created = crud.create_person(
        db,
        surname=person.surname,
        given_name=person.given_name,
        uid=person.uid,
        birthdate=person.birthdate,
        gender=person.gender,
        user_account_id=person.user_account_id,
        username=person.username,
        email=person.email,
    )
    _audit(db, "person.create", current_user, entity="person", entity_id=created.id, detail={"name": created.full_name}, request=request)
    return created


@app.put("/api/persons/{person_id}", response_model=PersonRead)
def update_person_endpoint(person_id: int, person: PersonUpdate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    updated = crud.update_person(
        db,
        person_id,
        surname=person.surname,
        given_name=person.given_name,
        uid=person.uid,
        birthdate=person.birthdate,
        gender=person.gender,
        user_account_id=person.user_account_id,
        username=person.username,
        email=person.email,
    )
    _audit(db, "person.update", current_user, entity="person", entity_id=updated.id, detail={"name": updated.full_name}, request=request)
    return updated


@app.delete("/api/persons/{person_id}")
def delete_person_endpoint(person_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    crud.delete_person(db, person_id)
    _audit(db, "person.delete", current_user, entity="person", entity_id=person_id, request=request)
    return {"detail": "Person gelöscht"}


@app.get("/api/persons/{person_id}/bands")
def person_bands_endpoint(person_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return [
        {
            "id": b.id,
            "number": b.number,
            "status": b.status,
            "issued_date": b.issued_date,
        }
        for b in crud.get_person_bands(db, person_id)
    ]


@app.get("/api/persons/{person_id}/history")
def person_history_endpoint(person_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return crud.get_person_history(db, person_id)


@app.post("/api/persons/{person_id}/issue", response_model=IssueRead)
def issue_band_to_person_endpoint(person_id: int, payload: PersonIssueCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Issue an available band to this person (band actions from the person view)."""
    person = crud.get_person(db, person_id)
    band = crud.get_band(db, payload.band_id)
    # make sure the selected band really is free
    if band.status not in (models.BAND_STATUSES[0],):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Band {band.number} ist nicht verfügbar (Status: {band.status})",
        )
    issue = crud.issue_band(db, band.id, current_user.id, person=person)
    _audit(db, "band.issue", current_user, entity="band", entity_id=band.id, detail={"person_name": person.full_name}, request=request)
    return issue


# ---------------------------------------------------------------------------
# Training group endpoints
# ---------------------------------------------------------------------------

@app.get("/api/groups", response_model=list[TrainingGroupRead])
def list_groups(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    groups = crud.get_all_training_groups(db)
    return [
        TrainingGroupRead(
            id=group.id,
            name=group.name,
            members=[
                {"person_id": m.person_id, "person_name": m.person.full_name if m.person else None}
                for m in group.members
            ],
        )
        for group in groups
    ]


@app.post("/api/groups", response_model=TrainingGroupRead)
def create_group(group: TrainingGroupCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    created = crud.create_training_group(db, group.name)
    _audit(db, "group.create", current_user, entity="group", entity_id=created.id, detail={"name": created.name}, request=request)
    return TrainingGroupRead(id=created.id, name=created.name, members=[])


@app.get("/api/groups/{group_id}", response_model=TrainingGroupRead)
def get_group(group_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    group = crud.get_training_group(db, group_id)
    return TrainingGroupRead(
        id=group.id,
        name=group.name,
        members=[
            {"person_id": m.person_id, "person_name": m.person.full_name if m.person else None}
            for m in group.members
        ],
    )


@app.put("/api/groups/{group_id}", response_model=TrainingGroupRead)
def update_group(group_id: int, group: TrainingGroupCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    updated = crud.update_training_group(db, group_id, group.name)
    _audit(db, "group.update", current_user, entity="group", entity_id=updated.id, detail={"name": updated.name}, request=request)
    return TrainingGroupRead(id=updated.id, name=updated.name, members=[])


@app.delete("/api/groups/{group_id}")
def delete_group(group_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    crud.delete_training_group(db, group_id)
    _audit(db, "group.delete", current_user, entity="group", entity_id=group_id, request=request)
    return {"detail": "Trainingsgruppe gelöscht"}


@app.post("/api/groups/{group_id}/members", response_model=TrainingGroupMemberRead)
def add_group_member(group_id: int, payload: TrainingGroupMemberCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    member = crud.add_group_member(db, group_id, payload.person_id)
    person = crud.get_person(db, member.person_id)
    _audit(db, "group.member_add", current_user, entity="group", entity_id=group_id, detail={"person_id": payload.person_id, "person_name": person.full_name}, request=request)
    return TrainingGroupMemberRead(person_id=person.id, person_name=person.full_name)


@app.delete("/api/groups/{group_id}/members/{person_id}")
def remove_group_member(group_id: int, person_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    crud.remove_group_member(db, group_id, person_id)
    _audit(db, "group.member_remove", current_user, entity="group", entity_id=group_id, detail={"person_id": person_id}, request=request)
    return {"detail": "Mitglied entfernt"}


# ---------------------------------------------------------------------------
# Person import (CSV, XML, JSON)
# ---------------------------------------------------------------------------

# Recognized column/field names (German, lower-cased, trimmed) → Person
# fields. Used by all import formats (CSV, XML, JSON). Legacy DLRG field
# names are kept as import keys.
CSV_COLUMN_MAP = {
    "personen-id-vms": "uid",
    "personen-id": "uid",
    "dlrg-manager-id": "uid",
    "uid": "uid",
    "vorname": "given_name",
    "nachname": "surname",
    "name": "surname",  # legacy single-column name
    "geb.-datum": "birthdate",
    "geburtsdatum": "birthdate",
    "birthdate": "birthdate",
    "geschlecht": "gender",
    "geschlecht (text)": "gender",
    "gender": "gender",
    "user-account-id": "user_account_id",
    "dlrg-account-id": "user_account_id",
    "username": "username",
    "dlrg-account": "username",
    "email": "email",
    "e-mail": "email",
}


def _parse_german_date(value: str) -> date | None:
    """Parse ``YYYY-MM-DD`` or ``TT.MM.JJJJ`` date strings."""
    value = (value or "").strip()
    if not value:
        return None
    for fmt in ("%Y-%m-%d", "%d.%m.%Y", "%d.%m.%y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    return None


def _matched_fields(fieldnames: list) -> dict:
    """Map raw field names to Person fields via ``CSV_COLUMN_MAP``."""
    header_map = {}
    for raw in fieldnames:
        key = (raw or "").strip().lower()
        if key in CSV_COLUMN_MAP:
            header_map[raw.strip()] = CSV_COLUMN_MAP[key]
    return header_map


def _parse_csv_rows(content: str):
    """CSV: first line is the header, delimiter auto-detected (``;``/`,``)."""
    first_line = content.splitlines()[0]
    delimiter = ";" if first_line.count(";") >= max(1, first_line.count(",")) else ","
    reader = csv.DictReader(io.StringIO(content), delimiter=delimiter)
    fieldnames = list(reader.fieldnames or [])
    rows = [
        {(k or "").strip(): (v or "") for k, v in row.items() if k is not None}
        for row in reader
    ]
    return _matched_fields(fieldnames), rows, fieldnames


def _parse_xml_rows(content: str):
    """DLRG „personenTable“ export: <tabledata><fields>/<data><row> with
    <column-N> values (1-based, order follows the field list)."""
    try:
        root = ET.fromstring(content)
    except ET.ParseError as e:
        raise HTTPException(status_code=400, detail=f"Ungültiges XML: {e}")

    def local_name(tag: str) -> str:
        return tag.split("}", 1)[1] if "}" in tag else tag

    fields_el = root.find(".//fields")
    data_el = root.find(".//data")
    if fields_el is None or data_el is None:
        raise HTTPException(
            status_code=400,
            detail="Ungültiges XML-Format: „<fields>“ und „<data>“ fehlen (erwartet: „<tabledata>“-Struktur)",
        )
    fieldnames = [
        (f.text or "").strip()
        for f in fields_el
        if local_name(f.tag) == "field" and (f.text or "").strip()
    ]
    rows = []
    for row_el in data_el:
        if local_name(row_el.tag) != "row":
            continue
        columns = {}
        for child in row_el:
            tag = local_name(child.tag)
            if tag not in columns:
                columns[tag] = (child.text or "").strip()
        rows.append(
            {
                name: columns.get(f"column-{index}", columns.get(f"column{index}", ""))
                for index, name in enumerate(fieldnames, start=1)
            }
        )
    return _matched_fields(fieldnames), rows, fieldnames


def _parse_json_rows(content: str):
    """JSON mirroring the XML structure: object with ``fields`` (list of
    field names in order) and ``data`` (list of rows). Rows may be objects
    keyed by ``column-N`` (1-based position), by field name, or plain value
    lists. An optional wrapping ``tabledata`` object is accepted."""
    try:
        doc = json.loads(content)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"Ungültiges JSON: {e}")
    if isinstance(doc, dict) and isinstance(doc.get("tabledata"), dict):
        doc = doc["tabledata"]
    if not isinstance(doc, dict):
        raise HTTPException(
            status_code=400,
            detail="Ungültiges JSON-Format: Objekt mit „fields“ und „data“ erwartet",
        )
    fields_raw = doc.get("fields")
    if isinstance(fields_raw, dict):
        fields_raw = list(fields_raw.values())
    if not isinstance(fields_raw, list):
        fields_raw = []
    fieldnames = []
    for entry in fields_raw:
        if isinstance(entry, str):
            name = entry.strip()
        elif isinstance(entry, dict):
            name = str(entry.get("name") or entry.get("field") or "").strip()
        else:
            name = ""
        if name:
            fieldnames.append(name)
    rows = []
    data_raw = doc.get("data")
    if not isinstance(data_raw, list):
        data_raw = []
    for entry in data_raw:
        row = {}
        if isinstance(entry, dict):
            for key, value in entry.items():
                text = "" if value is None else str(value)
                key_s = str(key).strip()
                position_key = key_s.lower()
                if position_key.startswith("column-") and position_key[7:].isdigit():
                    index = int(position_key[7:])
                    if 1 <= index <= len(fieldnames):
                        row.setdefault(fieldnames[index - 1], text)
                    else:
                        row[key_s] = text
                else:
                    row[key_s] = text
        elif isinstance(entry, list):
            for index, value in enumerate(entry):
                if index < len(fieldnames):
                    row[fieldnames[index]] = "" if value is None else str(value)
        rows.append(row)
    return _matched_fields(fieldnames), rows, fieldnames


@app.post("/api/persons/import")
def import_persons(request: Request, file: UploadFile = File(...), db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_admin(current_user)
    try:
        raw = file.file.read()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Datei konnte nicht gelesen werden: {e}")
    content = None
    for encoding in ("utf-8-sig", "latin-1"):
        try:
            content = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if content is None:
        raise HTTPException(status_code=400, detail="Datei konnte nicht gelesen werden")
    if not content.strip():
        raise HTTPException(status_code=400, detail="Datei ist leer")
    try:
        stripped = content.lstrip()
        if stripped[:5].lower() == "<?xml" or "<tabledata" in content[:4000].lower():
            header_map, rows, fieldnames = _parse_xml_rows(content)
        elif stripped[:1] in ("{", "["):
            header_map, rows, fieldnames = _parse_json_rows(content)
        else:
            header_map, rows, fieldnames = _parse_csv_rows(content)
        if not fieldnames:
            raise HTTPException(status_code=400, detail="Datei ohne Kopfzeile bzw. Felder erkannt")
        if "surname" not in header_map.values():
            raise HTTPException(
                status_code=400,
                detail="Ungültiges Format: Spalte „Nachname“ (oder „Name“) fehlt",
            )
        lower_names = {(f or "").strip().lower() for f in fieldnames}
        legacy_name = "name" in lower_names and "nachname" not in lower_names
        created = 0
        updated = 0
        for row in rows:
            fields = {}
            for col, field in header_map.items():
                value = (row.get(col) or "").strip()
                # DLRG exports use "-" as "no value" placeholder
                if value in ("-", "–"):
                    value = ""
                # Several columns may map to the same Person field (e.g.
                # "uid" and "DLRG-Manager-ID" both → uid): the first
                # non-empty value wins, empty/placeholder values never
                # overwrite an already matched value.
                if value:
                    if fields.get(field) is None:
                        fields[field] = value
            if fields.get("surname") is None:
                continue
            # legacy "name" column: last token = surname, rest = given names
            if legacy_name and fields.get("given_name") is None:
                raw_name = fields["surname"] or ""
                parts = raw_name.split()
                fields["surname"] = parts[-1] if parts else raw_name
                fields["given_name"] = " ".join(parts[:-1]) if len(parts) > 1 else None
            if fields.get("birthdate"):
                fields["birthdate"] = _parse_german_date(fields["birthdate"]) or None
            uid = fields.get("uid")
            if uid:
                existing = crud.get_person_by_uid(db, uid)
                if existing:
                    crud.update_person(
                        db,
                        existing.id,
                        surname=fields.get("surname"),
                        given_name=fields.get("given_name"),
                        birthdate=fields.get("birthdate"),
                        gender=fields.get("gender"),
                        user_account_id=fields.get("user_account_id"),
                        username=fields.get("username"),
                        email=fields.get("email"),
                    )
                    updated += 1
                    continue
            crud.create_person(
                db,
                surname=fields.get("surname") or "",
                given_name=fields.get("given_name"),
                uid=uid,
                birthdate=fields.get("birthdate"),
                gender=fields.get("gender"),
                user_account_id=fields.get("user_account_id"),
                username=fields.get("username"),
                email=fields.get("email"),
            )
            created += 1
        _audit(db, "person.import", current_user, entity="person", detail={"created": created, "updated": updated, "file": file.filename}, request=request)
        return {"detail": f"{created} Personen angelegt, {updated} aktualisiert"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


# Existing endpoints ...
if os.path.isdir(dist_dir):
    app.mount("/", StaticFiles(directory=dist_dir, html=True), name="static")
