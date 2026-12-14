import React, { useEffect, useState } from "react";
import { fetchBands, swapBands } from "../services/api.ts";
import i18n from "../i18n/de.json";

/**
 * „Band tauschen"-Dialog (zwei Bänder derselben Person, z. B. 50 → 811).
 * Das Ziel-Band muss frei verfügbar sein (Status „verfügbar").
 */
export default function SwapDialog({ band, onClose, onSaved }) {
  const [targets, setTargets] = useState([]);
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchBands()
      .then((bands) =>
        setTargets(bands.filter((b) => b.id !== band.id && b.status === "verfügbar"))
      )
      .catch(() => setTargets([]));
  }, [band.id]);

  const handleSave = async () => {
    if (saving || !targetId) return;
    setError("");
    setSaving(true);
    try {
      await swapBands(band.id, Number(targetId));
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
          {i18n["modal.swap.title"]} – {band.number}
        </h3>
        <p className="text-xs text-moon-200 mb-3">{i18n["modal.swap.hint"]}</p>
        {targets.length === 0 ? (
          <p className="mb-3">{i18n["modal.swap.none"]}</p>
        ) : (
          <label className="block mb-3">
            <span className="block mb-1">{i18n["modal.swap.target"]}</span>
            <select
              id="swap-target-select"
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            >
              <option value="">{i18n["people.availableBandPlaceholder"]}</option>
              {targets.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.number}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && <p className="mb-3 text-red-400">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            id="swap-save-button"
            type="button"
            onClick={handleSave}
            disabled={saving || !targetId}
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
