"""Unit-Tests für den OIDC-Client (Punkt 8): RS256-Verifikation, PKCE und
State-Signatur – alles in reinem Python, ohne externe Dienste.

Das test-Schlüsselpaar ist ein festes RSA-2048-Paar (nur für Tests erzeugt,
nie produktiv im Umlauf).
"""

import base64
import hashlib
import json
import time

import pytest

from app import oidc

# Festes Test-Schlüsselpaar (RSA-2048), JWK-kodierte Base64url-Werte
_KEYPAIR = json.loads(
    '{"n":"r74WxL31WU6-VHL7-3GwOn7_8zGPekgniGwD220b6036GzjZ7J6uQ3G6D-HGpchdwUodtzrmpd6kp4WmBlklJXlxKSYRQsaOat1B-ou6dEesRCPWqgyGkRiFiesq_o4sy_kwKPi7XZ4m0hoBFaQysVZUfWB2CR54IfKXyLMGUHJeITLTYAQcvo2LNoU3lHSD76N1rURpnnWYeyCTmh18LG2ca62tGgSWRHtIU0F58XNKrJdIRrnYxS4NBYkd5ULe3w0Boo79UPfQQpTBMINm2YnPXWIi1P5OPCkYLC1xPScMiYWO9qo6TS-pAP-s0FZnBVBeSdzx5qwg_c7ClOqutQ",'
    '"e":"AQAB",'
    '"d":"AyHQJhF8nerZWYfzFbgg--nnhd4MQJGoorXKG88GAFuTaYjJ2X26fVk5h67ua2X2xcscXHegRLSDGrk3DEXqc5CGg8U56YbAYwcuddinqgrc9xnsaXtvqoZVWu_mBENkaP437YMBU9nNt1DfVBNpE-AGAXYGpIL2gSRhsCIAqs5XXwzwgpzC5i7ysl77nod0W0TKYPPBt6B5rZESAvoKLIJkXD9RmsjeMjQ2Ipk2WxScTqlTVKF0JYrBwYEL5p2ViLlTFU2bXeA3TLXsVkP5TK_wYR0Spw3-gISqWWKUnDiDKglUzlh6oBy_fK5LWG_WX90uGB-7zJHr7KERlHbKwQ"}'
)


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


@pytest.fixture(scope="module")
def rsa_ints():
    n = int.from_bytes(_b64url_decode(_KEYPAIR["n"]), "big")
    e = int.from_bytes(_b64url_decode(_KEYPAIR["e"]), "big")
    d = int.from_bytes(_b64url_decode(_KEYPAIR["d"]), "big")
    return {"n": n, "e": e, "d": d}


def _sign_rs256(message: bytes, d: int, n: int) -> bytes:
    """RSA-PKCS#1-v1.5-Signatur in reinem Python (unabhängige Implementierung
    als Gegencheck zu ``oidc._pkcs1_v15_signature``)."""
    k = (n.bit_length() + 7) // 8
    digest = hashlib.sha256(message).digest()
    # DigestInfo-Präfix für SHA-256 (endet auf 04 20 = OCTET-STRING Länge 32)
    digest_info_prefix = bytes.fromhex("3031300d060960864801650304020105000420")
    em = (
        b"\x00\x01"
        + b"\xff" * (k - len(digest_info_prefix) - len(digest) - 3)
        + b"\x00"
        + digest_info_prefix
        + digest
    )
    s = pow(int.from_bytes(em, "big"), d, n)
    return s.to_bytes(k, "big")


def _make_id_token(claims: dict, d: int, n: int, kid: str = "test-1") -> str:
    header = {"alg": "RS256", "typ": "JWT", "kid": kid}
    header_b64 = _b64url_encode(json.dumps(header).encode())
    payload_b64 = _b64url_encode(json.dumps(claims).encode())
    message = f"{header_b64}.{payload_b64}".encode()
    signature = _sign_rs256(message, d, n)
    return f"{header_b64}.{payload_b64}.{_b64url_encode(signature)}"


# ---------------------------------------------------------------------------
# RS256-Verifikation
# ---------------------------------------------------------------------------

def test_pkcs1_verifikation_eigene_signatur(rsa_ints):
    message = b"hello drehkreuz"
    signature = _sign_rs256(message, rsa_ints["d"], rsa_ints["n"])
    assert oidc._pkcs1_v15_signature(message, signature, rsa_ints["n"], rsa_ints["e"])


def test_pkcs1_verifikation_falsche_signatur(rsa_ints):
    message = b"hello drehkreuz"
    signature = _sign_rs256(message, rsa_ints["d"], rsa_ints["n"])
    # Ein Bit flipped → muss scheitern
    corrupted = bytearray(signature)
    corrupted[-1] ^= 0x01
    assert not oidc._pkcs1_v15_signature(message, bytes(corrupted), rsa_ints["n"], rsa_ints["e"])
    # Anderer Inhalt → muss scheitern
    assert not oidc._pkcs1_v15_signature(b"anderer inhalt", signature, rsa_ints["n"], rsa_ints["e"])


def test_id_token_verifikation(rsa_ints, monkeypatch):
    claims = {
        "sub": "mustermann-123",
        "iss": "https://idp.test.invalid",
        "aud": "client-abc",
        "exp": int(time.time()) + 300,
        "iat": int(time.time()),
        "preferred_username": "mustermann",
        "email": "mu@example.org",
    }
    id_token = _make_id_token(claims, rsa_ints["d"], rsa_ints["n"])

    discovery_doc = {
        "issuer": "https://idp.test.invalid",
        "jwks_uri": "https://idp.test.invalid/jwks",
        "authorization_endpoint": "https://idp.test.invalid/auth",
        "token_endpoint": "https://idp.test.invalid/token",
    }
    jwks_doc = {
        "keys": [
            {
                "kty": "RSA",
                "use": "sig",
                "kid": "test-1",
                "alg": "RS256",
                "n": _KEYPAIR["n"],
                "e": _KEYPAIR["e"],
            }
        ]
    }

    def fake_http_get_json(url, timeout=10.0):
        if url.endswith("/.well-known/openid-configuration"):
            return discovery_doc
        if url.endswith("/jwks"):
            return jwks_doc
        raise AssertionError(f"Unerwartete URL: {url}")

    monkeypatch.setattr(oidc, "_http_get_json", fake_http_get_json)
    oidc._DISCOVERY_CACHE.clear()

    verified = oidc.verify_id_token(id_token, "https://idp.test.invalid", "client-abc")
    assert verified["sub"] == "mustermann-123"
    assert verified["preferred_username"] == "mustermann"

    # falscher Issuer → Fehler
    with pytest.raises(ValueError):
        oidc.verify_id_token(id_token, "https://falsch.test.invalid", "client-abc")
    # falsche Audience → Fehler
    with pytest.raises(ValueError):
        oidc.verify_id_token(id_token, "https://idp.test.invalid", "falsche-client")
    # manipuliertes Payload → Signaturprüfung scheitert
    parts = id_token.split(".")
    evil_claims = dict(claims, role="admin")
    evil_payload = _b64url_encode(json.dumps(evil_claims).encode())
    with pytest.raises(ValueError):
        oidc.verify_id_token(f"{parts[0]}.{evil_payload}.{parts[2]}", "https://idp.test.invalid", "client-abc")


def test_id_token_abgelaufen(rsa_ints, monkeypatch):
    claims = {
        "sub": "x",
        "iss": "https://idp.test.invalid",
        "aud": "c",
        "exp": int(time.time()) - 10,
    }
    id_token = _make_id_token(claims, rsa_ints["d"], rsa_ints["n"])
    monkeypatch.setattr(
        oidc,
        "jwks_for",
        lambda issuer, kid=None: [
            {"kty": "RSA", "kid": "test-1", "n": _KEYPAIR["n"], "e": _KEYPAIR["e"]}
        ],
    )
    with pytest.raises(ValueError):
        oidc.verify_id_token(id_token, "https://idp.test.invalid", "c")


def test_id_token_unbekannter_alg(rsa_ints):
    # ``alg: none`` (oder anderer als RS256) muss abgewiesen werden,
    # noch bevor überhaupt JWKS geholt wird.
    header = _b64url_encode(json.dumps({"alg": "none"}).encode())
    payload = _b64url_encode(json.dumps({"sub": "x"}).encode())
    with pytest.raises(ValueError):
        oidc.verify_id_token(f"{header}.{payload}.", "https://idp.test.invalid", "c")


# ---------------------------------------------------------------------------
# Provider-Slug, PKCE, State
# ---------------------------------------------------------------------------

def test_provider_id_slug():
    assert oidc.provider_id("https://iam.dlrg.net/auth/realms/master") == "iam.dlrg.net"
    assert oidc.provider_id("https://accounts.google.com") == "accounts.google.com"
    assert oidc.provider_id("") == "oidc"
    assert oidc.provider_id_label("https://iam.dlrg.net/auth/realms/master") == "DLRG"
    assert oidc.provider_id_label("https://accounts.google.com") == "Google"
    assert oidc.provider_id_label("https://idp.example.org") == "idp.example.org"


def test_pkce_pair():
    verifier, challenge = oidc.pkce_pair()
    assert verifier != challenge
    # S256: challenge == base64url(sha256(verifier))
    assert oidc.b64url_encode(hashlib.sha256(verifier.encode()).digest()) == challenge


def test_state_roundtrip_und_manipulation():
    verifier, _ = oidc.pkce_pair()
    state = oidc.make_state(verifier)
    assert oidc.parse_state(state) == verifier

    # Signaturmanipulation → ValueError
    raw, sig = state.split(".", 1)
    flipped = raw[:-1] + ("A" if raw[-1] != "A" else "B")
    with pytest.raises(ValueError):
        oidc.parse_state(f"{flipped}.{sig}")

    # Unvollständiger State → ValueError
    with pytest.raises(ValueError):
        oidc.parse_state("nur-ein-string")


def test_state_abgelaufen():
    verifier, _ = oidc.pkce_pair()
    expired_state = oidc.make_state(verifier, ttl_seconds=-10)
    with pytest.raises(ValueError):
        oidc.parse_state(expired_state)