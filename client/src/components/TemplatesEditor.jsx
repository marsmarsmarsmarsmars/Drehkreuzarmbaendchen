import React, { useEffect, useState } from "react";
import { useAuth, fetchEmailTemplates, saveEmailTemplates } from "../services/api.ts";
import i18n from "../i18n/de.json";

// Reihenfolge der Vorlagen-Ereignisse (Punkt 2)
const TEMPLATE_EVENTS = ["issue", "return", "loss", "person_created", "reminder"];

const EVENT_LABELS = {
  issue: "settings.groups.templates.event.issue",
  return: "settings.groups.templates.event.return",
  loss: "settings.groups.templates.event.loss",
  person_created: "settings.groups.templates.event.personCreated",
  reminder: "settings.groups.templates.event.reminder",
};

// Beispielwerte für die Vorschau (client-seitig, identische Platzhalter
// wie im Backend: {name}, {band}, {person}, {datum}, {tage}).
const SAMPLE_CONTEXT = {
  name: "Max Mustermann",
  band: "123",
  person: "Max Mustermann",
  datum: new Date().toLocaleDateString("de-DE"),
  tage: "14",
};

function renderPreview(text) {
  return String(text || "").replace(/\{(\w+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(SAMPLE_CONTEXT, key) ? SAMPLE_CONTEXT[key] : ""
  );
}

/**
 * E-Mail-Vorlagen-Editor (Punkt 2): Betreff + Text je Ereignis, mit
 * Vorschau und „Zurücksetzen auf Standard“. Gespeichert wird über die
 * Settings-Keys ``templates.<ereignis>``.
 */
export default function TemplatesEditor({ onSaved }) {
  const { role } = useAuth();
  const isAdmin = role === "admin";
  const [templates, setTemplates] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    fetchEmailTemplates()
      .then((loaded) => {
        if (cancelled) return;
        setTemplates(loaded);
        const initial = {};
        for (const event of TEMPLATE_EVENTS) {
          const tpl = loaded[event];
          if (tpl) initial[event] = { subject: tpl.subject, body: tpl.body };
        }
        setDrafts(initial);
      })
      .catch(() => {
        if (!cancelled) setError(i18n["settings.groups.error"]);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  if (!isAdmin) {
    return <p className="mt-4 text-sm text-moon-200">{i18n["settings.adminHint"]}</p>;
  }

  if (!templates) {
    return <p className="mt-4 text-sm text-moon-200">{i18n["settings.groups.loading"] || ""}</p>;
  }

  const setDraft = (event, patch) =>
    setDrafts((d) => ({ ...d, [event]: { ...d[event], ...patch } }));

  const resetToDefault = (event) => {
    const tpl = templates[event];
    if (!tpl) return;
    setDraft(event, { subject: tpl.default_subject, body: tpl.default_body });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    try {
      await saveEmailTemplates(drafts);
      setMessage(i18n["settings.groups.templates.saved"]);
      const loaded = await fetchEmailTemplates();
      setTemplates(loaded);
      const initial = {};
      for (const event of TEMPLATE_EVENTS) {
        const tpl = loaded[event];
        if (tpl) initial[event] = { subject: tpl.subject, body: tpl.body };
      }
      setDrafts(initial);
      await onSaved?.();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.groups.error"]);
    }
  };

  return (
    <form onSubmit={handleSave} className="bg-moon-800 p-4 rounded mb-4 mt-4">
      <p className="font-semibold mb-1">{i18n["settings.groups.tab.templates"]}</p>
      <p className="text-xs text-moon-200 mb-3">{i18n["settings.groups.templates.hint"]}</p>

      <div className="space-y-4">
        {TEMPLATE_EVENTS.map((event) => {
          const tpl = templates[event];
          const draft = drafts[event] || { subject: "", body: "" };
          const isDefault = draft.subject === tpl?.default_subject && draft.body === tpl?.default_body;
          return (
            <div key={event} className="border border-moon-600 rounded p-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-semibold">{i18n[EVENT_LABELS[event]]}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setPreview(preview === event ? null : event)}
                    className="bg-moon-700 hover:bg-moon-600 text-white text-sm py-1 px-2 rounded"
                  >
                    {i18n["settings.groups.templates.preview"]}
                  </button>
                  <button
                    type="button"
                    onClick={() => resetToDefault(event)}
                    className="bg-moon-700 hover:bg-moon-600 text-white text-sm py-1 px-2 rounded"
                  >
                    {i18n["settings.groups.templates.reset"]}
                  </button>
                </div>
              </div>
              <label className="block mb-2">
                <span className="block mb-1 text-sm">{i18n["settings.groups.templates.subject"]}</span>
                <input
                  id={`template-subject-${event}`}
                  type="text"
                  value={draft.subject}
                  onChange={(e) => setDraft(event, { subject: e.target.value })}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
                />
              </label>
              <label className="block">
                <span className="block mb-1 text-sm">{i18n["settings.groups.templates.body"]}</span>
                <textarea
                  id={`template-body-${event}`}
                  rows={5}
                  value={draft.body}
                  onChange={(e) => setDraft(event, { body: e.target.value })}
                  className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white font-mono text-sm"
                />
              </label>
              {preview === event && (
                <div className="mt-2">
                  <div className="text-xs text-moon-200 mb-1">{i18n["settings.groups.templates.previewTitle"]}</div>
                  <div className="bg-moon-900 border border-moon-600 rounded p-2 text-sm whitespace-pre-wrap">
                    <div className="font-semibold mb-1">{renderPreview(draft.subject)}</div>
                    <div>{renderPreview(draft.body)}</div>
                  </div>
                </div>
              )}
              {isDefault && (
                <div className="mt-1 text-xs text-moon-200">{i18n["settings.groups.templates.isDefault"]}</div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3">
        <button id="settings-save-button" type="submit" className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded">
          {i18n["settings.groups.save"]}
        </button>
      </div>
      {error && <p className="mt-3 text-red-400">{error}</p>}
      {message && <p className="mt-3 text-green-400">{message}</p>}
    </form>
  );
}
