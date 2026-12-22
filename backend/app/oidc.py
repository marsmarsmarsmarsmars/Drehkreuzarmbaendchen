"""OpenID Connect / OAuth 2.0 Client (Punkt 8) – bewusst nur Stdlib.

Bewusste Entscheidung gegen ``authlib``: authlib zieht ``cryptography``
(native Binaries, keine armv6l-Wheels) als Abhängigkeit, das würde das
Raspberry-Pi-Deployment (ARMv6, Raspberry OS Lite) gefährden. Hier werden
Discovery, PKCE, Code-Austausch und die RS256-Signaturprüfung des ID Tokens
in reinem Python (``urllib``/``hashlib``/``hmac``) umgesetzt –Pi-sicher und
ohne neue Abhängigkeiten.

Der Client spricht einen einzigen, generisch konfigurierbaren OIDC-Anbieter an
(Einstellungen ``oidc.*``); Presets für Google/Microsoft/Keycloak/DLRG füllen
die Issuer-Adresse nur vor.
"""

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
import urllib.parse
import urllib.request
from typing import Optional

from . import auth

# ---------------------------------------------------------------------------
# Basis-Helfer (base64url, HMAC)
# ---------------------------------------------------------------------------

def provider_id(issuer: str) -> str:
    """Stabiler Provider-Slug aus dem Issuer (z. B. ``iam.dlrg.net``).

    Wird als Pfadsegment ``/api/auth/oauth/{provider}/…`` verwendet und
    als ``provider``-Kennung der ``UserIdentity``-Tabelle gespeichert.
    """
    parsed = urllib.parse.urlparse(issuer or "")
    host = (parsed.hostname or issuer or "").lower()
    slug = re.sub(r"[^a-z0-9._-]+", "-", host).strip("-._")
    return slug or "oidc"


# Bekannte Anbieter → menschenlesbarer Button-Text (Punkt 8 Presets)
_PROVIDER_LABELS = {
    "accounts.google.com": "Google",
    "login.microsoftonline.com": "Microsoft",
    "iam.dlrg.net": "DLRG",
}


def provider_id_label(issuer: str) -> str:
    """Anzeigename für den Anbieter (Login-Button-Text)."""
    slug = provider_id(issuer)
    return _PROVIDER_LABELS.get(slug, slug)

# ---------------------------------------------------------------------------
# Basis-Helfer (base64url, HMAC)
# ---------------------------------------------------------------------------

def b64url_decode(data: str) -> bytes:
    padded = data + "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(padded.encode())


def b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


# ---------------------------------------------------------------------------
# Discovery & JWKS (HTTP, blockierend – Aufrufer wickelt in to_thread ein)
# ---------------------------------------------------------------------------

_DISCOVERY_CACHE: dict = {}  # issuer -> (timestamp, document)
_DISCOVERY_TTL = 3600


def _http_get_json(url: str, timeout: float = 10.0) -> dict:
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode())


def discovery(issuer: str, force: bool = False) -> dict:
    """OIDC-Discovery-Dokument des Providers (mit 1 h Cache)."""
    issuer = (issuer or "").rstrip("/")
    if not issuer:
        raise ValueError("OIDC-Issuer ist nicht konfiguriert")
    cached = _DISCOVERY_CACHE.get(issuer)
    if not force and cached and (time.time() - cached[0]) < _DISCOVERY_TTL:
        return cached[1]
    url = issuer + "/.well-known/openid-configuration"
    document = _http_get_json(url)
    _DISCOVERY_CACHE[issuer] = (time.time(), document)
    return document


def jwks_for(issuer: str, kid: Optional[str] = None) -> list:
    """Öffentliche Schlüssel des Providers (für die ID-Token-Prüfung)."""
    document = discovery(issuer)
    jwks = _http_get_json(document["jwks_uri"])
    keys = jwks.get("keys") or []
    if kid:
        keys = [key for key in keys if key.get("kid") == kid] or keys
    return keys


# ---------------------------------------------------------------------------
# PKCE & State (CSRF-Schutz) – zustandslos, HMAC-signiert mit auth.SECRET_KEY
# ---------------------------------------------------------------------------

def pkce_pair() -> tuple:
    """(code_verifier, code_challenge) mit Method S256."""
    verifier = b64url_encode(secrets.token_bytes(32))
    challenge = b64url_encode(hashlib.sha256(verifier.encode()).digest())
    return verifier, challenge


def make_state(verifier: str, ttl_seconds: int = 600) -> str:
    """Signierter State: ``base64url(json).base64url(hmac)``."""
    payload = {"v": verifier, "exp": int(time.time()) + ttl_seconds}
    raw = b64url_encode(json.dumps(payload, separators=(",", ":")).encode())
    signature = b64url_encode(
        hmac.new(auth.SECRET_KEY.encode(), raw.encode(), hashlib.sha256).digest()
    )
    return f"{raw}.{signature}"


def parse_state(state: str) -> str:
    """State verifizieren und ``code_verifier`` zurückgeben.

    Raises:
        ValueError: wenn Signatur, Format oder Ablauf nicht stimmen.
    """
    try:
        raw, signature = (state or "").split(".", 1)
        expected = b64url_encode(
            hmac.new(auth.SECRET_KEY.encode(), raw.encode(), hashlib.sha256).digest()
        )
        if not hmac.compare_digest(expected, signature):
            raise ValueError("state-Signatur ungültig")
        payload = json.loads(b64url_decode(raw))
        if int(payload.get("exp", 0)) < time.time():
            raise ValueError("state abgelaufen")
        verifier = payload.get("v")
        if not verifier:
            raise ValueError("state ohne Verifier")
        return verifier
    except ValueError:
        raise
    except Exception as exc:  # noqa: BLE001 – Unified-Fehler für den Caller
        raise ValueError(f"state konnte nicht geprüft werden: {exc}") from exc


# ---------------------------------------------------------------------------
# Authorization-URL & Code-Austausch
# ---------------------------------------------------------------------------

def authorization_url(
    issuer: str,
    client_id: str,
    redirect_uri: str,
    state: str,
    code_challenge: str,
    scopes: str = "openid profile email",
) -> str:
    document = discovery(issuer)
    params = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "scope": scopes,
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    return document["authorization_endpoint"] + "?" + urllib.parse.urlencode(params)


def exchange_code(
    issuer: str,
    client_id: str,
    client_secret: str,
    redirect_uri: str,
    code: str,
    code_verifier: str,
) -> dict:
    """Authorization-Code gegen Token-Antwort tauschen (blockierend)."""
    document = discovery(issuer)
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri,
        "client_id": client_id,
        "code_verifier": code_verifier,
    }
    if client_secret:
        form["client_secret"] = client_secret
    data = urllib.parse.urlencode(form).encode()
    request = urllib.request.Request(
        document["token_endpoint"],
        data=data,
        headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read().decode())


# ---------------------------------------------------------------------------
# RS256-Signaturprüfung in reinem Python (PKCS#1 v1.5, SHA-256)
# ---------------------------------------------------------------------------

# DER-Kodierung des DigestInfo-Präfixes für SHA-256; endet mit
# ``04 20`` (OCTET-STRING-Kopf, Länge 0x20 = 32 Bytes Digest).
_SHA256_DIGEST_INFO_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def _pkcs1_v15_signature(message: bytes, signature: bytes, n: int, e: int) -> bool:
    """RSA-PKCS#1-v1.5-Prüfung: ``signature**e mod n`` rekonstruiert das
    erwartete EMSA-Padding-Blockformat für ``SHA-256(message)``."""
    k = (n.bit_length() + 7) // 8
    if len(signature) != k:
        return False
    try:
        recovered = pow(int.from_bytes(signature, "big"), e, n)
    except ValueError:
        return False
    expected = recovered.to_bytes(k, "big")
    digest = hashlib.sha256(message).digest()
    em = (
        b"\x00\x01"
        + b"\xff" * (k - len(_SHA256_DIGEST_INFO_PREFIX) - len(digest) - 3)
        + b"\x00"
        + _SHA256_DIGEST_INFO_PREFIX
        + digest
    )
    return hmac.compare_digest(expected, em)


def verify_id_token(id_token: str, issuer: str, client_id: str) -> dict:
    """ID-Token (RS256) prüfen und Claims zurückgeben.

    Prüft Signatur (JWKS des Providers), ``iss``, ``aud`` und ``exp``.
    Raises:
        ValueError: bei jeder Prüfungsstufe.
    """
    try:
        header_b64, payload_b64, signature_b64 = (id_token or "").split(".", 2)
        header = json.loads(b64url_decode(header_b64))
        claims = json.loads(b64url_decode(payload_b64))
        signature = b64url_decode(signature_b64)
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"ID-Token unlesbar: {exc}") from exc

    if header.get("alg") != "RS256":
        raise ValueError(f"ID-Token-Alg {header.get('alg')!r} wird nicht unterstützt (nur RS256)")

    message = f"{header_b64}.{payload_b64}".encode()
    keys = jwks_for(issuer, kid=header.get("kid"))
    verified = False
    for key in keys:
        if key.get("kty") != "RSA":
            continue
        n = int.from_bytes(b64url_decode(key["n"]), "big")
        e = int.from_bytes(b64url_decode(key["e"]), "big")
        if _pkcs1_v15_signature(message, signature, n, e):
            verified = True
            break
    if not verified:
        raise ValueError("ID-Token-Signatur ungültig")

    expected_issuer = (issuer or "").rstrip("/")
    actual_issuer = (claims.get("iss") or "").rstrip("/")
    if actual_issuer != expected_issuer:
        raise ValueError("ID-Token-Issuer stimmt nicht")
    audience = claims.get("aud")
    audience = audience if isinstance(audience, list) else [audience]
    if client_id not in [str(a) for a in audience if a]:
        raise ValueError("ID-Token-Audience enthält die Client-ID nicht")
    try:
        if int(claims.get("exp", 0)) < time.time():
            raise ValueError("ID-Token abgelaufen")
    except (TypeError, ValueError):
        raise ValueError("ID-Token ohne gültiges exp") from None
    if not claims.get("sub"):
        raise ValueError("ID-Token ohne sub")
    return claims