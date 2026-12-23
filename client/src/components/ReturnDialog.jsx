import React, { useState } from "react";
import { returnBand } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function ReturnDialog({ band, onClose, onSaved }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      const res = await returnBand(band.id);
      onSaved(res);
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-md w-full mx-4">
        <h3 className="text-xl font-semibold mb-3">
          {i18n["modal.return.title"]} – {band.number}
        </h3>
        {band.person_name && (
          <p className="mb-3">
            {i18n["dashboard.person"]}: {band.person_name}
          </p>
        )}
        {error && <p className="mb-3 text-red-400">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            id="return-save-button"
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
          >
            {i18n["button.confirm"]}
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
