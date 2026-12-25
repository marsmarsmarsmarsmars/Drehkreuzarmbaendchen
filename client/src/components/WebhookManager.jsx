import React, { useEffect, useState } from "react";
import { useAuth, updateSettings, sendTestWebhook } from "../services/api.ts";
import i18n from "../i18n/de.json";

/**
 * Webhook-Manager (Punkt 21): Liste von Webhooks {name, url, events,
 * secret} als Setting ``webhooks.list``. Geheimnisse folgen der
 * Secret-Konvention („***“ = gesetzt, leer = unverändert).
 */
export default function WebhookManager({ settings, onSaved }) {
  const { role } = useAuth();
  const isAdmin = role === "admin";
  const [enabled, setEnabled] = useState(false);
  const [list, setList] = useState([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [testResult, setTestResult] = useState("");

  useEffect(() => {
    if (!settings) return;
    setEnabled(settings["webhooks.enabled"] === true || settings["webhooks.enabled"] === "true");
    const raw = settings["webhooks.list"];
    if (Array.isArray(raw)) {
      setList(
        raw.map((entry) => ({
          name: entry?.name || "",
          url: entry?.url || "",
          events: Array.isArray(entry?.events) ? entry.events.join(", ") : String(entry?.events || ""),
          secret: entry?.secret || "",
          secretSet: entry?.secret === "***",
        }))
      );
    } else {
      setList([]);
    }
  }, [settings]);

  if (!isAdmin) {
    return <p className="mt-4 text-sm text-moon-200">{i18n["settings.adminHint"]}</p>;
  }

  const updateEntry = (index, patch) =>
    setList((entries) => entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));

  const addEntry = () => setList((entries) => [...entries, { name: "", url: "", events: "", secret: "", secretSet: false }]);

  const removeEntry = (index) => setList((entries) => entries.filter((_, i) => i !== index));

  const handleSave = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    try {
      const payload = list.map((entry) => {
        const events = String(entry.events || "")
          .split(",")
          .map((ev) => ev.trim())
          .filter(Boolean);
        const out = { name: entry.name.trim(), url: entry.url.trim(), events };
        // Secret-Konvention: „***“/leer = gespeichertes Geheimnis behalten
        // (das Backend merged beim Speichern).
        if (entry.secret && entry.secret !== "***") out.secret = entry.secret;
        return out;
      });
      await updateSettings({ "webhooks.enabled": enabled, "webhooks.list": payload });
      setMessage(i18n["settings.groups.saved"]);
      await onSaved?.();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.groups.error"]);
    }
  };

  const handleTest = async () => {
    setError("");
    setMessage("");
    try {
      const result = await sendTestWebhook();
      const summary = (result.results || [])
        .map((r) => `${r.name}: ${r.ok ? i18n["settings.groups.webhooks.testOk"] : i18n["settings.groups.webhooks.testFail"]}`)
        .join("; ");
      setMessage(summary || i18n["settings.groups.webhooks.testNone"]);
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.groups.webhooks.testFail"]);
    }
  };

  return (
    <form onSubmit={handleSave} className="bg-moon-800 p-4 rounded mb-4 mt-4">
      <p className="font-semibold mb-3">{i18n["settings.groups.tab.webhooks"]}</p>
      <label className="flex items-center gap-2 mb-3">
        <input
          id="setting-webhooks-enabled"
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          disabled={!settings}
          className="w-4 h-4"
        />
        <span>{i18n["settings.groups.webhooks.enabled"]}</span>
      </label>
      <p className="text-xs text-moon-200 mb-3">{i18n["settings.groups.webhooks.hint"]}</p>

      {list.length === 0 && <p className="text-sm text-moon-200 mb-3">{i18n["settings.groups.webhooks.empty"]}</p>}

      <div className="space-y-3">
        {list.map((entry, index) => (
          <div key={index} className="grid gap-2 md:grid-cols-4 border border-moon-600 rounded p-3">
            <label className="block">
              <span className="block mb-1 text-sm">{i18n["settings.groups.webhooks.name"]}</span>
              <input
                id={`webhook-name-${index}`}
                type="text"
                value={entry.name}
                onChange={(e) => updateEntry(index, { name: e.target.value })}
                disabled={!settings}
                className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
              />
            </label>
            <label className="block md:col-span-2">
              <span className="block mb-1 text-sm">{i18n["settings.groups.webhooks.url"]}</span>
              <input
                id={`webhook-url-${index}`}
                type="text"
                value={entry.url}
                onChange={(e) => updateEntry(index, { url: e.target.value })}
                disabled={!settings}
                className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
              />
            </label>
            <label className="block">
              <span className="block mb-1 text-sm">{i18n["settings.groups.webhooks.events"]}</span>
              <input
                id={`webhook-events-${index}`}
                type="text"
                value={entry.events}
                onChange={(e) => updateEntry(index, { events: e.target.value })}
                disabled={!settings}
                className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
              />
            </label>
            <label className="block md:col-span-2">
              <span className="block mb-1 text-sm">{i18n["settings.groups.webhooks.secret"]}</span>
              <input
                id={`webhook-secret-${index}`}
                type="password"
                value={entry.secretSet && !entry.secret ? "" : entry.secret}
                onChange={(e) => updateEntry(index, { secret: e.target.value })}
                disabled={!settings}
                className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
              />
              {entry.secretSet && (
                <span className="block mt-1 text-xs text-moon-200">{i18n["settings.groups.secretSet"]}</span>
              )}
            </label>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => removeEntry(index)}
                className="bg-moon-300 hover:bg-moon-200 text-black py-1 px-3 rounded"
              >
                {i18n["settings.groups.webhooks.remove"]}
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={addEntry} className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded">
          {i18n["settings.groups.webhooks.add"]}
        </button>
        <button id="settings-save-button" type="submit" disabled={!settings} className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded">
          {i18n["settings.groups.save"]}
        </button>
        <button
          id="webhook-test-button"
          type="button"
          onClick={handleTest}
          className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
        >
          {i18n["settings.groups.webhooks.test"]}
        </button>
      </div>
      {error && <p className="mt-3 text-red-400">{error}</p>}
      {message && <p className="mt-3 text-green-400">{message}</p>}
    </form>
  );
}
