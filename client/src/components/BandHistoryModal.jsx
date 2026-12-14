import React, { useEffect, useState } from "react";
import { bandHistory } from "../services/api.ts";
import i18n from "../i18n/de.json";

const ACTION_KEYS = {
  ISSUE: "action.issue",
  RETURN: "action.return",
  RESERVE: "action.reserve",
  CANCEL_RESERVE: "action.cancel_res",
  LOSS: "action.loss",
  RESTORE: "action.restore",
  SWAP_OUT: "action.swap_out",
  SWAP_IN: "action.swap_in",
};

export function formatDateTime(value) {
  if (!value) return "–";
  // Server liefert ISO ohne Zeitzone (ggf. 6 Dezimalstellen) – auf
  // gültiges ISO formatieren, damit der Browser es verlässlich parst.
  const iso = String(value).slice(0, 19).replace(" ", "T");
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString("de-DE");
}

export default function BandHistoryModal({ band, onClose }) {
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    bandHistory(band.id)
      .then(setEntries)
      .catch((e) => setError(e.response?.data?.detail || i18n["error.generic"]));
  }, [band.id]);

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-3xl w-full mx-4">
        <h3 className="text-xl font-semibold mb-3">
          {i18n["modal.history.title"]} – {band.number}
        </h3>
        {error && <p className="mb-3 text-red-400">{error}</p>}
        {!error && entries.length === 0 && (
          <p className="mb-3">{i18n["modal.history.empty"]}</p>
        )}
        {entries.length > 0 && (
          <div className="overflow-x-auto max-h-96">
            <table className="min-w-full bg-moon-900">
              <thead>
                <tr>
                  <th className="p-2 text-left">{i18n["modal.history.timestamp"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.action"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.band"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.person"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.user"]}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id} className="border-b border-moon-700">
                    <td className="p-2 whitespace-nowrap">{formatDateTime(entry.timestamp)}</td>
                    <td className="p-2">
                      {i18n[ACTION_KEYS[entry.action]] || entry.action}
                    </td>
                    <td className="p-2">{entry.band_id}</td>
                    <td className="p-2">{entry.person_name || "–"}</td>
                    <td className="p-2">{entry.username || "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
          >
            {i18n["button.close"]}
          </button>
        </div>
      </div>
    </div>
  );
}
