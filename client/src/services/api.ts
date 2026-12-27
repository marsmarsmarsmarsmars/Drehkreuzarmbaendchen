import axios from "axios";
import { useState, useEffect } from "react";
import { enqueueWrite } from "./offlineQueue.js";

// ---------------------------------------------------------------------------
// Axios instance – base URL will be proxied by Vite dev server to FastAPI
// ---------------------------------------------------------------------------
export const api = axios.create({
  baseURL: "/api",
});

// Attach JWT token to every request if present
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("access_token");
  if (token) {
    config.headers = config.headers ?? {};
    config.headers["Authorization"] = `Bearer ${token}`;
  }
  return config;
});

// ---------------------------------------------------------------------------
// Offline-fähige Schreib-Operationen (Runde 7, Punkt 35)
// ---------------------------------------------------------------------------
// Tresen-Workflows (Ausgabe/Rückgabe/Verlust/Tausch/Reservierung + Personen
// anlegen) sind offline-fähig:
//   - online:  Request geht sofort raus, mit Idempotency-Key-Header.
//   - offline: Request landet in der IndexedDB-Queue (offlineQueue.js) und
//     wird beim nächsten Online-Moment FIFO gesendet.
//   - Netzwerkfehler trotz online-Flag: ebenfalls in die Queue.
// Der Idempotency-Key stellt sicher, dass doppelte Sync-Anläufe keine
// Duplikate erzeugen (Backend replayt verarbeitete Schlüssel 24 h).

/** Eindeutiger Idempotency-Key (UUID, Fallback für alte Browser). */
function newIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fällt durch auf den Fallback unten */
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export type OfflineQueued = { offline: true; queued: true };

/**
 * Schreib-Request mit Offline-Unterstützung. Liefert bei erfolgreicher
 * Übertragung die Antwortdaten, offline das Marker-Objekt
 * `{ offline: true, queued: true }`. Server-Fehler (4xx/5xx mit
 * Antwort) werden durchgereicht – nur echte Netzwerkfehler wandern in
 * die Queue.
 */
async function offlineWrite(
  method: "post" | "put" | "patch" | "delete",
  url: string,
  data?: unknown,
): Promise<any> {
  const key = newIdempotencyKey();
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  if (!online) {
    await enqueueWrite({ method, url, data: data ?? null, idempotencyKey: key });
    return { offline: true, queued: true };
  }
  try {
    const res = await api.request({
      method,
      url,
      data: data ?? undefined,
      headers: { "Idempotency-Key": key },
    });
    return res.data;
  } catch (err: any) {
    if (err && err.response) throw err; // Server hat geantwortet → Fehler durchreichen
    await enqueueWrite({ method, url, data: data ?? null, idempotencyKey: key });
    return { offline: true, queued: true };
  }
}


// ---------------------------------------------------------------------------
// Simple auth hook – provides token and login / logout helpers
// ---------------------------------------------------------------------------
// Zentrale Auth-Quelle: localStorage + eine Listener-Liste, damit jede
// useAuth()-Instanz (App, Login, Sidebar) nach Login/Logout neu rendert.
// Ohne dieses Abonnement würde z. B. die App nach dem Login nicht merken,
// dass das Token gesetzt wurde, und die Route /dashboard würde auf /login
// umleiten (stale token im App-Closure).
type AuthListener = () => void;
const authListeners: AuthListener[] = [];
function emitAuthChange() {
  for (const l of authListeners.slice()) l();
}

export function useAuth() {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener: AuthListener = () => bump((n) => n + 1);
    authListeners.push(listener);
    return () => {
      const i = authListeners.indexOf(listener);
      if (i >= 0) authListeners.splice(i, 1);
    };
  }, []);
  const token = localStorage.getItem("access_token");
  // Rolle wird nach dem Login via GET /me im localStorage gecacht, damit die
  // UI (Sidebar, /settings-Gruppen, /audit) admin-only Bereiche zeigen kann,
  // ohne pro Render einen Request zu machen.
  const role = localStorage.getItem("me_role");

  const login = async (username: string, password: string) => {
    const data = await postLogin(username, password);
    // TOTP-Zwei-Faktor (Punkt 9): Bei Pending-Antworten ist noch kein
    // volles Token ausgestellt – die Login-Seite führt den zweiten
    // Schritt (Code-Prüfung oder Einrichtung) selbst durch.
    if (data.access_token) {
      await storeSession(data.access_token);
    }
    return data;
  };

  const logout = async () => {
    try {
      await logoutApi();
    } catch {
      // Server-Logout (Audit-Log) ist nur der Bestätigungshalb –
      // lokal wird immer abgemeldet
    }
    localStorage.removeItem("access_token");
    localStorage.removeItem("me_username");
    localStorage.removeItem("me_role");
    emitAuthChange();
  };

  return { token, role, login, logout };
}

// ---------------------------------------------------------------------------
// Helper functions for the UI
// ---------------------------------------------------------------------------

// ---- Bands ----------------------------------------------------------------
export const fetchBands = async () => {
  const res = await api.get("/bands");
  return res.data;
};

/** Issue a band. Either ``personId`` (preferred) or ``personName`` (free text).
 *  Offline-fähig (Runde 7): ohne Verbindung landet die Anfrage in der Queue. */
export const issueBand = async (
  bandId: number,
  personName?: string,
  personId?: number,
) => {
  // Runde 6 (Punkt 36): Antwort enthält ``audit_id`` für „Rückgängig".
  return offlineWrite("post", `/bands/${bandId}/issue`, {
    person_name: personName || undefined,
    person_id: personId ?? undefined,
  });
};

export const returnBand = async (bandId: number) => {
  // Runde 6 (Punkt 36): Antwort enthält ``audit_id`` für „Rückgängig".
  return offlineWrite("post", `/bands/${bandId}/return`);
};

export const reserveBand = async (bandId: number, personId: number) => {
  await offlineWrite("post", `/bands/${bandId}/reserve`, { person_id: personId });
};

export const cancelReserveBand = async (bandId: number) => {
  await offlineWrite("post", `/bands/${bandId}/cancel-reserve`);
};

export const reportBandLoss = async (bandId: number) => {
  // Runde 6 (Punkt 36): Antwort enthält ``audit_id`` für „Rückgängig".
  return offlineWrite("post", `/bands/${bandId}/loss`);
};

export const restoreBand = async (bandId: number) => {
  await offlineWrite("post", `/bands/${bandId}/restore`);
};

/** Swap two bands of the same person (50 → 811). */
export const swapBands = async (bandId: number, targetBandId: number) => {
  return offlineWrite("post", `/bands/${bandId}/swap`, {
    target_band_id: targetBandId,
  });
};

// ---- Runde 6: Suche, Rückgängig, „Falsches Bändchen" (Punkte 34, 36, 37) ----

/** Globale Suche (Punkt 34): personen-, bändchen- und ereignisgruppen. */
export const searchAll = async (q: string, limit = 10) => {
  const res = await api.get("/search", { params: { q, limit } });
  return res.data;
};

/** Eine eigene Aktion der letzten 5 Minuten rückgängig machen (Punkt 36). */
export const undoAction = async (actionId: number) => {
  const res = await api.post("/undo", { action_id: actionId });
  return res.data;
};

/** „Falsches Bändchen"-Korrektur (Punkt 37): falsches Band zurücknehmen,
 *  korrektes Band an dieselbe Person ausgeben. Begründung ist Pflicht.
 *  Offline-fähig (Runde 7). */
export const wrongBandCorrection = async (
  bandId: number,
  correctBandId: number,
  reason: string,
) => {
  return offlineWrite("post", `/bands/${bandId}/wrong-band`, {
    correct_band_id: correctBandId,
    reason,
  });
};

/** Audit trail of a band (newest first). */
export const bandHistory = async (bandId: number) => {
  const res = await api.get(`/bands/${bandId}/history`);
  return res.data;
};

// ---- Export ----------------------------------------------------------------
/**
 * Fetch the export. JSON returns the data directly; CSV/XLSX are binary and
 * must not be treated as JSON (responseType "blob" keeps them untouched).
 */
export const exportData = async (format: "json" | "csv" | "xlsx" = "json") => {
  const res = await api.get("/export", {
    params: { format },
    responseType: format === "json" ? "json" : "blob",
  });
  return res.data;
};

/** Tages-/Wochenbericht als PDF-Bytes (Runde 4, Punkt 18; Admin). */
export const fetchReport = async (kind: "daily" | "weekly", day?: string) => {
  const res = await api.get(`/reports/${kind}.pdf`, {
    params: day ? { date: day } : undefined,
    responseType: "blob",
  });
  return res.data as Blob;
};

// ---- Statistiken (Runde 5) ----------------------------------------------------
export const fetchStatsSummary = async () => {
  const res = await api.get("/stats/summary");
  return res.data;
};

export const fetchStatsSeries = async (granularity: "day" | "week" | "month" = "day", days = 30) => {
  const res = await api.get("/stats/series", { params: { granularity, days } });
  return res.data;
};

export const fetchStatsAvailability = async (days = 7) => {
  const res = await api.get("/stats/availability", { params: { days } });
  return res.data;
};

export const fetchStatsTop = async (metric: "persons" | "bands" = "persons", days = 30) => {
  const res = await api.get("/stats/top", { params: { metric, days } });
  return res.data;
};

export const fetchStatsGroups = async (days = 30) => {
  const res = await api.get("/stats/groups", { params: { days } });
  return res.data;
};

export const fetchStatsCsv = async (days = 30) => {
  const res = await api.get("/stats/export.csv", { params: { days }, responseType: "blob" });
  return res.data as Blob;
};

export const fetchStatsPdf = async (days = 30) => {
  const res = await api.get("/reports/stats.pdf", { params: { days }, responseType: "blob" });
  return res.data as Blob;
};

/** Öffentliche Live-Daten für den TV/Wand-Modus (Punkt 31, pin-frei). */
export const fetchLive = async () => {
  const res = await api.get("/live", { baseURL: "/api" });
  return res.data;
};

// ---- Number ranges ----------------------------------------------------------
export type RangeFields = {
  name?: string;
  range_start: number;
  range_end: number;
  valid_until?: string;
  color?: string;
  entry_times?: string[];
  note?: string;
};

export const fetchRanges = async () => {
  const res = await api.get("/ranges");
  return res.data;
};

export const createRange = async (fields: RangeFields) => {
  const res = await api.post("/ranges", {
    name: fields.name || undefined,
    range_start: fields.range_start,
    range_end: fields.range_end,
    valid_until: fields.valid_until || undefined,
    color: fields.color || undefined,
    entry_times: fields.entry_times ?? [],
    note: fields.note || undefined,
  });
  return res.data;
};

export const updateRange = async (rangeId: number, fields: RangeFields) => {
  const res = await api.put(`/ranges/${rangeId}`, {
    name: fields.name ?? undefined,
    range_start: fields.range_start ?? undefined,
    range_end: fields.range_end ?? undefined,
    valid_until: fields.valid_until ?? undefined,
    color: fields.color ?? undefined,
    entry_times: fields.entry_times ?? undefined,
    note: fields.note ?? undefined,
  });
  return res.data;
};

export const deleteRange = async (rangeId: number) => {
  await api.delete(`/ranges/${rangeId}`);
};

/** Create all missing bands of the range (server-side). */
export const createBandsForRange = async (rangeId: number) => {
  const res = await api.post(`/ranges/${rangeId}/bands`);
  return res.data;
};

// ---- Persons ----------------------------------------------------------------
export const fetchPersons = async () => {
  const res = await api.get("/persons");
  return res.data;
};

export const getPerson = async (personId: number) => {
  const res = await api.get(`/persons/${personId}`);
  return res.data;
};

/** Person anlegen (Tresen-Workflow, offline-fähig – Runde 7). */
export const createPerson = async (fields: Record<string, string | undefined>) => {
  return offlineWrite("post", "/persons", fields);
};

export const updatePerson = async (personId: number, fields: Record<string, string | undefined>) => {
  const res = await api.put(`/persons/${personId}`, fields);
  return res.data;
};

export const deletePerson = async (personId: number) => {
  await api.delete(`/persons/${personId}`);
};

/** Bands currently linked to the person (issued or reserved). */
export const personBands = async (personId: number) => {
  const res = await api.get(`/persons/${personId}/bands`);
  return res.data;
};

/** Audit trail of all actions involving the person (newest first). */
export const personHistory = async (personId: number) => {
  const res = await api.get(`/persons/${personId}/history`);
  return res.data;
};

/** Issue an available band to the person (band action from the person view).
 *  Offline-fähig (Runde 7). */
export const issueBandToPerson = async (personId: number, bandId: number) => {
  return offlineWrite("post", `/persons/${personId}/issue`, { band_id: bandId });
};

// ---- Geo-Referenzdaten (PLZ/Ort/Vorwahl, opt-in) --------------------------------
export type GeoSuggestion = { plz: string; ort: string };

export type GeoSourceStatus = {
  key: string;
  name: string;
  url: string;
  license: string;
  fingerprint: string | null;
  last_modified: string | null;
  changed_at: string | null;
};

export type GeoStatus = {
  enabled: boolean;
  interval_days: number;
  last_sync: string | null;
  area_codes: number;
  plz_orte: number;
  sources: GeoSourceStatus[];
};

/** Sync-Status + Quellen-Fingerprints (Admin). */
export const fetchGeoStatus = async (): Promise<GeoStatus> => {
  const res = await api.get("/geo/status");
  return res.data as GeoStatus;
};

/** Fremddaten jetzt laden (Admin); liefert die Sync-Zusammenfassung. */
export const triggerGeoSync = async (): Promise<any> => {
  const res = await api.post("/geo/sync");
  return res.data;
};

/** Autovervollständigung PLZ→Ort (jeder eingeloggte User). */
export const fetchPlzSuggest = async (q: string): Promise<GeoSuggestion[]> => {
  const res = await api.get("/geo/plz-suggest", { params: { q } });
  return res.data as GeoSuggestion[];
};

// ---- Training groups ----------------------------------------------------------
export const fetchGroups = async () => {
  const res = await api.get("/groups");
  return res.data;
};

export const createGroup = async (name: string) => {
  const res = await api.post("/groups", { name });
  return res.data;
};

export const updateGroup = async (groupId: number, name: string) => {
  const res = await api.put(`/groups/${groupId}`, { name });
  return res.data;
};

export const deleteGroup = async (groupId: number) => {
  await api.delete(`/groups/${groupId}`);
};

export const addGroupMember = async (groupId: number, personId: number) => {
  const res = await api.post(`/groups/${groupId}/members`, { person_id: personId });
  return res.data;
};

export const removeGroupMember = async (groupId: number, personId: number) => {
  await api.delete(`/groups/${groupId}/members/${personId}`);
};

// ---- Me / Logout --------------------------------------------------------------
export type MeInfo = { username: string; role: string };

export const fetchMe = async () => {
  const res = await api.get("/me");
  return res.data as MeInfo;
};

/** Server-seitiges Logout (protokolliert den Abgang im Audit-Log). */
export const logoutApi = async () => {
  await api.post("/logout");
};

// ---- Login-Antwort & Session (Runde 2: Punkte 9, 8) --------------------------
export type LoginResponse = {
  access_token: string;
  token_type?: string;
  pending_token?: string | null;
  totp_required?: boolean;
  totp_setup_required?: boolean;
};

/** Passwort-Login (OAuth2-Form). Bei TOTP-Pflicht ist ``access_token`` leer
 * und ``pending_token``/``totp_required`` gesetzt (Punkt 9). */
export const postLogin = async (username: string, password: string): Promise<LoginResponse> => {
  const form = new URLSearchParams();
  form.append("username", username);
  form.append("password", password);
  const res = await api.post("/login", form, {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  return res.data as LoginResponse;
};

/** Session übernehmen: Token speichern, Rolle cachen, Listener informieren. */
export const storeSession = async (accessToken: string) => {
  localStorage.setItem("access_token", accessToken);
  try {
    const me = await fetchMe();
    localStorage.setItem("me_username", me.username);
    localStorage.setItem("me_role", me.role);
  } catch {
    // Profil laden ist optional – ohne Rolle bleibt die UI eingeschränkt
  }
  emitAuthChange();
};

/** Zweiter Login-Schritt: 6-stelligen TOTP-Code prüfen (Punkt 9). */
export const loginWithTotp = async (pendingToken: string, code: string): Promise<LoginResponse> => {
  const res = await api.post("/login/totp", { pending_token: pendingToken, code });
  return res.data as LoginResponse;
};

export type TotpEnroll = { secret: string; otpauth_uri: string; qr_svg: string };

/** TOTP-Einrichtung starten: Secret + QR-SVG holen. Ohne Body (nur
 * Authorization-Header) = Self-Service für angemeldete Nutzer. */
export const totpEnrollStart = async (pendingToken?: string | null): Promise<TotpEnroll> => {
  const res = await api.post("/totp/enroll/start", { pending_token: pendingToken ?? null });
  return res.data as TotpEnroll;
};

/** TOTP-Einrichtung bestätigen: Code prüfen, Secret speichern. */
export const totpEnrollConfirm = async (
  opts: { pendingToken?: string | null; secret: string; code: string },
): Promise<LoginResponse> => {
  const res = await api.post("/totp/enroll/confirm", {
    pending_token: opts.pendingToken ?? null,
    secret: opts.secret,
    code: opts.code,
  });
  return res.data as LoginResponse;
};

/** 2FA eines Nutzers deaktivieren (admin-only; Wiederherstellungsweg). */
export const totpDisableUser = async (userId: number) => {
  const res = await api.post(`/users/${userId}/totp/disable`);
  return res.data;
};

// ---- OAuth/OIDC (Punkt 8) ---------------------------------------------------
export type OAuthProviderInfo = { id: string; name: string; issuer: string };

/** Öffentliche Liste der konfigurierten OIDC-Anbieter (leer = keiner). */
export const fetchOAuthProviders = async (): Promise<OAuthProviderInfo[]> => {
  const res = await api.get("/auth/oauth/providers");
  return res.data as OAuthProviderInfo[];
};

// Das OAuth-Session-Cookie ist einmalig nutzbar (das Backend löscht es per
// Response-Header). React.StrictMode ruft Effekte im Dev-Modus doppelt aus –
// ohne Teilung würde der zweite Request ohne Cookie laufen (401), obwohl der
// erste erfolgreich war. Deshalb wird der laufende Request geteilt: beide
// Aufrufer erhalten dasselbe Ergebnis; nach Abschluss ist der Speicher wieder
// frei für den nächsten OAuth-Flow.
let exchangePromise: Promise<LoginResponse> | null = null;

/** Kurzlebiges OAuth-Session-Cookie gegen ein volles Access-Token tauschen. */
export const exchangeOAuthSession = (): Promise<LoginResponse> => {
  if (!exchangePromise) {
    exchangePromise = api
      .get("/auth/oauth/exchange")
      .then((res) => res.data as LoginResponse)
      .finally(() => {
        exchangePromise = null;
      });
  }
  return exchangePromise;
};

// ---- Settings (Punkt 43) -------------------------------------------------------
// Flaches Key-Value-Mapping. Secrets kommen maskiert zurück („***“ = gesetzt).
// Konvention beim Speichern: leerer String = unverändert, null = leeren.
export type SettingsMap = Record<string, string | number | boolean | null>;

export const fetchSettings = async () => {
  const res = await api.get("/settings");
  return res.data as SettingsMap;
};

export const updateSettings = async (settings: SettingsMap) => {
  const res = await api.put("/settings", { settings });
  return res.data as SettingsMap;
};

// ---- Audit log (Punkt 44) --------------------------------------------------------
export type AuditLogEntry = {
  id: number;
  ts: string;
  user_id: number | null;
  username: string | null;
  action: string;
  entity: string | null;
  entity_id: number | null;
  detail: Record<string, unknown> | null;
  ip: string | null;
};

export type AuditLogPage = {
  items: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
};

export type AuditLogFilter = {
  entity?: string;
  action?: string;
  user?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
};

export const fetchAuditLog = async (filter: AuditLogFilter = {}) => {
  const params: Record<string, string | number> = {
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
  };
  if (filter.entity) params.entity = filter.entity;
  if (filter.action) params.action = filter.action;
  if (filter.user) params.user = filter.user;
  if (filter.from) params.from = filter.from;
  if (filter.to) params.to = filter.to;
  const res = await api.get("/audit-log", { params });
  return res.data as AuditLogPage;
};

// ---- Health (Punkt 49) ------------------------------------------------------------
export type HealthInfo = {
  db: "ok" | "error";
  scheduler: "running" | "stopped";
  last_export: string | null;
  last_backup: string | null;
  last_nextcloud_upload?: string | null;
  version: string;
};

/** Öffentlicher Health-Check – lebt bewusst außerhalb des /api-Präfixes. */
export const fetchHealthz = async () => {
  const res = await api.get("/healthz", { baseURL: "" });
  return res.data as HealthInfo;
};

// ---- Benachrichtigungen (Runde 3: Punkte 1, 2, 3, 7, 21) ----------------------------
export type NotificationEntry = {
  id: number;
  ts: string;
  user_id: number | null;
  type: string;
  message: string;
  read: boolean;
};

export type NotificationPage = {
  items: NotificationEntry[];
  total: number;
  limit: number;
  offset: number;
  unread: number;
};

/** In-App-Benachrichtigungen (Punkt 7), neueste zuerst. */
export const fetchNotifications = async (opts: { unread?: boolean; limit?: number; offset?: number } = {}) => {
  const params: Record<string, string | number | boolean> = {
    limit: opts.limit ?? 50,
    offset: opts.offset ?? 0,
  };
  if (opts.unread) params.unread = true;
  const res = await api.get("/notifications", { params });
  return res.data as NotificationPage;
};

/** Anzahl ungelesener Benachrichtigungen (Glocke im Header). */
export const fetchUnreadCount = async (): Promise<number> => {
  const res = await api.get("/notifications/unread-count");
  return (res.data as { unread: number }).unread ?? 0;
};

/** Alle sichtbaren Benachrichtigungen als gelesen markieren. */
export const markAllNotificationsRead = async (): Promise<number> => {
  const res = await api.post("/notifications/read-all");
  return (res.data as { count: number }).count ?? 0;
};

/** Eine Benachrichtigung löschen. */
export const deleteNotification = async (id: number) => {
  await api.delete(`/notifications/${id}`);
};

// ---- E-Mail-Vorlagen (Punkt 2) -----------------------------------------------------
export type EmailTemplate = {
  subject: string;
  body: string;
  is_custom: boolean;
  default_subject: string;
  default_body: string;
};

/** Aktive bzw. Standard-Vorlage je Ereignis (admin-only). */
export const fetchEmailTemplates = async (): Promise<Record<string, EmailTemplate>> => {
  const res = await api.get("/email-templates");
  return res.data as Record<string, EmailTemplate>;
};

/** Vorlagen speichern (Nutzt die Settings-Konvention templates.<ereignis>). */
export const saveEmailTemplates = async (templates: Record<string, { subject: string; body: string }>) => {
  const changed: Record<string, unknown> = {};
  for (const [event, value] of Object.entries(templates)) {
    changed[`templates.${event}`] = value;
  }
  return updateSettings(changed);
};

/** Test-Mail senden (Punkt 1). */
export const sendTestEmail = async (to?: string) => {
  const res = await api.post("/notify/test-email", to ? { to } : {});
  return res.data;
};

/** Test-Event an alle Webhooks senden (Punkt 21). */
export const sendTestWebhook = async (): Promise<{ ok: boolean; results: { name: string; ok: boolean; error?: string }[] }> => {
  const res = await api.post("/notify/test-webhook");
  return res.data;
};

/** Rückgabe-Erinnerung manuell anstoßen (Punkt 3). */
export const runRemindersNow = async (): Promise<number> => {
  const res = await api.post("/reminders/run");
  return (res.data as { reminded: number }).reminded ?? 0;
};

