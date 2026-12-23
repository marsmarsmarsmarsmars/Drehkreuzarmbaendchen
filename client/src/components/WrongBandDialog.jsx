import React, { useEffect, useState } from "react";
import { wrongBandCorrection } from "../services/api.ts";
import i18n from "../i18n/de.json";

/**
 * „Falsches Bändchen"-Korrektur (Runde 6, Punkt 37).
 *
 * Das falsch ausgegebene Bändchen wird zurückgenommen und das korrekt
 * gemeinte (verfügbare) Bändchen an dieselbe Person ausgegeben.
 * Die Begründung ist ein Pflichtfeld.
 */
export default function WrongBandDialog({ band, bands, onClose, onSaved }) {
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Nur verfügbare, andere Bändchen sind korrekte Ziele.
  const targets = bands.filter((b) => b.id !== band.id && b.status === "verfügbar");

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = reason.trim();
    if (!targetId || !trimmed) {
      setError(i18n["wrongband.missing"]);
      return;
    }
    setError("");
    setSaving(true);
    try {
      await wrongBandCorrection(band.id, Number(targetId), trimmed);
      onSaved();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <form
        onSubmit={handleSave}
        className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-md w-full mx-4 dark:bg-slate-900"
      >
        <h3 className="text-xl font-semibold mb-3">
          {i18n["wrongband.title"]} – {band.number}
        </h3>
        <p className="mb-3 text-sm text-moon-200 dark:text-slate-400">{i18n["wrongband.hint"]}</p>
        <label className="block mb-3">
          <span className="block mb-1">{i18n["wrongband.target"]}</span>
          <select
            id="wrongband-target"
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            className="w-full bg-moon-700 border border-moon-600 rounded py-1 px-2 dark:bg-slate-800 dark:border-slate-600"
          >
            <option value="">{i18n["wrongband.target"]}</option>
            {targets.map((b) => (
              <option key={b.id} value={b.id}>
                {b.number}
              </option>
            ))}
          </select>
        </label>
        <label className="block mb-3">
          <span className="block mb-1">{i18n["wrongband.reason"]}</span>
          <textarea
            id="wrongband-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            className="w-full bg-moon-700 border border-moon-600 rounded py-1 px-2 dark:bg-slate-800 dark:border-slate-600"
            placeholder={i18n["wrongband.reasonPlaceholder"]}
          />
        </label>
        {error && <p className="mb-3 text-red-400">{error}</p>}
        <div className="flex gap-2">
          <button
            type="submit"
            id="wrongband-save"
            disabled={saving}
            className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
          >
            {i18n["wrongband.submit"]}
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
