import React, { useEffect, useState } from "react";
import { fetchPersons, reserveBand } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function ReserveDialog({ band, onClose, onSaved }) {
  const [persons, setPersons] = useState([]);
  const [personId, setPersonId] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchPersons()
      .then(setPersons)
      .catch(() => setPersons([]));
  }, []);

  const handleSave = async () => {
    if (saving || !personId) return;
    setError("");
    setSaving(true);
    try {
      await reserveBand(band.id, Number(personId));
      onSaved();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-md w-full mx-4">
        <h3 className="text-xl font-semibold mb-3">
          {i18n["modal.reserve.title"]} – {band.number}
        </h3>
        {persons.length === 0 ? (
          <p className="mb-3">{i18n["modal.reserve.empty"]}</p>
        ) : (
          <label className="block mb-3">
            <span className="block mb-1">{i18n["modal.reserve.person"]}</span>
            <select
              id="reserve-person-select"
              value={personId}
              onChange={(e) => setPersonId(e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            >
              <option value="">{i18n["groups.memberPlaceholder"]}</option>
              {persons.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && <p className="mb-3 text-red-400">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            id="reserve-save-button"
            type="button"
            onClick={handleSave}
            disabled={saving || !personId}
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
      </div>
    </div>
  );
}
