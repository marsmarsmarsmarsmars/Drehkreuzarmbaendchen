"""Zwei-Faktor-Authentisierung per TOTP (Punkt 9).

Dünner Wrapper um :mod:`pyotp` (reines Python, Pi-kompatibel). Der QR-Code
wird server-seitig als SVG erzeugt (:mod:`qrcode` ohne PIL nötig) und als
Daten-URI bzw. SVG-String an das Frontend gereicht.
"""

import pyotp
import qrcode
from qrcode.image.svg import SvgPathImage

# Label des Providers/Issuers, wie es in Authenticator-Apps erscheint
ISSUER_NAME = "Drehkreuz-Armbändchen"


def generate_secret() -> str:
    """Neues Base32-Secret für eine TOTP-Zeitbasis."""
    return pyotp.random_base32()


def provisioning_uri(secret: str, username: str) -> str:
    """``otpauth://``-URI für den QR-Code (Authenticator-App-Scan)."""
    totp = pyotp.TOTP(secret)
    return totp.provisioning_uri(name=username, issuer_name=ISSUER_NAME)


def verify_code(secret: str, code: str) -> bool:
    """6-stelligen Code prüfen (±1 Zeitfenster gegen Clock-Drift)."""
    try:
        return pyotp.TOTP(secret).verify(str(code).strip(), valid_window=1)
    except Exception:
        return False


def qr_svg(uri: str) -> str:
    """QR-Code als SVG-Zeichenkette (ohne PIL, reines Python)."""
    qr = qrcode.QRCode(image_factory=SvgPathImage, box_size=8, border=2)
    qr.add_data(uri)
    qr.make(fit=True)
    image = qr.make_image()
    # SvgPathImage stellt die Zeichnung über to_string() bereit
    return image.to_string()