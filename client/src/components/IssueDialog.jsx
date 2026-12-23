import React, { useEffect, useState } from "react";
import { fetchPersons, issueBand } from "../services/api.ts";
import i18n from "../i18n/de.json";

/**
 * „Band ausgeben"-Dialog.
 *
 * `#issue-person` bleibt ein freier Text-Input (E2E nutzt page.fill darauf),
 * zusätzlich kann optional eine Person aus der Liste gewählt werden.
 * Wird eine Person gewählt, hat sie Vorrang (person_id).
 */
export default function IssueDialog({ band, onClose, onSaved }) {
  const [personName, setPersonName] = useState("");
  const [personId, setPersonId] = useState("");
  const [persons, setPersons] = useState([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchPersons()
      .then(setPersons)
      .catch(() => setPersons([]));
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError("");
    const name = personName.trim();
    const pid = personId ? Number(personId) : undefined;
    if (!name && !pid) return;
    setSaving(true);
    try {
      const res = await issueBand(band.id, name || undefined, pid);
      onSaved(res);
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <form
        onSubmit={handleSave}
        className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-md w-full mx-4"
      >
        <h3 className="text-xl font-semibold mb-3">
          {i18n["modal.issue.title"]} – {band.number}
        </h3>
        <label className="block mb-3">
          <span className="block mb-1">{i18n["modal.issue.person"]}</span>
          <input
            id="issue-person"
            type="text"
            value={personName}
            onChange={(e) => setPersonName(e.target.value)}
            className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
          />
        </label>
        <label className="block mb-3">
          <span className="block mb-1">{i18n["modal.issue.personSelect"]}</span>
          <select
            id="issue-person-select"
            value={personId}
            onChange={(e) => setPersonId(e.target.value)}
            className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
          >
            <option value="">{i18n["modal.issue.personPlaceholder"]}</option>
            {persons.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-moon-200 mb-3">{i18n["modal.issue.hint"]}</p>
        {error && <p className="mb-3 text-red-400">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            id="issue-save-button"
            type="submit"
            disabled={saving || (!personName.trim() && !personId)}
            className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
          >
            {i18n["button.save"]}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
          >
            {i18n["button.cancel"]}
          </button>
        </div>
      </form>
    </div>
  );
}
