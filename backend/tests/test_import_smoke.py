"""Import-Smoke-Test: ``app.main`` lässt sich importieren und die zentralen
Runde-1-Endpunkte sind registriert (CI-Pflicht-Check)."""


def test_app_importiert_und_endpunkte_registriert():
    from app.main import app

    assert app is not None
    routes = {getattr(route, "path", None) for route in app.routes}
    # Bestehende Kern-Endpunkte
    assert "/api/login" in routes
    assert "/api/persons" in routes
    assert "/api/bands" in routes
    # Runde-1-Endpunkte (Punkte 14, 43, 44, 49)
    assert "/api/me" in routes
    assert "/api/logout" in routes
    assert "/api/settings" in routes
    assert "/api/audit-log" in routes
    assert "/healthz" in routes
