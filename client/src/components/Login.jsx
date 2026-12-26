import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  api,
  useAuth,
  fetchOAuthProviders,
  exchangeOAuthSession,
  storeSession,
  loginWithTotp,
  totpEnrollStart,
  totpEnrollConfirm,
} from "../services/api.ts";
import i18n from "../i18n/de.json";
import useAppearance from "../hooks/useAppearance.js";

export default function Login() {
  const appearance = useAppearance();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [firstSetup, setFirstSetup] = useState(null);
  // Runde 2: OIDC-Anbieter (Punkt 8) und TOTP-Zwei-Faktor (Punkt 9)
  const [oauthProviders, setOauthProviders] = useState([]);
  const [pendingToken, setPendingToken] = useState(null);
  const [totpCode, setTotpCode] = useState("");
  const [totpEnroll, setTotpEnroll] = useState(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login, token } = useAuth();

  // OAuth-Rückkehr des Providers: /login?oauth=1 → Cookie gegen volles
  // Token tauschen; /login?oauth_error=1 → Fehlermeldung anzeigen.
  useEffect(() => {
    if (searchParams.get("oauth_error")) {
      setError(i18n["login.oauth.error"]);
      return;
    }
    if (searchParams.get("oauth") !== "1") return;
    let cancelled = false;
    (async () => {
      try {
        const data = await exchangeOAuthSession();
        if (cancelled) return;
        await storeSession(data.access_token);
        goAfterLogin();
      } catch (e) {
        if (!cancelled) setError(i18n["login.oauth.error"]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [searchParams, navigate]);

  useEffect(() => {
    const fetchFirstSetup = async () => {
      try {
        const res = await api.get("/first-setup");
        setFirstSetup(res.data.first_setup);
      } catch (e) {
        console.error("Failed to fetch first-setup", e);
        setFirstSetup(false);
      }
    };
    fetchFirstSetup();
    fetchOAuthProviders()
      .then((providers) => setOauthProviders(providers || []))
      .catch(() => setOauthProviders([]));
  }, []);

  // If already logged in, show message instead of login form
  if (token) {
    return (
      <div className="max-w-sm w-full bg-moon-800 p-6 rounded shadow-lg">
        <h2 className="text-xl mb-4 text-center">{i18n["login.title"]}</h2>
        <div className="text-green-500 text-center mb-2">{i18n["login.loggedIn"]}</div>
        <Link to="/dashboard" className="text-blue-500 hover:underline text-center block">
          {i18n["login.toDashboard"]}
        </Link>
      </div>
    );
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const data = await login(username, password);
      if (data.access_token) {
        goAfterLogin();
        return;
      }
      // Punkt 9: TOTP-Zwei-Faktor – zweiter Schritt nötig
      setPendingToken(data.pending_token);
      setTotpCode("");
      if (data.totp_setup_required) {
        // Admin-Pflicht (Setting security.totp_admin_required):
        // Einrichtungs-Flow (QR + Code) direkt beim Login.
        const enroll = await totpEnrollStart(data.pending_token);
        setTotpEnroll(enroll);
      } else {
        setTotpEnroll(null);
      }
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
    }
  };

  const handleTotpSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const data = await loginWithTotp(pendingToken, totpCode);
      if (data.access_token) {
        await storeSession(data.access_token);
        goAfterLogin();
        return;
      }
      setError(i18n["error.generic"]);
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
    }
  };

  const handleTotpSetupSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const data = await totpEnrollConfirm({
        pendingToken,
        secret: totpEnroll.secret,
        code: totpCode,
      });
      if (data.access_token) {
        await storeSession(data.access_token);
        goAfterLogin();
        return;
      }
      setError(i18n["error.generic"]);
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
    }
  };

  const startOAuth = (providerId) => {
    // Navigation ohne SPA-Router direkt zum Backend (der Vite-Proxy leitet
    // /api weiter); der Provider leitet zurück auf /login?oauth=1.
    window.location.href = `/api/auth/oauth/${providerId}/redirect`;
  };

  // Nach erfolgreichem Login zur rollenpassenden Startseite:
  // selfservice → „Mein Band“, alle anderen → Dashboard.
  const goAfterLogin = () => {
    const meRole = localStorage.getItem("me_role");
    navigate(meRole === "selfservice" ? "/selfservice" : "/dashboard");
  };

  // ---- Schritt 2 (TOTP): Code-Prüfung oder Einrichtung --------------------
  if (pendingToken) {
    const setupMode = !!totpEnroll;
    return (
      <div className="max-w-sm w-full bg-moon-800 p-6 rounded shadow-lg">
        <h2 className="text-xl mb-4 text-center">
          {setupMode ? i18n["login.totp.setup.title"] : i18n["login.totp.title"]}
        </h2>
        {error && <div className="text-red-400 mb-2">{error}</div>}
        {setupMode ? (
          <div className="mb-4 text-center">
            <p className="text-sm text-gray-300 mb-2">{i18n["login.totp.setup.intro"]}</p>
            <div
              id="totp-setup-qr"
              className="inline-block bg-white p-2 rounded"
              // SVG ist server-erzeugt (qrcode, ohne benutzerdefinierten Inhalt)
              dangerouslySetInnerHTML={{ __html: totpEnroll.qr_svg }}
            />
          </div>
        ) : null}
        <form onSubmit={setupMode ? handleTotpSetupSubmit : handleTotpSubmit}>
          <div className="mb-4">
            <label className="block mb-1" htmlFor="totp-code">{i18n["login.totp.code"]}</label>
            <input
              id="totp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              className="w-full p-2 rounded bg-moon-700 text-white text-center text-xl tracking-widest"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
              required
            />
          </div>
          <button
            type="submit"
            id="totp-submit-button"
            className="w-full bg-moon-500 hover:bg-moon-400 py-2 rounded"
          >
            {setupMode ? i18n["login.totp.setup.button"] : i18n["login.totp.button"]}
          </button>
          <button
            type="button"
            id="totp-back-button"
            className="w-full mt-2 text-sm text-gray-300 hover:underline"
            onClick={() => {
              setPendingToken(null);
              setTotpEnroll(null);
              setTotpCode("");
              setError(null);
            }}
          >{i18n["login.button"]}</button>
        </form>
      </div>
    );
  }

  return (
    <div className="max-w-sm w-full bg-moon-800 p-6 rounded shadow-lg">
      {/* Logo/Grafik (skinunabhängig konfigurierbar): macht das System
          – z. B. Test vs. Produktion – schon vor der Anmeldung erkennbar */}
      {appearance.logoUrl && (
        <div className="flex justify-center mb-3">
          <img
            id="login-logo"
            src={appearance.logoUrl}
            alt={i18n["appearance.logo"]}
            className="max-h-16 w-auto rounded bg-white p-1"
          />
        </div>
      )}
      <h2 className="text-xl mb-4 text-center">{i18n["login.title"]}</h2>
      {error && <div className="text-red-400 mb-2">{error}</div>}
      {firstSetup ? (
        <div className="text-center mt-4">
          <Link to="/setup" id="setup-link" className="text-blue-500 hover:underline">
            {i18n["login.link.setup"]}
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <label className="block mb-1" htmlFor="username">{i18n["login.username"]}</label>
            <input
              id="username"
              type="text"
              className="w-full p-2 rounded bg-moon-700 text-white"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>
          <div className="mb-4">
            <label className="block mb-1" htmlFor="password">{i18n["login.password"]}</label>
            <input
              id="password"
              type="password"
              className="w-full p-2 rounded bg-moon-700 text-white"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <button
            type="submit"
            id="login-button"
            className="w-full bg-moon-500 hover:bg-moon-400 py-2 rounded"
          >{i18n["login.button"]}</button>
          {oauthProviders.length > 0 && (
            <div className="mt-4 space-y-2" id="oauth-buttons">
              {oauthProviders.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  id={`oauth-button-${provider.id}`}
                  className="w-full bg-moon-600 hover:bg-moon-500 py-2 rounded"
                  onClick={() => startOAuth(provider.id)}
                >
                  {i18n["login.oauth.prefix"] + " " + provider.name}
                </button>
              ))}
            </div>
          )}
        </form>
      )}
    </div>
  );
}