"""Entry point for the FastAPI application.

The file sets up the database engine, creates tables on first start, applies
additive migrations for pre-existing databases (``data.db``), registers the
router with all endpoints and launches the background export worker.
"""

import asyncio
import csv
import io
import json
import logging
import os
import re
import secrets
import time
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta
from typing import Generator

import jwt
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from fastapi.staticfiles import StaticFiles
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import Session, sessionmaker

from . import auth, backup, crud, geodata, i18n, models, nextcloud, notify, oidc, pdfreport, scheduler, stats, totp, xlsxio
from .models import (
    AuditLogPage,
    AuditLogRead,
    BandCreate,
    BandRead,
    IssueCreate,
    IssueRead,
    NotificationPage,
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
    TotpCode,
    TotpEnrollOut,
    TotpEnrollStart,
    TotpEnrollConfirm,
    TrainingGroupCreate,
    TrainingGroupMemberCreate,
    TrainingGroupMemberRead,
    TrainingGroupRead,
    UserCreate,
    UserRead,
    WebhookTarget,
)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA_DIR = os.path.join(BASE_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)
SQLITE_PATH = os.path.join(BASE_DIR, "data", "data.db")
engine = create_engine(f"sqlite:///" + SQLITE_PATH, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

logger = logging.getLogger(__name__)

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
                ("email", "VARCHAR"),
                ("phone", "VARCHAR"),
                ("plz", "VARCHAR"),
                ("ort", "VARCHAR"),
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
            # Runde 3 (Punkt 3): Duplikat-Schutz für Rückgabe-Erinnerungen
            if "reminder_sent_at" not in cols:
                conn.execute(text("ALTER TABLE issues ADD COLUMN reminder_sent_at DATETIME"))

        # ---- export_meta ----------------------------------------------------
        if "export_meta" in tables:
            if conn.execute(text("SELECT 1 FROM export_meta WHERE id = 1")).first() is None:
                conn.execute(text("INSERT INTO export_meta (id, last_change) VALUES (1, NULL)"))

        # ---- users (Runde 2: Punkt 9 TOTP, Punkt 10 Rollen) -------------------
        if "users" in tables:
            cols = columns("users")
            if "totp_secret" not in cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN totp_secret VARCHAR"))
            # Punkt 10: Legacy-Rolle "user" wird einmalig auf "staff"
            # geschrieben (idempotent, läuft bei jedem Start).
            conn.execute(text("UPDATE users SET role = 'staff' WHERE role = 'user'"))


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

# ---------------------------------------------------------------------------
# Idempotency middleware (Runde 7, Punkt 35): offline sync safety
# ---------------------------------------------------------------------------
# Clients (offline queue) senden bei Schreib-Operationen einen
# ``Idempotency-Key``-Header (UUID). Verarbeitete Schlüssel werden 24 h
# vorgehalten; eine wiederholte Anfrage mit gleichem Schlüssel bekommt die
# erste Antwort erneut, ohne die Aktion noch einmal auszuführen.
IDEMPOTENCY_TTL_SECONDS = 24 * 3600


@app.middleware("http")
async def idempotency_middleware(request: Request, call_next):
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return await call_next(request)
    key = request.headers.get("idempotency-key")
    if not key:
        return await call_next(request)

    # Bereits verarbeiteter Schlüssel → gespeicherte Antwort wiedergeben.
    db = SessionLocal()
    try:
        row = crud.get_idempotency(db, key)
    finally:
        db.close()
    if row is not None and time.time() - row.ts < IDEMPOTENCY_TTL_SECONDS:
        return Response(
            content=row.response_body,
            status_code=row.status_code,
            media_type="application/json",
        )

    response = await call_next(request)
    if 200 <= response.status_code < 300:
        # Antwort-Body einsammeln (funktioniert für JSON und Streaming).
        chunks = [chunk async for chunk in response.body_iterator]
        body = b"".join(chunks).decode("utf-8")
        db = SessionLocal()
        try:
            crud.store_idempotency(db, key, response.status_code, body, IDEMPOTENCY_TTL_SECONDS)
        finally:
            db.close()
        return Response(
            content=body.encode("utf-8"),
            status_code=response.status_code,
            media_type=response.media_type,
            headers=dict(response.headers),
        )
    return response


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


def _require_write_access(current_user: models.User) -> None:
    """Schreib-Endpunkte (Punkt 10): admin und staff dürfen schreiben,
    readonly und selfservice sind auf Lese-Endpunkte beschränkt."""
    if current_user.role not in ("admin", "staff"):
        raise HTTPException(
            status_code=403,
            detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt",
        )


def _require_stats_access(current_user: models.User) -> None:
    """Statistik-Endpunkte (Runde 5): admin und staff lesbar (Plan-
    Entscheidung); readonly und selfservice sind ausgeschlossen."""
    if current_user.role not in ("admin", "staff"):
        raise HTTPException(
            status_code=403,
            detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt",
        )


def _own_person(db: Session, current_user: models.User) -> models.Person | None:
    """Mit der Rolle ``selfservice`` verknüpfte Person (Account-Name ==
    Benutzername, case-insensitive). Für alle anderen Rollen ``None``."""
    if current_user.role != "selfservice":
        return None
    return crud.find_person_by_username(db, current_user.username)


def _require_own_person(db: Session, current_user: models.User, person_id: int) -> None:
    """selfservice darf nur die eigene Person einsehen (Punkt 10/35)."""
    own = _own_person(db, current_user)
    if current_user.role == "selfservice" and (own is None or own.id != person_id):
        raise HTTPException(status_code=403, detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt")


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
) -> models.AuditLog | None:
    """Audit-Eintrag schreiben (Punkt 44). Darf die Hauptoperation nie brechen.

    Runde 6 (Punkt 36): gibt den geschriebenen Eintrag zurück (oder ``None``
    bei Fehler), damit Aufrufer die Eintrags-ID für „Rückgängig" liefern können.
    """
    try:
        return crud.add_audit_log(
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
    return None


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
    # Punkt 9 (TOTP): Hat der Nutzer ein Secret, wird nur ein kurzlebiges
    # Pending-Token ausgestellt; das echte Access-Token gibt
    # POST /api/login/totp nach Prüfung des 6-stelligen Codes.
    if user.totp_secret:
        pending_token = auth.create_access_token(
            data={"sub": user.username, "purpose": "totp"},
            expires_delta=timedelta(minutes=10),
        )
        return Token(access_token="", pending_token=pending_token, totp_required=True)
    # Punkt 9: Admin-Pflicht (Setting security.totp_admin_required) – ein
    # Admin ohne TOTP-Secret muss es im Anschluss einrichten.
    if _totp_required_for_admin(db) and user.role == "admin":
        pending_token = auth.create_access_token(
            data={"sub": user.username, "purpose": "totp"},
            expires_delta=timedelta(minutes=10),
        )
        return Token(access_token="", pending_token=pending_token, totp_setup_required=True)
    access_token = auth.create_access_token(data={"sub": user.username})
    return Token(access_token=access_token)


def _totp_required_for_admin(db: Session) -> bool:
    """Setting ``security.totp_admin_required`` (Default: false)."""
    value = crud.get_setting_value(db, "security.totp_admin_required")
    return value is True or str(value).lower() == "true"


# ---------------------------------------------------------------------------
# Helper – get current user from JWT
# ---------------------------------------------------------------------------

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/login", auto_error=False)


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> models.User:
    try:
        payload = jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
        username: str = payload.get("sub")
        # Pending-/Zwischen-Tokens (TOTP, OAuth-Exchange) sind keine
        # vollwertigen Access-Tokens (Punkt 8/9).
        if username is None or payload.get("purpose") is not None:
            raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    user = db.query(models.User).filter(models.User.username == username).first()
    if user is None:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["user_not_found"])
    return user


def _user_from_pending_token(pending_token: str, db: Session) -> models.User:
    """Nutzer zu einem TOTP-Pending-Token ermitteln (Punkt 9)."""
    try:
        payload = jwt.decode(pending_token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
    except Exception:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    if payload.get("purpose") != "totp":
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    username = payload.get("sub")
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
# Zwei-Faktor-Authentisierung per TOTP (Punkt 9)
# ---------------------------------------------------------------------------

@app.post("/api/login/totp", response_model=Token)
def login_totp_endpoint(payload: TotpCode, request: Request, db: Session = Depends(get_db)):
    """Zweiter Login-Schritt: 6-stelligen TOTP-Code prüfen."""
    user = _user_from_pending_token(payload.pending_token, db)
    if not user.totp_secret:
        raise HTTPException(status_code=400, detail="Für diesen Nutzer ist keine Zwei-Faktor-Authentisierung aktiv")
    if not totp.verify_code(user.totp_secret, payload.code):
        _audit(db, "login_failed", user, detail={"totp": True}, request=request)
        raise HTTPException(status_code=401, detail="Falscher Bestätigungscode")
    _audit(db, "login", user, detail={"totp": True}, request=request)
    access_token = auth.create_access_token(data={"sub": user.username})
    return Token(access_token=access_token)


def _resolve_enroll_user(pending_token: str | None, token: str | None, db: Session) -> models.User:
    """Nutzer für den TOTP-Einrichtungsstart auflösen: bevorzugt Bearer-
    token (Self-Service), sonst Pending-Token aus dem Login-Flow."""
    if token:
        try:
            return get_current_user(token, db)
        except HTTPException:
            pass
    if pending_token:
        return _user_from_pending_token(pending_token, db)
    raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])


@app.post("/api/totp/enroll/start")
def totp_enroll_start_endpoint(payload: TotpEnrollStart, db: Session = Depends(get_db), token: str = Depends(oauth2_scheme)):
    """TOTP-Secret generieren und QR-Code (SVG) + otpauth-URI liefern.

    Das Secret wird erst bei ``/api/totp/enroll/confirm`` gespeichert,
    wenn der 6-stellige Code aus der Authenticator-App passt.
    """
    user = _resolve_enroll_user(payload.pending_token, token, db)
    secret = totp.generate_secret()
    uri = totp.provisioning_uri(secret, user.username)
    svg = totp.qr_svg(uri)
    return TotpEnrollOut(secret=secret, otpauth_uri=uri, qr_svg=svg)


@app.post("/api/totp/enroll/confirm", response_model=Token)
def totp_enroll_confirm_endpoint(payload: TotpEnrollConfirm, request: Request, db: Session = Depends(get_db), token: str = Depends(oauth2_scheme)):
    """Einrichtung abschließen: Code prüfen, Secret speichern, volles Token ausstellen."""
    user = _resolve_enroll_user(payload.pending_token, token, db)
    if not totp.verify_code(payload.secret, payload.code):
        raise HTTPException(status_code=400, detail="Falscher Bestätigungscode – Zwei-Faktor-Authentisierung wurde nicht aktiviert")
    crud.set_totp_secret(db, user.id, payload.secret)
    _audit(db, "user.totp_enroll", user, request=request)
    access_token = auth.create_access_token(data={"sub": user.username})
    return Token(access_token=access_token)


@app.post("/api/users/{user_id}/totp/disable")
def totp_disable_endpoint(user_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Zwei-Faktor-Authentisierung eines Nutzers deaktivieren (Admin;
    dient als Wiederherstellungsweg bei verlorenem Authenticator)."""
    _require_admin(current_user)
    crud.set_totp_secret(db, user_id, None)
    _audit(db, "user.totp_disable", current_user, entity="user", entity_id=user_id, request=request)
    return {"detail": "Zwei-Faktor-Authentisierung deaktiviert"}


# ---------------------------------------------------------------------------
# OIDC/OAuth2-Login (Punkt 8) – generisch, ein konfigurierter Anbieter
# ---------------------------------------------------------------------------

def _oidc_config(db: Session) -> dict | None:
    """OIDC-Konfiguration aus den Einstellungen; ``None`` wenn nicht
    aktiviert bzw. nicht konfiguriert (Checkbox + Issuer + Client-ID)."""
    enabled_value = crud.get_setting_value(db, "oidc.enabled")
    enabled = enabled_value is True or str(enabled_value).lower() == "true"
    issuer = str(crud.get_setting_value(db, "oidc.issuer") or "").strip().rstrip("/")
    client_id = str(crud.get_setting_value(db, "oidc.client_id") or "").strip()
    if not enabled or not issuer or not client_id:
        return None
    client_secret = crud.get_setting_value(db, "oidc.client_secret")
    scopes = str(crud.get_setting_value(db, "oidc.scopes") or "").strip() or "openid profile email"
    redirect_uri = str(crud.get_setting_value(db, "oidc.redirect_uri") or "").strip() or None
    admin_idents = str(crud.get_setting_value(db, "oidc.admin_idents") or "")
    return {
        "issuer": issuer,
        "client_id": client_id,
        "client_secret": str(client_secret or ""),
        "scopes": scopes,
        "redirect_uri": redirect_uri,
        "admin_idents": {part.strip().lower() for part in re.split(r"[\s,;]+", admin_idents) if part.strip()},
    }


def _default_redirect_uri(request: Request, provider: str) -> str:
    """Redirect-URL aus der ankommenden Anfrage ableiten (hinter dem
    Vite-Proxy die Frontend-Origin, direkt vom Backend die eigene)."""
    return str(request.base_url).rstrip("/") + f"/api/auth/oauth/{provider}/callback"


def _safe_username(value: str) -> str:
    """OAuth-Claim zu einem gültigen lokalen Benutzernamen machen."""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", (value or "").strip())
    cleaned = cleaned.strip("-._") or "nutzer"
    if len(cleaned) < 3:
        cleaned = (cleaned + "___")[:3] if len(cleaned) < 3 else cleaned
    return cleaned[:30]


def _unique_username(db: Session, base: str) -> str:
    candidate = base
    suffix = 1
    while crud.get_user_by_username(db, candidate) is not None:
        suffix += 1
        candidate = f"{base[:27]}-{suffix}"
    return candidate


@app.get("/api/auth/oauth/providers")
def oauth_providers_endpoint(db: Session = Depends(get_db)):
    """Öffentlich: Liste der aktiven OIDC-Anbieter (leer = nicht konfiguriert)."""
    config = _oidc_config(db)
    if not config:
        return []
    provider = oidc.provider_id(config["issuer"])
    label = oidc.provider_id_label(config["issuer"])
    return [{"id": provider, "name": label, "issuer": config["issuer"]}]


@app.get("/api/auth/oauth/{provider}/redirect")
async def oauth_redirect_endpoint(provider: str, request: Request, db: Session = Depends(get_db)):
    """Schritt 1: Zum Authorization-Endpoint des Providers leiten (PKCE S256)."""
    config = _oidc_config(db)
    if not config or provider != oidc.provider_id(config["issuer"]):
        raise HTTPException(status_code=404, detail="OIDC-Anbieter ist nicht konfiguriert")
    verifier, challenge = oidc.pkce_pair()
    state = oidc.make_state(verifier)
    redirect_uri = config["redirect_uri"] or _default_redirect_uri(request, provider)
    url = await asyncio.to_thread(
        oidc.authorization_url,
        config["issuer"],
        config["client_id"],
        redirect_uri,
        state,
        challenge,
        config["scopes"],
    )
    return RedirectResponse(url, status_code=302)


@app.get("/api/auth/oauth/{provider}/callback")
async def oauth_callback_endpoint(provider: str, request: Request, db: Session = Depends(get_db)):
    """Schritt 2: Code tauschen, ID-Token prüfen, Nutzer zuordnen/anlegen,
    kurzlebiges Cookie setzen und zum Frontend (/login?oauth=1) leiten."""
    error_param = request.query_params.get("error")
    if error_param:
        return RedirectResponse("/login?oauth_error=1", status_code=303)
    code = request.query_params.get("code")
    state = request.query_params.get("state")
    try:
        config = _oidc_config(db)
        if not config or provider != oidc.provider_id(config["issuer"]):
            raise ValueError("OIDC-Anbieter ist nicht konfiguriert")
        if not code or not state:
            raise ValueError("code/state fehlen")
        verifier = oidc.parse_state(state)
        redirect_uri = config["redirect_uri"] or _default_redirect_uri(request, provider)
        tokens = await asyncio.to_thread(
            oidc.exchange_code,
            config["issuer"],
            config["client_id"],
            config["client_secret"],
            redirect_uri,
            code,
            verifier,
        )
        id_token = tokens.get("id_token")
        if not id_token:
            raise ValueError("Token-Antwort ohne id_token")
        claims = await asyncio.to_thread(oidc.verify_id_token, id_token, config["issuer"], config["client_id"])
        subject = str(claims.get("sub") or "")
        email = str(claims.get("email")) if claims.get("email") else None
        username_claim = str(
            claims.get("preferred_username")
            or claims.get("nickname")
            or (email.split("@")[0] if email else None)
            or subject
        )
        user = crud.find_user_by_identity(db, provider, subject, email, username_claim)
        if user is None:
            base_username = _safe_username(username_claim)
            username = _unique_username(db, base_username)
            idents = config["admin_idents"]
            is_admin = bool(idents) and (
                (email or "").lower() in idents or username_claim.lower() in idents
            )
            # Rollen bei OAuth-Neuanlage (Entscheidung 21.12.2026):
            # admin nur aus der Admin-Identen-Liste, selfservice wenn der
            # Account-Name bereits als Person hinterlegt ist (optionale
            # Verbindung Benutzerverwaltung ↔ Personen), sonst staff.
            if is_admin:
                role = "admin"
            elif crud.find_person_by_username(db, username) is not None:
                role = "selfservice"
            else:
                role = "staff"
            user = crud.create_user(db, username=username, password=secrets.token_urlsafe(32), role=role)
        crud.create_identity(db, user.id, provider, subject, email)
        _audit(db, "login", user, detail={"oauth": provider, "subject": subject}, request=request)
        cookie_token = auth.create_access_token(
            data={"sub": user.username, "purpose": "oauth"},
            expires_delta=timedelta(minutes=2),
        )
        response = RedirectResponse("/login?oauth=1", status_code=303)
        response.set_cookie(key="oauth_session", value=cookie_token, max_age=120, httponly=True, samesite="lax", path="/")
        return response
    except Exception as exc:
        # Ursache serverseitig protokollieren; der Browser bekommt nur die
        # generische Fehlermeldung (keine internen Details abgeben).
        logger.exception("OAuth-Callback fehlgeschlagen: %r", exc)
        return RedirectResponse("/login?oauth_error=1", status_code=303)


@app.get("/api/auth/oauth/exchange", response_model=Token)
def oauth_exchange_endpoint(request: Request, response: Response, db: Session = Depends(get_db)):
    """Schritt 3 (Frontend): kurzlebiges OAuth-Cookie gegen ein volles
    Access-Token tauschen; das Cookie wird dabei gelöscht (einmalig nutzbar)."""
    cookie_token = request.cookies.get("oauth_session")
    if not cookie_token:
        raise HTTPException(status_code=401, detail="Kein OAuth-Login-Pending")
    try:
        payload = jwt.decode(cookie_token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
    except Exception:
        raise HTTPException(status_code=401, detail="OAuth-Login abgelaufen oder ungültig")
    if payload.get("purpose") != "oauth":
        raise HTTPException(status_code=401, detail="OAuth-Login abgelaufen oder ungültig")
    username = payload.get("sub")
    user = db.query(models.User).filter(models.User.username == username).first()
    if user is None:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["user_not_found"])
    response.delete_cookie("oauth_session", path="/")
    access_token = auth.create_access_token(data={"sub": user.username})
    return Token(access_token=access_token)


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
    bands = crud.get_all_bands(db)
    if current_user.role == "selfservice":
        # selfservice sieht nur das/die eigenen Bändchen (Punkt 10)
        own = crud.find_person_by_username(db, current_user.username)
        if own is None:
            return []
        return [_band_read(band) for band in bands if band.person_id == own.id]
    return [_band_read(band) for band in bands]


def _require_own_band(db: Session, current_user: models.User, band: models.Band) -> None:
    """selfservice darf nur das eigene Bändchen einsehen."""
    if current_user.role == "selfservice":
        own = crud.find_person_by_username(db, current_user.username)
        if own is None or band.person_id != own.id:
            raise HTTPException(status_code=403, detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt")


@app.get("/api/bands/{band_id}", response_model=BandRead)
def get_band(band_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    band = crud.get_band(db, band_id)
    _require_own_band(db, current_user, band)
    return _band_read(band)


@app.post("/api/bands/{band_id}/issue", response_model=IssueRead)
def issue_band(band_id: int, payload: IssueCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    person = None
    person_name = payload.person_name
    if payload.person_id is not None:
        person = crud.get_person(db, payload.person_id)
        person_name = person.full_name
    band = crud.get_band(db, band_id)
    issue = crud.issue_band(db, band_id, current_user.id, person=person, person_name=person_name)
    entry = _audit(db, "band.issue", current_user, entity="band", entity_id=band_id, detail={"person_name": person_name}, request=request)
    if entry is not None:
        issue.audit_id = entry.id
    # Runde 3 (Punkte 1/2/21): Ereignis-Hook (E-Mail/Webhook laufen asynchron)
    notify.enqueue_event("issue", _notify_context(db, current_user, person=person, band_number=band.number))
    return issue


@app.post("/api/bands/{band_id}/return", response_model=IssueRead)
def return_band(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    band = crud.get_band(db, band_id)
    person = band.person
    ret = crud.return_band(db, band_id, current_user.id)
    entry = _audit(db, "band.return", current_user, entity="band", entity_id=band_id, request=request)
    if entry is not None:
        ret.audit_id = entry.id
    notify.enqueue_event("return", _notify_context(db, current_user, person=person, band_number=band.number))
    return ret


@app.post("/api/bands/{band_id}/reserve", response_model=IssueRead)
def reserve_band_endpoint(band_id: int, payload: ReserveCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    person = crud.get_person(db, payload.person_id)
    issue = crud.reserve_band(db, band_id, current_user.id, person)
    _audit(db, "band.reserve", current_user, entity="band", entity_id=band_id, detail={"person_name": person.full_name}, request=request)
    return issue


@app.post("/api/bands/{band_id}/cancel-reserve", response_model=IssueRead)
def cancel_reserve_endpoint(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    ret = crud.cancel_reserve(db, band_id, current_user.id)
    _audit(db, "band.cancel_reserve", current_user, entity="band", entity_id=band_id, request=request)
    return ret


@app.post("/api/bands/{band_id}/loss", response_model=IssueRead)
def loss_band_endpoint(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    band = crud.get_band(db, band_id)
    person = band.person
    ret = crud.lose_band(db, band_id, current_user.id)
    entry = _audit(db, "band.loss", current_user, entity="band", entity_id=band_id, request=request)
    if entry is not None:
        ret.audit_id = entry.id
    # Punkt 7: Verlust erzeugt zusätzlich eine In-App-Benachrichtigung
    # (erledigt der Notify-Worker für Ereignis „loss“).
    notify.enqueue_event("loss", _notify_context(db, current_user, person=person, band_number=band.number))
    return ret


@app.post("/api/bands/{band_id}/restore", response_model=IssueRead)
def restore_band_endpoint(band_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    ret = crud.restore_band(db, band_id, current_user.id)
    _audit(db, "band.restore", current_user, entity="band", entity_id=band_id, request=request)
    return ret


@app.post("/api/bands/{band_id}/swap")
def swap_band_endpoint(band_id: int, payload: SwapCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_write_access(current_user)
    ret = crud.swap_bands(db, band_id, payload.target_band_id, current_user.id)
    _audit(db, "band.swap", current_user, entity="band", entity_id=band_id, detail={"target_band_id": payload.target_band_id}, request=request)
    return ret


@app.get("/api/bands/{band_id}/history")
def band_history_endpoint(band_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_own_band(db, current_user, crud.get_band(db, band_id))
    return crud.get_band_history(db, band_id)


# ---------------------------------------------------------------------------
# Runde 6: globale Suche, Rückgängig, „Falsches Bändchen" (Punkte 34, 36, 37)
# ---------------------------------------------------------------------------

# Undo-Fenster (Punkt 36): nur Aktionen der letzten 5 Minuten, nur die eigene.
UNDO_WINDOW = timedelta(minutes=5)
UNDOABLE_ACTIONS = {"band.issue", "band.return", "band.loss"}


@app.get("/api/search", response_model=models.SearchResults)
def search_endpoint(
    q: str = Query(..., min_length=1, max_length=100),
    limit: int = Query(10, ge=1, le=50),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Globale Suche über Personen, Bändchen und Ereignisse (Punkt 34).

    Selfservice ist ausgeschlossen (dürfte keine fremden Daten durchsuchen);
    Admin, Mitarbeiter und Nur-Lesen dürfen suchen.
    """
    if current_user.role == "selfservice":
        raise HTTPException(
            status_code=403,
            detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt",
        )
    return crud.search_all(db, q.strip(), limit)


@app.post("/api/undo")
def undo_endpoint(
    payload: models.UndoRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Eine eigene Aktion der letzten 5 Minuten rückgängig machen (Punkt 36).

    Rückgabe einer Ausgabe → Band wird zurückgenommen (bestehende
    Return-Logik); Rücknahme einer Ausgabe → erneute Ausgabe mit
    Verweis; Verlustmeldung → Wieder-Auffinden (Restore).  Das Undo
    selbst wird als Audit-Eintrag ``action=undo`` protokolliert.
    """
    _require_write_access(current_user)
    entry = crud.get_audit_entry(db, payload.action_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Aktion nicht gefunden")
    if entry.user_id != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="Nur die eigene Aktion kann rückgängig gemacht werden",
        )
    if entry.action not in UNDOABLE_ACTIONS:
        raise HTTPException(
            status_code=400,
            detail="Diese Aktion kann nicht rückgängig gemacht werden",
        )
    age = datetime.utcnow() - entry.ts
    if age > UNDO_WINDOW:
        raise HTTPException(
            status_code=409,
            detail="Die 5-Minuten-Frist für „Rückgängig“ ist abgelaufen",
        )
    if crud.is_action_undone(db, entry.id):
        raise HTTPException(
            status_code=409,
            detail="Die Aktion wurde bereits rückgängig gemacht",
        )
    band_id = entry.entity_id
    if band_id is None:
        raise HTTPException(status_code=400, detail="Aktion enthält kein Bändchen")

    if entry.action == "band.issue":
        # Ausgabe rückgängig = Rücknahme (ohne neuen Issue-Eintrag).
        crud.return_band(db, band_id, current_user.id)
    elif entry.action == "band.return":
        # Rücknahme rückgängig = erneute Ausgabe mit Verweis.
        detail = {}
        if entry.detail:
            try:
                detail = json.loads(entry.detail)
            except (ValueError, TypeError):
                detail = {}
        person_name = detail.get("person_name")
        person = None
        if person_name:
            person = crud._resolve_person_by_name(db, person_name)
        crud.issue_band(db, band_id, current_user.id, person=person, person_name=None if person else person_name)
    else:  # band.loss
        # Verlust Rückgängig = wieder auffinden.
        crud.restore_band(db, band_id, current_user.id)

    _audit(
        db,
        "undo",
        current_user,
        entity="audit_log",
        entity_id=entry.id,
        detail={"undo_of": entry.action, "band_id": band_id},
        request=request,
    )
    return {"undone": entry.action, "band_id": band_id}


@app.post("/api/bands/{band_id}/wrong-band")
def wrong_band_endpoint(
    band_id: int,
    payload: models.WrongBandCreate,
    request: Request,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """„Falsches Bändchen“-Korrektur (Punkt 37).

    Das falsch ausgegebene Band wird zurückgenommen und das korrekt
    gemeinte (verfügbare) Band an dieselbe Person ausgegeben.  Die
    Begründung ist Pflicht und landet im Audit-Log.
    """
    _require_write_access(current_user)
    reason = (payload.reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="Begründung ist erforderlich")
    result = crud.wrong_band_correction(db, band_id, payload.correct_band_id, current_user.id)
    _audit(
        db,
        "band.wrong_band",
        current_user,
        entity="band",
        entity_id=band_id,
        detail={"reason": reason, "correct_band_id": payload.correct_band_id},
        request=request,
    )
    return result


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
    "person_phone",
    "issued_date",
    "returned_date",
]


@app.get("/api/export")
def export_endpoint(request: Request, format: str = "json", db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if current_user.role == "selfservice":
        # Der Export enthält alle Personen/Bändchen – für selfservice gesperrt
        raise HTTPException(status_code=403, detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt")
    data = crud.generate_export_data(db)
    _audit(db, "export", current_user, detail={"format": format}, request=request)
    if format == "xlsx":
        # Runde 4 (Punkt 17): XLSX-Download mit Blattstruktur
        content = xlsxio.write_export_xlsx(db)
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": "attachment; filename=export.xlsx"},
        )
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
                f"{row.get('person_phone', '')};"
                f"{row['issued_date']};"
                f"{row['returned_date']}"
            )
        return PlainTextResponse(
            "\n".join(lines),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": "attachment; filename=export.csv"},
        )
    return JSONResponse(data)


@app.get("/api/export.xlsx")
def export_xlsx_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Runde 4 (Punkt 17): XLSX-Download (Blätter: Personen, Bändchen,
    Ausgaben, Nummernkreise, Gruppen)."""
    if current_user.role == "selfservice":
        raise HTTPException(status_code=403, detail="Diese Aktion ist für den Nur-Lesen-Zugang nicht erlaubt")
    _audit(db, "export", current_user, detail={"format": "xlsx"}, request=request)
    content = xlsxio.write_export_xlsx(db)
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=export.xlsx"},
    )


# ---------------------------------------------------------------------------
# Druckberichte (Runde 4, Punkt 18)
# ---------------------------------------------------------------------------

def _user_for_report(request: Request, db: Session = Depends(get_db)) -> models.User:
    """Auth für Bericht-Endpoints: Header *oder* ``?token=``-Query.

    Der Query-Parameter erlaubt ``window.open``/neuer Browser-Tab aus der UI,
    wo sich kein Authorization-Header setzen lässt.
    """
    token = request.query_params.get("token")
    if not token:
        header = request.headers.get("authorization") or ""
        if header.startswith("Bearer "):
            token = header[len("Bearer "):]
    if not token:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    try:
        payload = jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
        username = payload.get("sub")
        if username is None or payload.get("purpose") is not None:
            raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["invalid_credentials"])
    user = db.query(models.User).filter(models.User.username == username).first()
    if user is None:
        raise HTTPException(status_code=401, detail=i18n.MESSAGES["user_not_found"])
    return user


def _report_pdf(request: Request, kind: str, db: Session) -> Response:
    current_user = _user_for_report(request, db)
    _require_admin(current_user)
    date_param = request.query_params.get("date")
    day = _parse_german_date(date_param) if date_param else None
    if date_param and day is None:
        raise HTTPException(status_code=400, detail="Ungültiges Datum (erwartet JJJJ-MM-TT oder TT.MM.JJJJ)")
    if kind == "daily":
        content = bytes(pdfreport.build_daily_report(db, day))
        filename = f"tagesbericht-{(day or date.today()).isoformat()}.pdf"
    elif kind == "weekly":
        content = bytes(pdfreport.build_weekly_report(db, day))
        filename = f"wochenbericht-{(day or date.today()).isoformat()}.pdf"
    else:
        raise HTTPException(status_code=404, detail="Unbekannter Bericht")
    _audit(db, f"report.{kind}", current_user, detail={"date": (day.isoformat() if day else None)}, request=request)
    return Response(
        content=content,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename={filename}"},
    )


@app.get("/api/reports/daily.pdf")
def report_daily(request: Request, db: Session = Depends(get_db)):
    """Tagesbericht als A4-PDF (Punkt 18, Admin)."""
    return _report_pdf(request, "daily", db)


@app.get("/api/reports/weekly.pdf")
def report_weekly(request: Request, db: Session = Depends(get_db)):
    """Wochenbericht als A4-PDF (Punkt 18, Admin)."""
    return _report_pdf(request, "weekly", db)


@app.get("/api/reports/stats.pdf")
def report_stats(request: Request, days: int = 30, db: Session = Depends(get_db)):
    """Statistik-Bericht als A4-PDF (Punkt 32, Admin)."""
    _user_for_report(request, db)  # Auth prüfen; Inhalt ist nicht sensibel
    content = bytes(pdfreport.build_stats_pdf(db, days))
    return Response(
        content=content,
        media_type="application/pdf",
        headers={"Content-Disposition": "inline; filename=statistik.pdf"},
    )


# ---------------------------------------------------------------------------
# Statistiken (Runde 5, Punkte 25, 26, 27, 29, 30, 32)
# ---------------------------------------------------------------------------

@app.get("/api/stats/summary")
def stats_summary(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Kennzahlen-Kacheln (Punkt 25)."""
    _require_stats_access(current_user)
    return stats.summary(db)


@app.get("/api/stats/series")
def stats_series(granularity: str = "day", days: int = 30, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Verlaufs-Diagramm: Ausgaben/Rückgaben je Tag/Woche/Monat (Punkt 26)."""
    _require_stats_access(current_user)
    return stats.series(db, granularity, days)


@app.get("/api/stats/availability")
def stats_availability(days: int = 7, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Verfügbarkeitskurve: Proben alle 6 h (Punkt 27)."""
    _require_stats_access(current_user)
    return stats.availability(db, days)


@app.get("/api/stats/top")
def stats_top(metric: str = "persons", days: int = 30, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Top-Listen: meistgenutzte Personen/Bändchen + Tragezeiten (Punkt 29)."""
    _require_stats_access(current_user)
    return stats.top(db, metric, days)


@app.get("/api/stats/groups")
def stats_groups(days: int = 30, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Statistik pro Trainingsgruppe (Punkt 30)."""
    _require_stats_access(current_user)
    return stats.group_stats(db, days)


@app.get("/api/stats/export.csv")
def stats_export_csv(days: int = 30, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Statistik-Export als CSV (Punkt 32)."""
    _require_stats_access(current_user)
    content = stats.export_csv(db, days)
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=statistik.csv"},
    )


# ---------------------------------------------------------------------------
# Live-Anzeigemodus (Runde 5, Punkt 31) – bewusst öffentlich/PIN-frei
# ---------------------------------------------------------------------------

@app.get("/api/live")
def live_endpoint(db: Session = Depends(get_db)):
    """Nur unempfindliche Daten für den TV/Wand-Modus (Punkt 31): Zähl-
    zahlen, letzte Ereignisse ohne E-Mail-Adressen/Personendetails."""
    s = stats.summary(db)
    recent = (
        db.query(models.Issue)
        .order_by(models.Issue.timestamp.desc())
        .limit(10)
        .all()
    )
    _ACTION_SHORT = {
        "ISSUE": "ausgegeben",
        "RETURN": "zurückgegeben",
        "RESERVE": "reserviert",
        "CANCEL_RESERVE": "Reservierung storniert",
        "LOSS": "verloren",
        "RESTORE": "wieder aufgefunden",
        "SWAP_OUT": "getauscht",
        "SWAP_IN": "getauscht",
    }
    events = []
    for issue in recent:
        band = db.query(models.Band).filter(models.Band.id == issue.band_id).first()
        events.append({
            "aktion": _ACTION_SHORT.get(issue.action, issue.action),
            "band": band.number if band else None,
            "zeit": issue.timestamp.strftime("%d.%m.%Y %H:%M") if issue.timestamp else "",
        })
    return {"summary": s, "events": events}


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
    (z. B. „email.smtp_password“, „nextcloud.token“, „oidc.client_secret“)."""
    lowered = (key or "").lower()
    return "password" in lowered or "token" in lowered or "secret" in lowered


def _mask_settings(values: dict) -> dict:
    """Secrets werden als „***“ (gesetzt) bzw. ``None`` (nicht gesetzt) maskiert."""
    masked = {
        key: ("***" if _is_secret_key(key) and value not in (None, "") else value)
        for key, value in values.items()
    }
    # Runde 3 (Punkt 21): Webhook-Geheimnisse in der Liste maskieren.
    if isinstance(masked.get("webhooks.list"), list):
        masked["webhooks.list"] = [
            {
                **entry,
                "secret": "***" if isinstance(entry, dict) and entry.get("secret") else "",
            }
            if isinstance(entry, dict)
            else entry
            for entry in masked["webhooks.list"]
        ]
    return masked


def _merge_webhook_secrets(db: Session, new_list) -> list:
    """Beim Speichern: Einträge ohne/„***“-Geheimnis behalten das gespeicherte
    Geheimnis (Vergleich über die URL, case-insensitive)."""
    raw = crud.get_setting_value(db, "webhooks.list")
    existing = {}
    if isinstance(raw, list):
        existing = {
            str(entry.get("url", "")).strip().lower(): str(entry.get("secret") or "")
            for entry in raw
            if isinstance(entry, dict)
        }
    merged = []
    for entry in new_list or []:
        if not isinstance(entry, dict):
            continue
        entry = dict(entry)
        secret = entry.get("secret")
        if secret in (None, "", "***"):
            entry["secret"] = existing.get(str(entry.get("url", "")).strip().lower(), "")
        merged.append(entry)
    return merged


# ---------------------------------------------------------------------------
# Erscheinungsbild (Skins): Skin-Kennung, Logo-URL und Umgebungs-Badge sind
# Einstellungen pro Installation – damit sich ein Testsystem unmistakbar vom
# Produktivsystem unterscheiden lässt. Keine Geheimnisse: öffentlich lesbar
# (die Anmeldeseite braucht sie schon vor dem Login), schreiben nur Admins
# per PUT /api/settings (Validierung in _validate_appearance_keys).
# ---------------------------------------------------------------------------

SKIN_IDS = ("moon", "dlrg")

_LOGO_URL_RE = re.compile(r"^(https?://|/|data:image/)")


def _validate_appearance_keys(settings: dict) -> None:
    """Erscheinungs-Keys eines Settings-PUTs prüfen (400 mit deutschem Detail)."""
    skin = settings.get("ui.skin")
    if skin not in (None, "") and skin not in SKIN_IDS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unbekannter Skin. Erlaubt: " + ", ".join(SKIN_IDS),
        )
    logo = settings.get("ui.logo_url")
    if logo not in (None, ""):
        if not isinstance(logo, str) or not _LOGO_URL_RE.match(logo):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Logo muss eine URL (http(s)://…), ein Pfad (/…) oder data:image/… sein",
            )


@app.get("/api/appearance")
def get_appearance(db: Session = Depends(get_db)):
    """Öffentliches Erscheinungsbild ohne Anmeldung: Skin, Logo-URL, Badge.

    Nur darstellungsrelevante Werte aus den Einstellungen – keine Secrets.
    """
    return {
        "skin": crud.get_setting_value(db, "ui.skin") or "moon",
        "logo_url": crud.get_setting_value(db, "ui.logo_url") or "",
        "env_badge": crud.get_setting_value(db, "ui.env_badge") or "",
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
    settings = dict(payload.settings)
    _validate_appearance_keys(settings)
    if isinstance(settings.get("webhooks.list"), list):
        settings["webhooks.list"] = _merge_webhook_secrets(db, settings["webhooks.list"])
    updated = crud.update_settings(db, settings)
    changed = [key for key, value in settings.items() if value != ""]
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


# ---------------------------------------------------------------------------
# Benachrichtigungen & Kommunikation (Runde 3: Punkte 1, 2, 3, 21)
# ---------------------------------------------------------------------------

def _notify_context(
    db: Session,
    current_user: models.User | None,
    person: models.Person | None = None,
    band_number: int | str | None = None,
) -> dict:
    """Kontext für Ereignis-Hooks/E-Mails: Platzhalter {name}, {band},
    {person}, {datum} (+ intern ``email``/``actor``)."""
    name = person.full_name if person is not None else (current_user.username if current_user else "")
    return {
        "name": name or "",
        "band": "" if band_number is None else str(band_number),
        "person": name or "",
        "datum": datetime.now().strftime("%d.%m.%Y"),
        "email": person.email if person is not None else None,
        "actor": current_user.username if current_user else "",
    }


@app.get("/api/notifications", response_model=NotificationPage)
def list_notifications(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
    unread: bool = Query(False),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    """In-App-Benachrichtigungen (Punkt 7): eigene + (für Admins) globale."""
    page = crud.get_notifications(
        db,
        user_id=current_user.id,
        is_admin=current_user.role == "admin",
        unread_only=unread,
        limit=limit,
        offset=offset,
    )
    return NotificationPage(**page)


@app.get("/api/notifications/unread-count")
def unread_notification_count(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Anzahl ungelesener Benachrichtigungen (Glocke/Badge im Frontend)."""
    return {"unread": crud.count_unread_notifications(db, current_user.id, current_user.role == "admin")}


@app.post("/api/notifications/read-all")
def read_all_notifications(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Alle sichtbaren Benachrichtigungen als gelesen markieren."""
    count = crud.mark_all_notifications_read(db, current_user.id, current_user.role == "admin")
    _audit(db, "notifications.read_all", current_user, detail={"count": count}, request=request)
    return {"detail": f"{count} Benachrichtigungen als gelesen markiert", "count": count}


@app.delete("/api/notifications/{notification_id}")
def delete_notification_endpoint(notification_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Eine Benachrichtigung löschen."""
    if not crud.delete_notification(db, notification_id, current_user.id, current_user.role == "admin"):
        raise HTTPException(status_code=404, detail="Benachrichtigung nicht gefunden")
    _audit(db, "notifications.delete", current_user, entity="notification", entity_id=notification_id, request=request)
    return {"detail": "Benachrichtigung gelöscht"}


@app.get("/api/email-templates")
def email_templates_endpoint(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """E-Mail-Vorlagen (Punkt 2): aktive bzw. Standard-Vorlage je Ereignis."""
    _require_admin(current_user)
    result = {}
    for event in notify.EVENTS:
        active = notify.get_template(db, event)
        default = notify.DEFAULT_TEMPLATES.get(event, {"subject": "", "body": ""})
        result[event] = {
            "subject": active["subject"],
            "body": active["body"],
            "is_custom": active != default,
            "default_subject": default["subject"],
            "default_body": default["body"],
        }
    return result


@app.post("/api/notify/test-email")
async def test_email_endpoint(payload: dict = None, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Test-Mail senden (Punkt 1): an die angegebene Adresse oder die
    Admin-Empfängerliste. Antwortigt mit 400, wenn der Versand fehlschlägt."""
    _require_admin(current_user)
    cfg = notify.email_config(db)
    if cfg is None:
        raise HTTPException(status_code=400, detail="E-Mail-Versand ist nicht aktiviert oder SMTP-Host fehlt")
    to = (payload or {}).get("to")
    recipients = [to] if to else notify._split_recipients(crud.get_setting_value(db, "email.admin_recipients"))
    if not recipients:
        raise HTTPException(status_code=400, detail="Keine Empfänger angegeben (Feld „to“ oder Admin-Empfängerliste)")
    context = {
        "name": current_user.username,
        "band": "",
        "person": "",
        "datum": datetime.now().strftime("%d.%m.%Y"),
        "email": None,
        "actor": current_user.username,
    }
    template = notify.get_template(db, "issue")
    subject = notify.render_template(template["subject"], context)
    body = notify.render_template(template["body"], context)
    try:
        await asyncio.to_thread(notify.send_email_sync, cfg, recipients, subject, body)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Versand fehlgeschlagen: {exc}")
    _audit(db, "notify.test_email", current_user, detail={"recipients": len(recipients)}, request=None)
    return {"detail": f"Test-Mail an {len(recipients)} Empfänger gesendet", "count": len(recipients)}


@app.post("/api/notify/test-webhook")
async def test_webhook_endpoint(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Test-Event an alle konfigurierten Webhooks senden (Punkt 21)."""
    _require_admin(current_user)
    targets = notify.get_webhook_targets(db)
    if not targets:
        raise HTTPException(status_code=400, detail="Keine Webhooks konfiguriert (oder Webhooks deaktiviert)")
    results = []
    for target in targets:
        payload = {
            "event": "test",
            "ts": datetime.utcnow().isoformat() + "Z",
            "actor": current_user.username,
            "payload": {"name": "Test-Event", "band": "", "person": "", "datum": datetime.now().strftime("%d.%m.%Y")},
        }
        try:
            await asyncio.to_thread(notify.post_webhook_sync, target, payload)
            results.append({"name": target["name"] or target["url"], "ok": True})
        except Exception as exc:
            results.append({"name": target["name"] or target["url"], "ok": False, "error": str(exc)})
    _audit(db, "notify.test_webhook", current_user, detail={"results": results}, request=None)
    ok = all(r["ok"] for r in results)
    return {"detail": "Webhook-Test abgeschlossen", "results": results, "ok": ok}


@app.post("/api/reminders/run")
def run_reminders_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Rückgabe-Erinnerung manuell anstoßen (Punkt 3; nutzt die
    Konfiguration ``reminders.days``)."""
    _require_admin(current_user)
    count = notify.run_reminders(db)
    _audit(db, "reminders.run", current_user, detail={"reminded": count}, request=request)
    return {"detail": f"{count} Erinnerungen erzeugt", "reminded": count}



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
        "last_backup": backup.LAST_BACKUP.isoformat() + "Z" if backup.LAST_BACKUP is not None else None,
        "last_nextcloud_upload": scheduler.LAST_NEXTCLOUD_UPLOAD.isoformat() + "Z" if scheduler.LAST_NEXTCLOUD_UPLOAD is not None else None,
        "version": app.version,
    }


# ---------------------------------------------------------------------------
# Backup, Integrität & Nextcloud (Runde 4, Punkte 24, 45, 15/16)
# ---------------------------------------------------------------------------

@app.post("/api/backup/run")
def run_backup_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Manueller SQLite-Backup-Lauf (Punkt 24, Admin) – u. a. für Tests."""
    _require_admin(current_user)
    try:
        info = backup.run_backup(db)
        _audit(db, "backup.run", current_user, detail={"path": info["path"], "size": info["size"]}, request=request)
        return {"detail": "Backup erstellt", **info}
    except Exception as e:
        try:
            crud.add_notification(db, "backup_error", f"Backup fehlgeschlagen: {e}")
            crud.add_audit_log(db, action="backup.failed", user_id=current_user.id, detail={"error": str(e)})
        except Exception:
            pass
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/integrity/check")
def integrity_check_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Manuelle DB-Integritätsprüfung (Punkt 45, Admin)."""
    _require_admin(current_user)
    result = backup.run_integrity_check(db)
    _audit(db, "integrity.check", current_user, detail={"ok": result.get("ok")}, request=request)
    return result


@app.post("/api/nextcloud/upload")
def nextcloud_upload_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Manueller Nextcloud-Upload der Export-Dateien (Punkte 15/16, Admin)."""
    _require_admin(current_user)
    try:
        files: dict = {}
        for name in ("export.json", "export.csv", "export.xlsx"):
            path = os.path.join(scheduler.EXPORT_DIR, name)
            if os.path.isfile(path):
                with open(path, "rb") as f:
                    files[name] = f.read()
        if not files:
            raise nextcloud.NextcloudError("Keine Export-Dateien vorhanden – bitte erst Export auslösen")
        uploaded = nextcloud.upload_files(db, files)
        nextcloud.record_success(db, uploaded)
        scheduler.LAST_NEXTCLOUD_UPLOAD = datetime.utcnow()
        _audit(db, "nextcloud.upload", current_user, detail={"files": uploaded}, request=request)
        return {"detail": f"{len(uploaded)} Datei(en) hochgeladen", "files": uploaded}
    except nextcloud.NextcloudError as e:
        try:
            nextcloud.notify_failure(db, str(e))
            crud.add_audit_log(db, action="nextcloud.upload_failed", user_id=current_user.id, detail={"error": str(e)})
        except Exception:
            pass
        raise HTTPException(status_code=502, detail=str(e))


# ---------------------------------------------------------------------------
# Geo-Referenzdaten: PLZ/Ort/Vorwahl (opt-in; siehe geodata.py)
# ---------------------------------------------------------------------------

@app.get("/api/geo/status")
def geo_status_endpoint(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Sync-Status + Quellen-Fingerprints (Admin)."""
    _require_admin(current_user)
    return geodata.status(db)


@app.post("/api/geo/sync")
def geo_sync_endpoint(request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Fremddaten jetzt laden (Admin). Läuft synchron; blockiert nur diesen Request."""
    _require_admin(current_user)
    result = geodata.run_sync(db)
    _audit(db, "geo.sync", current_user, entity="geo", detail={"result": {k: v for k, v in result.items() if k != "sources"}}, request=request)
    return result


@app.get("/api/geo/plz-suggest")
def geo_plz_suggest_endpoint(q: str = "", db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Autovervollständigung PLZ→Ort (jeder eingeloggte User).

    Ohne aktivierten Sync (leere Tabelle) immer ``[]`` – die Anwendung
    bleibt damit ohne Fremddaten vollständig nutzbar.
    """
    return crud.plz_suggest(db, q)


# ---------------------------------------------------------------------------
# Startup – launch background export worker
# ---------------------------------------------------------------------------

@app.on_event("startup")
def start_background_tasks():
    # No default admin user is created automatically.
    # The frontend should prompt the user to create the first account.
    loop = asyncio.get_event_loop()
    loop.create_task(scheduler.export_worker(SessionLocal))
    # Runde 3: Benachrichtigungs-Worker (E-Mail/Webhooks, Punkt 1/21) und
    # tägliche Rückgabe-Erinnerung (Punkt 3).
    notify.start_worker(SessionLocal)
    loop.create_task(scheduler.reminder_worker(SessionLocal))
    # Runde 4: tägliches Backup (Punkt 24) + Integritätsprüfung (Punkt 45).
    loop.create_task(scheduler.maintenance_worker(SessionLocal))
    # Geo-Referenzdaten (PLZ/Ort/Vorwahl): Auto-Update alle
    # ``geo.interval_days`` Tage (Default 14), nur wenn aktiviert.
    loop.create_task(scheduler.geo_worker(SessionLocal))


# ---------------------------------------------------------------------------
# Person endpoints
# ---------------------------------------------------------------------------

@app.get("/api/persons", response_model=list[PersonRead])
def list_persons(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    # Every logged-in user may read the person list (needed for issue dialog);
    # changes are admin-only. selfservice sieht ausschließlich die eigene
    # Person (Verknüpfung über den Account-Namen), sonst none.
    if current_user.role == "selfservice":
        own = crud.find_person_by_username(db, current_user.username)
        return [own] if own is not None else []
    return crud.get_all_persons(db)


@app.get("/api/persons/{person_id}", response_model=PersonRead)
def get_person_endpoint(person_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _require_own_person(db, current_user, person_id)
    return crud.get_person(db, person_id)


@app.post("/api/persons", response_model=PersonRead)
def create_person_endpoint(person: PersonCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    # Punkt 10: Personen anlegen darf auch staff (Tresen) – Löschen bleibt Admin.
    _require_write_access(current_user)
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
        phone=person.phone,
        plz=person.plz,
        ort=person.ort,
    )
    # Weiche Warnungen (z. B. Vorwahl↔Ort-Missmatch) ans Response hängen.
    created.warnings = crud.person_warnings(db, created)
    _audit(db, "person.create", current_user, entity="person", entity_id=created.id, detail={"name": created.full_name}, request=request)
    # Runde 3 (Punkte 1/2/21): Ereignis-Hook „person_created“
    notify.enqueue_event("person_created", _notify_context(db, current_user, person=created))
    return created


@app.put("/api/persons/{person_id}", response_model=PersonRead)
def update_person_endpoint(person_id: int, person: PersonUpdate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    # Punkt 10: Personen bearbeiten darf auch staff.
    _require_write_access(current_user)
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
        phone=person.phone,
        plz=person.plz,
        ort=person.ort,
    )
    # Weiche Warnungen (z. B. Vorwahl↔Ort-Missmatch) ans Response hängen.
    updated.warnings = crud.person_warnings(db, updated)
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
    _require_own_person(db, current_user, person_id)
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
    _require_own_person(db, current_user, person_id)
    return crud.get_person_history(db, person_id)


@app.post("/api/persons/{person_id}/issue", response_model=IssueRead)
def issue_band_to_person_endpoint(person_id: int, payload: PersonIssueCreate, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Issue an available band to this person (band actions from the person view)."""
    _require_write_access(current_user)
    person = crud.get_person(db, person_id)
    band = crud.get_band(db, payload.band_id)
    # make sure the selected band really is free
    if band.status not in (models.BAND_STATUSES[0],):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Band {band.number} ist nicht verfügbar (Status: {band.status})",
        )
    issue = crud.issue_band(db, band.id, current_user.id, person=person)
    entry = _audit(db, "band.issue", current_user, entity="band", entity_id=band.id, detail={"person_name": person.full_name}, request=request)
    if entry is not None:
        issue.audit_id = entry.id
    # Runde 3 (Punkte 1/2/21): Ereignis-Hook (E-Mail/Webhooks laufen asynchron)
    notify.enqueue_event("issue", _notify_context(db, current_user, person=person, band_number=band.number))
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
    "telefon": "phone",
    "phone": "phone",
    "handy": "phone",
    "handynummer": "phone",
    "mobil": "phone",
    "mobile": "phone",
    "telephone": "phone",
    "plz": "plz",
    "postleitzahl": "plz",
    "zip": "plz",
    "ort": "ort",
    "stadt": "ort",
    "city": "ort",
    "town": "ort",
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


def _import_preview(header_map: dict, rows: list) -> dict:
    """Import-Vorschau (Punkt 23): prüft Zeilen, schreibt **nichts**.

    Liefert ``{total, valid, invalid: [{zeile, feld, fehler}], preview}``.
    Eine Zeile ist ungültig, wenn der Pflicht-Systemwert Nachname fehlt.
    """
    invalid: list = []
    preview: list = []
    valid = 0
    for index, row in enumerate(rows, start=2):  # Zeile 1 = Kopfzeile
        surname = ""
        for col, field in header_map.items():
            if field != "surname":
                continue
            value = (row.get(col) or "").strip()
            if value in ("-", "–"):
                value = ""
            if value:
                surname = value
                break
        if not surname:
            invalid.append({"zeile": index, "feld": "Nachname", "fehler": "Pflichtfeld fehlt"})
            if len(invalid) >= 200:
                break
            continue
        email_col = _first_col(header_map, "email")
        email_value = (row.get(email_col) or "").strip() if email_col else ""
        if email_value in ("-", "–"):
            email_value = ""
        if email_value and not crud.is_valid_email(email_value):
            invalid.append({"zeile": index, "feld": "E-Mail", "fehler": "Ungültige E-Mail-Adresse"})
            if len(invalid) >= 200:
                break
            continue
        valid += 1
        if len(preview) < 20:
            preview.append({
                "zeile": index,
                "nachname": surname,
                "vorname": (row.get(_first_col(header_map, "given_name")) or "").strip(),
                "geburtsdatum": (row.get(_first_col(header_map, "birthdate")) or "").strip(),
                "geschlecht": (row.get(_first_col(header_map, "gender")) or "").strip(),
                "email": (row.get(_first_col(header_map, "email")) or "").strip(),
            })
    return {"total": len(rows), "valid": valid, "invalid": invalid, "preview": preview}


def _first_col(header_map: dict, field: str):
    """Erste Quellspalte, die auf ein Person-Feld mappt (oder ``None``)."""
    for col, target in header_map.items():
        if target == field:
            return col
    return None


@app.post("/api/persons/import")
def import_persons(
    request: Request,
    file: UploadFile = File(...),
    dry_run: bool = Query(False, description="Nur prüfen, nichts speichern (Punkt 23)"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    # Punkt 10: Import darf auch staff (z. B. Mitgliederliste einspielen).
    _require_write_access(current_user)
    try:
        raw = file.file.read()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Datei konnte nicht gelesen werden: {e}")
    if xlsxio.is_xlsx(raw):
        # Runde 4 (Punkt 22): XLSX – erstes Blatt (oder „personenTable“)
        try:
            fieldnames, rows = xlsxio.read_xlsx_rows(raw)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"XLSX konnte nicht gelesen werden: {e}")
        header_map = _matched_fields(fieldnames)
    else:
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
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=400, detail=str(e))
    if not fieldnames:
        raise HTTPException(status_code=400, detail="Datei ohne Kopfzeile bzw. Felder erkannt")
    if "surname" not in header_map.values():
        raise HTTPException(
            status_code=400,
            detail="Ungültiges Format: Spalte „Nachname“ (oder „Name“) fehlt",
        )
    if dry_run:
        # Runde 4 (Punkt 23): Vorschau – prüft Zeilen, speichert nichts.
        preview = _import_preview(header_map, rows)
        _audit(
            db,
            "person.import_preview",
            current_user,
            detail={
                "total": preview["total"],
                "valid": preview["valid"],
                "invalid": len(preview["invalid"]),
                "file": file.filename,
            },
            request=request,
        )
        return preview
    try:
        lower_names = {(f or "").strip().lower() for f in fieldnames}
        legacy_name = "name" in lower_names and "nachname" not in lower_names
        created = 0
        updated = 0
        for row_index, row in enumerate(rows, start=2):  # Zeile 1 = Kopfzeile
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
            try:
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
                            phone=fields.get("phone"),
                            plz=fields.get("plz"),
                            ort=fields.get("ort"),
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
                    phone=fields.get("phone"),
                    plz=fields.get("plz"),
                    ort=fields.get("ort"),
                )
                created += 1
            except HTTPException as e:
                # Zeilenbezug ergänzen (z. B. „Zeile 5: Ungültige
                # E-Mail-Adresse“), damit die fehlerhafte Zeile gefunden wird.
                raise HTTPException(
                    status_code=e.status_code,
                    detail=f"Zeile {row_index}: {e.detail}",
                )
        _audit(db, "person.import", current_user, entity="person", detail={"created": created, "updated": updated, "file": file.filename}, request=request)
        return {"detail": f"{created} Personen angelegt, {updated} aktualisiert"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


# Existing endpoints ...
if os.path.isdir(dist_dir):
    app.mount("/", StaticFiles(directory=dist_dir, html=True), name="static")
