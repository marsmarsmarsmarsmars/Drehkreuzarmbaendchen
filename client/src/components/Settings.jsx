import React, { useEffect, useState } from "react";
import {
  fetchRanges,
  createRange,
  updateRange,
  deleteRange,
  createBandsForRange,
  fetchSettings,
  updateSettings,
  useAuth,
} from "../services/api.ts";
import WebhookManager from "./WebhookManager.jsx";
import TemplatesEditor from "./TemplatesEditor.jsx";
import GeoStatusPanel from "./GeoStatusPanel.jsx";
import { loadAppearance } from "../services/appearance.js";
import i18n from "../i18n/de.json";
import EmptyState from "./EmptyState.jsx";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseEntryTimes(text) {
  return String(text || "")
    .split(/[\s,;/]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

const EMPTY_FORM = {
  name: "",
  range_start: "",
  range_end: "",
  valid_until: "",
  color: "",
  entryTimes: "",
  note: "",
};

// ---------------------------------------------------------------------------
// Admin-only Einstellungsgruppen (Punkt 43).
// Secrets folgen der Backend-Konvention: leerer String = unverändert,
// null = gespeicherten Wert leeren. Im UI sind Secret-Felder deshalb immer
// leer vorausgefüllt; der maskierte Wert („***“) wird nur angezeigt.
// ---------------------------------------------------------------------------
const GROUPS = [
  {
    id: "email",
    fields: [
      { key: "email.enabled", type: "checkbox", label: i18n["settings.groups.email.enabled"] },
      { key: "email.from", type: "text", label: i18n["settings.groups.email.from"] },
      { key: "email.admin_recipients", type: "text", label: i18n["settings.groups.email.adminRecipients"], hint: i18n["settings.groups.email.adminRecipientsHint"] },
      { key: "email.smtp_host", type: "text", label: i18n["settings.groups.email.smtpHost"] },
      { key: "email.smtp_port", type: "number", label: i18n["settings.groups.email.smtpPort"] },
      { key: "email.smtp_user", type: "text", label: i18n["settings.groups.email.smtpUser"] },
      { key: "email.smtp_password", type: "password", secret: true, label: i18n["settings.groups.email.smtpPassword"] },
      { key: "email.smtp_use_tls", type: "checkbox", label: i18n["settings.groups.email.smtpTls"] },
    ],
  },
  {
    // Runde 3 (Punkt 1): Ereignis-Hooks mit Toggle pro Typ
    id: "events",
    fields: [
      { key: "events.issue", type: "checkbox", label: i18n["settings.groups.events.issue"], hint: i18n["settings.groups.events.hint"] },
      { key: "events.return", type: "checkbox", label: i18n["settings.groups.events.return"] },
      { key: "events.loss", type: "checkbox", label: i18n["settings.groups.events.loss"] },
      { key: "events.person_created", type: "checkbox", label: i18n["settings.groups.events.personCreated"] },
      { key: "events.reminder", type: "checkbox", label: i18n["settings.groups.events.reminder"] },
    ],
  },
  {
    // Runde 3 (Punkt 2): E-Mail-Vorlagen-Editor (eigene Komponente)
    id: "templates",
    custom: "templates",
    fields: [],
  },
  {
    // Runde 3 (Punkt 21): Webhook-Manager (eigene Komponente)
    id: "webhooks",
    custom: "webhooks",
    fields: [],
  },
  {
    id: "nextcloud",
    fields: [
      { key: "nextcloud.enabled", type: "checkbox", label: i18n["settings.groups.nextcloud.enabled"] },
      { key: "nextcloud.url", type: "text", label: i18n["settings.groups.nextcloud.url"] },
      { key: "nextcloud.folder", type: "text", label: i18n["settings.groups.nextcloud.folder"] },
      { key: "nextcloud.token", type: "password", secret: true, label: i18n["settings.groups.nextcloud.token"] },
    ],
  },
  {
    id: "backup",
    fields: [
      {
        key: "backup.time",
        type: "text",
        label: i18n["settings.groups.backup.time"],
        hint: i18n["settings.groups.backup.hint"],
      },
      {
        key: "backup.retention_days",
        type: "number",
        label: i18n["settings.groups.backup.retentionDays"],
      },
    ],
  },
  {
    id: "thresholds",
    fields: [
      { key: "thresholds.low_bands", type: "number", label: i18n["settings.groups.thresholds.lowBands"] },
      { key: "thresholds.warn_days", type: "number", label: i18n["settings.groups.thresholds.warnDays"] },
    ],
  },
  {
    id: "export",
    fields: [
      {
        key: "export.interval_minutes",
        type: "number",
        label: i18n["settings.groups.export.intervalMinutes"],
        hint: i18n["settings.groups.export.intervalHint"],
      },
    ],
  },
  {
    id: "reminders",
    fields: [
      { key: "reminders.enabled", type: "checkbox", label: i18n["settings.groups.reminders.enabled"] },
      {
        key: "reminders.days",
        type: "number",
        label: i18n["settings.groups.reminders.days"],
        hint: i18n["settings.groups.reminders.daysHint"],
      },
      {
        key: "reminders.time",
        type: "text",
        label: i18n["settings.groups.reminders.time"],
        hint: i18n["settings.groups.reminders.timeHint"],
      },
      { key: "reminders.hours", type: "number", label: i18n["settings.groups.reminders.hours"] },
    ],
  },
  {
    // Runde 2 (Punkt 8): generischer OIDC-Client mit Presets
    id: "oidc",
    presets: [
      { label: i18n["settings.groups.oidc.preset.dlrg"], issuer: "https://iam.dlrg.net/auth/realms/master" },
      { label: i18n["settings.groups.oidc.preset.google"], issuer: "https://accounts.google.com" },
      { label: i18n["settings.groups.oidc.preset.microsoft"], issuer: "https://login.microsoftonline.com/<tenant>/v2.0" },
    ],
    fields: [
      { key: "oidc.enabled", type: "checkbox", label: i18n["settings.groups.oidc.enabled"] },
      { key: "oidc.issuer", type: "text", label: i18n["settings.groups.oidc.issuer"], hint: i18n["settings.groups.oidc.hint"] },
      { key: "oidc.client_id", type: "text", label: i18n["settings.groups.oidc.clientId"] },
      { key: "oidc.client_secret", type: "password", secret: true, label: i18n["settings.groups.oidc.clientSecret"] },
      { key: "oidc.scopes", type: "text", label: i18n["settings.groups.oidc.scopes"] },
      { key: "oidc.redirect_uri", type: "text", label: i18n["settings.groups.oidc.redirectUri"] },
      { key: "oidc.admin_idents", type: "text", label: i18n["settings.groups.oidc.adminIdents"] },
    ],
  },
  {
    // Runde 2 (Punkt 9): Zwei-Faktor-Authentisierung
    id: "security",
    fields: [
      { key: "security.totp_admin_required", type: "checkbox", label: i18n["settings.groups.security.totpAdminRequired"], hint: i18n["settings.groups.security.hint"] },
    ],
  },
  {
    // Geo-Referenzdaten (PLZ/Ort/Vorwahl): opt-in, siehe geodata.py
    id: "geo",
    fields: [
      { key: "geo.sync_enabled", type: "checkbox", label: i18n["settings.groups.geo.syncEnabled"], hint: i18n["settings.groups.geo.syncEnabledHint"] },
      { key: "geo.interval_days", type: "number", label: i18n["settings.groups.geo.intervalDays"], hint: i18n["settings.groups.geo.intervalDaysHint"] },
    ],
  },
  {
    // Erscheinungsbild (Skins, Logo, Umgebungs-Badge): Skin-Wechsel,
    // Vereins-Logo und Test/Produktion-Badge. Bewusst installationseigene
    // Konfiguration – keine hart codierten Grafiken im Client-Bundle.
    id: "appearance",
    fields: [
      {
        key: "ui.skin",
        type: "select",
        options: [
          { value: "moon", label: i18n["settings.groups.appearance.skinMoon"] },
          { value: "dlrg", label: i18n["settings.groups.appearance.skinDlrg"] },
        ],
        label: i18n["settings.groups.appearance.skin"],
        hint: i18n["settings.groups.appearance.skinHint"],
      },
      { key: "ui.logo_url", type: "text", label: i18n["settings.groups.appearance.logoUrl"], hint: i18n["settings.groups.appearance.logoUrlHint"] },
      { key: "ui.env_badge", type: "text", label: i18n["settings.groups.appearance.envBadge"], hint: i18n["settings.groups.appearance.envBadgeHint"] },
    ],
  },
];

const fieldId = (key) => `setting-${key.replace(/[^a-zA-Z0-9]+/g, "-")}`;

function isSettingTruthy(value) {
  return value === true || value === 1 || value === "true";
}

function formatSettingValue(value) {
  return value === null || value === undefined ? "" : String(value);
}

const initialFormValues = (settings) => {
  const values = {};
  for (const group of GROUPS) {
    for (const field of group.fields) {
      values[field.key] =
        field.type === "checkbox"
          ? isSettingTruthy(settings?.[field.key])
          : field.secret
            ? ""
            : formatSettingValue(settings?.[field.key]);
    }
  }
  return values;
};

export default function Settings() {
  const { role } = useAuth();
  const isAdmin = role === "admin";
  const [tab, setTab] = useState("ranges");

  // --- Nummernkreise (bestehende Logik, IDs bleiben unverändert) ---
  const [ranges, setRanges] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editId, setEditId] = useState(null);

  // --- Zentrales Einstellungscenter (Punkt 43) ---
  const [settings, setSettings] = useState(null);
  const [formValues, setFormValues] = useState({});
  const [clearedSecrets, setClearedSecrets] = useState({});
  const [settingsError, setSettingsError] = useState("");
  const [settingsMessage, setSettingsMessage] = useState("");
  // Formulareingaben erst nach abgeschlossenem Load sperren/freigeben:
  // sonst überschreibt ein spätes loadSettings()-Ergebnis Klicks des Users.
  const settingsLoading = settings === null;

  const load = async () => {
    try {
      setRanges(await fetchRanges());
    } catch (e) {
      setError(e.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const loadSettings = async () => {
    try {
      const loaded = await fetchSettings();
      setSettings(loaded);
      setFormValues(initialFormValues(loaded));
    } catch (e) {
      setSettingsError(e.response?.data?.detail || i18n["settings.groups.error"]);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (isAdmin && settings === null) {
      loadSettings();
    }
  }, [isAdmin, settings]);

  const setField = (field, value) => setForm((f) => ({ ...f, [field]: value }));
  const setSettingValue = (key, value) => setFormValues((v) => ({ ...v, [key]: value }));

  const validate = () => {
    const start = Number(form.range_start);
    const end = Number(form.range_end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) {
      return i18n["settings.ranges.rangeError"];
    }
    if (form.color && !COLOR_RE.test(form.color.trim())) {
      return i18n["settings.ranges.colorError"];
    }
    const times = parseEntryTimes(form.entryTimes);
    if (times.length > 0 && times.some((t) => !TIME_RE.test(t))) {
      return i18n["settings.ranges.entryTimesError"];
    }
    return "";
  };

  const buildFields = () => ({
    name: form.name.trim() || undefined,
    range_start: Number(form.range_start),
    range_end: Number(form.range_end),
    valid_until: form.valid_until || undefined,
    color: form.color.trim() || undefined,
    entry_times: parseEntryTimes(form.entryTimes),
    note: form.note.trim() || undefined,
  });

  const afterBandsCreated = (res, from, to) => {
    const msg = i18n["settings.ranges.bandsCreated"]
      .replace("{count}", String(res.created))
      .replace("{from}", String(from))
      .replace("{to}", String(to));
    setMessage(msg);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      const range = await createRange(buildFields());
      const res = await createBandsForRange(range.id);
      afterBandsCreated(res, range.range_start, range.range_end);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const startEdit = (range) => {
    setEditId(range.id);
    setForm({
      name: range.name || "",
      range_start: String(range.range_start),
      range_end: String(range.range_end),
      valid_until: range.valid_until || "",
      color: range.color || "",
      entryTimes: (range.entry_times || []).join(", "),
      note: range.note || "",
    });
    setError("");
    setMessage("");
  };

  const handleEdit = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      await updateRange(editId, buildFields());
      setMessage(i18n["settings.ranges.saved"]);
      setEditId(null);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const handleDelete = async (range) => {
    const label = range.name || `${range.range_start}–${range.range_end}`;
    const confirmText = i18n["settings.ranges.deleteConfirm"]
      .replace("{range}", label)
      .replace("{from}", String(range.range_start))
      .replace("{to}", String(range.range_end));
    if (!window.confirm(confirmText)) return;
    try {
      await deleteRange(range.id);
      setMessage(i18n["settings.ranges.deleted"]);
      setError("");
      if (editId === range.id) {
        setEditId(null);
        setForm(EMPTY_FORM);
      }
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const handleCreateBands = async (range) => {
    setError("");
    try {
      const res = await createBandsForRange(range.id);
      afterBandsCreated(res, range.range_start, range.range_end);
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  // --- Einstellungen: nur geänderte Felder übermitteln ---
  const collectChanges = () => {
    const changed = {};
    for (const group of GROUPS) {
      for (const field of group.fields) {
        const key = field.key;
        if (field.secret) {
          const value = (formValues[key] ?? "").trim();
          if (value !== "") {
            changed[key] = value;
          } else if (clearedSecrets[key]) {
            changed[key] = null;
          }
          // sonst: leer = unverändert (wird gar nicht gesendet)
        } else if (field.type === "checkbox") {
          const now = !!formValues[key];
          if (now !== isSettingTruthy(settings?.[key])) {
            changed[key] = now;
          }
        } else {
          const value = (formValues[key] ?? "").trim();
          const initial = formatSettingValue(settings?.[key]);
          if (value !== initial) {
            if (value === "") {
              changed[key] = null;
            } else if (field.type === "number") {
              const num = Number(value);
              if (!Number.isFinite(num)) {
                return { error: `${field.label}: ${i18n["settings.groups.invalidNumber"]}` };
              }
              changed[key] = num;
            } else {
              changed[key] = value;
            }
          }
        }
      }
    }
    return { changed };
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setSettingsError("");
    setSettingsMessage("");
    const { changed, error: collectError } = collectChanges();
    if (collectError) {
      setSettingsError(collectError);
      return;
    }
    try {
      const updated = await updateSettings(changed);
      setSettings(updated);
      setFormValues(initialFormValues(updated));
      setClearedSecrets({});
      // Erscheinung sofort übernehmen (Skin/Badge/Logo gelten installationsweit)
      loadAppearance();
      setSettingsMessage(i18n["settings.groups.saved"]);
    } catch (err) {
      setSettingsError(err.response?.data?.detail || i18n["settings.groups.error"]);
    }
  };

  // Nur der Nummernkreis-Tab ist für alle sichtbar; Gruppen-Tab wird auf
  // „ranges“ zurückgesetzt, falls kein Admin (mehr) eingeloggt ist.
  const activeTab = isAdmin && GROUPS.some((g) => g.id === tab) ? tab : "ranges";
  const activeGroup = GROUPS.find((g) => g.id === activeTab);

  const tabButton = (id, label, active) => (
    <button
      id={`tab-${id}`}
      type="button"
      onClick={() => setTab(id)}
      className={`py-1 px-3 rounded-t ${
        active
          ? "bg-moon-600 text-white"
          : "bg-moon-800 text-moon-200 hover:bg-moon-700"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="p-6 w-full max-w-5xl">
      <h2 className="text-2xl font-bold mb-4">{i18n["settings.title"]}</h2>
      {!isAdmin && (
        <p className="mb-3 text-sm text-moon-200">{i18n["settings.adminHint"]}</p>
      )}

      {/* Tabs – Nummernkreise ist Standard-Tab */}
      <div id="settings-tabs" className="flex flex-wrap gap-1 border-b border-moon-600">
        {tabButton("ranges", i18n["settings.groups.tab.ranges"], activeTab === "ranges")}
        {isAdmin &&
          GROUPS.map((g) => tabButton(g.id, i18n[`settings.groups.tab.${g.id}`], activeTab === g.id))}
      </div>

      {activeTab === "ranges" && (
        <>
          <h3 className="text-xl font-semibold mb-3 mt-4">{i18n["settings.ranges"]}</h3>

          <form
            onSubmit={editId ? handleEdit : handleCreate}
            className="bg-moon-800 p-4 rounded mb-4"
          >
            <p className="font-semibold mb-3">
              {editId
                ? i18n["settings.ranges.editTitle"].replace("{name}", form.name || `#${editId}`)
                : i18n["settings.ranges.add"]}
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="block">
                <span className="block mb-1">{i18n["settings.ranges.start"]}</span>
                <input
                  id="range-start"
                  type="number"
                  required
                  value={form.range_start}
                  onChange={(e) => setField("range_start", e.target.value)}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
              <label className="block">
                <span className="block mb-1">{i18n["settings.ranges.end"]}</span>
                <input
                  id="range-end"
                  type="number"
                  required
                  value={form.range_end}
                  onChange={(e) => setField("range_end", e.target.value)}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
              <label className="block">
                <span className="block mb-1">{i18n["settings.ranges.name"]}</span>
                <input
                  id="range-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => setField("name", e.target.value)}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
              <label className="block">
                <span className="block mb-1">{i18n["settings.ranges.color"]}</span>
                <input
                  id="range-color"
                  type="text"
                  value={form.color}
                  onChange={(e) => setField("color", e.target.value)}
                  placeholder="#e01e37"
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
              <label className="block">
                <span className="block mb-1">{i18n["settings.ranges.validUntil"]}</span>
                <input
                  id="range-valid-until"
                  type="date"
                  value={form.valid_until}
                  onChange={(e) => setField("valid_until", e.target.value)}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
              <label className="block">
                <span className="block mb-1">{i18n["settings.ranges.entryTimes"]}</span>
                <input
                  id="range-entry-times"
                  type="text"
                  value={form.entryTimes}
                  onChange={(e) => setField("entryTimes", e.target.value)}
                  placeholder="09:00, 18:30"
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
                <span className="block mt-1 text-xs text-moon-200">
                  {i18n["settings.ranges.entryTimesHint"]}
                </span>
              </label>
              <label className="block md:col-span-2">
                <span className="block mb-1">{i18n["settings.ranges.note"]}</span>
                <input
                  id="range-note"
                  type="text"
                  value={form.note}
                  onChange={(e) => setField("note", e.target.value)}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
            </div>
            <div className="mt-3 flex gap-2">
              <button
                id={editId ? "range-edit-button" : "range-create-button"}
                type="submit"
                className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
              >
                {editId ? i18n["button.save"] : i18n["settings.ranges.button"]}
              </button>
              {editId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditId(null);
                    setForm(EMPTY_FORM);
                    setError("");
                  }}
                  className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
                >
                  {i18n["button.cancel"]}
                </button>
              )}
            </div>
            {error && <p className="mt-3 text-red-400">{error}</p>}
            {message && <p className="mt-3 text-green-400">{message}</p>}
          </form>

          {ranges.length === 0 ? (
            <EmptyState icon="🔢" text={i18n["settings.ranges.empty"]} />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full bg-moon-800 text-white">
                <thead>
                  <tr>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.id"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.name"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.start"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.end"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.color"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.entryTimes"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.validUntil"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.note"]}</th>
                    <th className="p-2 text-left">{i18n["settings.ranges.column.actions"]}</th>
                  </tr>
                </thead>
                <tbody>
                  {ranges.map((r) => (
                    <tr key={r.id} className="border-b border-moon-700">
                      <td className="p-2">{r.id}</td>
                      <td className="p-2">{r.name || "-"}</td>
                      <td className="p-2">{r.range_start}</td>
                      <td className="p-2">{r.range_end}</td>
                      <td className="p-2">
                        {r.color ? (
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="inline-block w-3 h-3 rounded"
                              style={{ backgroundColor: r.color }}
                            />
                            <span>{r.color}</span>
                          </span>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="p-2">{(r.entry_times || []).join(", ") || "-"}</td>
                      <td className="p-2">{r.valid_until || "-"}</td>
                      <td className="p-2">{r.note || "-"}</td>
                      <td className="p-2 whitespace-nowrap space-x-2">
                        <button
                          onClick={() => startEdit(r)}
                          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
                        >
                          {i18n["settings.ranges.edit"]}
                        </button>
                        <button
                          onClick={() => handleDelete(r)}
                          className="bg-moon-300 hover:bg-moon-200 text-black py-1 px-2 rounded"
                        >
                          {i18n["settings.ranges.delete"]}
                        </button>
                        <button
                          onClick={() => handleCreateBands(r)}
                          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
                        >
                          {i18n["settings.ranges.createBands"]}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {activeGroup?.custom === "webhooks" && (
        <WebhookManager settings={settings} onSaved={loadSettings} />
      )}
      {activeGroup?.custom === "templates" && <TemplatesEditor onSaved={loadSettings} />}
      {activeTab === "geo" && <GeoStatusPanel onSynced={loadSettings} />}

      {activeGroup && !activeGroup.custom && (
        <form
          onSubmit={handleSaveSettings}
          className="bg-moon-800 p-4 rounded mb-4 mt-4"
        >
          <p className="font-semibold mb-3">{i18n[`settings.groups.tab.${activeGroup.id}`]}</p>
          {activeGroup.presets && (
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <span className="text-sm text-moon-200">{i18n["settings.groups.oidc.issuer"]}:</span>
              {activeGroup.presets.map((preset) => (
                <button
                  key={preset.issuer}
                  type="button"
                  id={`oidc-preset-${preset.issuer.replace(/[^a-z0-9]+/gi, "-")}`}
                  className="bg-moon-600 hover:bg-moon-500 text-white text-sm py-1 px-2 rounded"
                  disabled={settingsLoading}
                  onClick={() => setSettingValue("oidc.issuer", preset.issuer)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            {activeGroup.fields.map((field) =>
              field.type === "select" ? (
                <label key={field.key} className="block">
                  <span className="block mb-1">{field.label}</span>
                  <select
                    id={fieldId(field.key)}
                    value={formValues[field.key] || field.options[0].value}
                    onChange={(e) => setSettingValue(field.key, e.target.value)}
                    disabled={settingsLoading}
                    className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                  >
                    {field.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {field.hint && (
                    <span className="block mt-1 text-xs text-moon-200">{field.hint}</span>
                  )}
                </label>
              ) : field.type === "checkbox" ? (
                <label key={field.key} className="flex flex-wrap items-center gap-2 md:col-span-2">
                  <input
                    id={fieldId(field.key)}
                    type="checkbox"
                    checked={!!formValues[field.key]}
                    onChange={(e) => setSettingValue(field.key, e.target.checked)}
                    disabled={settingsLoading}
                    className="w-4 h-4"
                  />
                  <span>{field.label}</span>
                  {field.hint && (
                    <span className="w-full text-xs text-moon-200">{field.hint}</span>
                  )}
                </label>
              ) : (
                <label key={field.key} className="block">
                  <span className="block mb-1">{field.label}</span>
                  <input
                    id={fieldId(field.key)}
                    type={field.type}
                    value={formValues[field.key] ?? ""}
                    onChange={(e) => setSettingValue(field.key, e.target.value)}
                    disabled={settingsLoading}
                    className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                  />
                  {field.secret && settings?.[field.key] === "***" && (
                    <>
                      <span className="block mt-1 text-xs text-moon-200">
                        {i18n["settings.groups.secretSet"]}
                      </span>
                      <label className="flex items-center gap-2 mt-1">
                        <input
                          id={`${fieldId(field.key)}-clear`}
                          type="checkbox"
                          checked={!!clearedSecrets[field.key]}
                          onChange={(e) =>
                            setClearedSecrets((c) => ({ ...c, [field.key]: e.target.checked }))
                          }
                          disabled={settingsLoading}
                          className="w-4 h-4"
                        />
                        <span className="text-sm">{i18n["settings.groups.secretClear"]}</span>
                      </label>
                    </>
                  )}
                  {field.hint && (
                    <span className="block mt-1 text-xs text-moon-200">{field.hint}</span>
                  )}
                </label>
              )
            )}
          </div>
          <div className="mt-3">
            <button
              id="settings-save-button"
              type="submit"
              disabled={settingsLoading}
              className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
            >
              {i18n["settings.groups.save"]}
            </button>
          </div>
          <p className="mt-2 text-xs text-moon-200">{i18n["settings.groups.unchangedHint"]}</p>
          {settingsError && <p className="mt-3 text-red-400">{settingsError}</p>}
          {settingsMessage && <p className="mt-3 text-green-400">{settingsMessage}</p>}
        </form>
      )}
    </div>
  );
}
