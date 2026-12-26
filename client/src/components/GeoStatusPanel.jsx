import React, { useCallback, useEffect, useState } from "react";
import { fetchGeoStatus, triggerGeoSync } from "../services/api.ts";
import i18n from "../i18n/de.json";

// ---------------------------------------------------------------------------
// Statuspanel für die Geo-Referenzdaten (PLZ/Ort/Vorwahl, opt-in)
//
// Zeigt letzten Sync, Datensatz-Zählungen und die Quellen-Fingerprints
// (SHA-256).  Der „Jetzt synchronisieren“-Button triggert den manuellen
// Sync; ein Quellenwechsel (Fingerprint-Änderung) wird zusätzlich als
// In-App-Benachrichtigung gemeldet (siehe geodata.run_sync).
// ---------------------------------------------------------------------------

function formatTime(value) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleString("de-DE");
  } catch {
    return String(value);
  }
}

function shortFingerprint(value) {
  if (!value) return "–";
  return String(value).slice(0, 16) + "…";
}

export default function GeoStatusPanel({ onSynced }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(() => {
    fetchGeoStatus()
      .then((s) => {
        setStatus(s);
        setError("");
      })
      .catch((e) => setError(e.response?.data?.detail || i18n["settings.groups.error"]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      const res = await triggerGeoSync();
      setMessage(
        i18n["settings.geo.sync.done"]
          .replace("{areaCodes}", String(res?.area_codes ?? 0))
          .replace("{plzOrte}", String(res?.plz_orte ?? 0))
      );
      await load();
      // geo.last_sync hat sich geändert → Einstellungen nachladen.
      if (onSynced) onSynced();
    } catch (e) {
      setError(e.response?.data?.detail || i18n["settings.geo.sync.error"]);
    } finally {
      setSyncing(false);
    }
  };

  if (error && !status) {
    return <p className="mt-3 text-red-400">{error}</p>;
  }
  if (!status) {
    return <p className="mt-3 text-moon-200">{i18n["settings.groups.loading"]}</p>;
  }

  return (
    <div className="bg-moon-800 text-white p-4 rounded mb-4">
      <p className="font-semibold mb-3">{i18n["settings.geo.status"]}</p>
      <p className="text-sm">
        {status.last_sync
          ? i18n["settings.geo.lastSync"].replace("{time}", formatTime(status.last_sync))
          : i18n["settings.geo.neverSynced"]}
      </p>
      <p className="text-sm">
        {i18n["settings.geo.counts"]
          .replace("{areaCodes}", String(status.area_codes ?? 0))
          .replace("{plzOrte}", String(status.plz_orte ?? 0))}
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="min-w-full bg-moon-900 text-sm">
          <thead>
            <tr>
              <th className="p-2 text-left">{i18n["settings.geo.sources"]}</th>
              <th className="p-2 text-left">{i18n["settings.geo.source.fingerprint"]}</th>
              <th className="p-2 text-left">{i18n["settings.geo.source.lastModified"]}</th>
            </tr>
          </thead>
          <tbody>
            {(status.sources || []).map((src) => (
              <tr key={src.key} className="border-b border-moon-700">
                <td className="p-2">
                  {src.name}
                  <div className="text-xs text-moon-200">{src.license}</div>
                </td>
                <td className="p-2 font-mono text-xs">
                  {shortFingerprint(src.fingerprint)}
                  {src.changed_at && (
                    <div className="text-amber-300">
                      {i18n["settings.geo.source.changedAt"].replace(
                        "{time}",
                        formatTime(src.changed_at)
                      )}
                    </div>
                  )}
                </td>
                <td className="p-2 text-xs">{src.last_modified ? formatTime(src.last_modified) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3">
        <button
          id="geo-sync-button"
          type="button"
          onClick={handleSync}
          disabled={syncing}
          className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
        >
          {syncing ? i18n["settings.geo.sync.running"] : i18n["settings.geo.sync.button"]}
        </button>
      </div>
      {error && <p className="mt-3 text-red-400">{error}</p>}
      {message && <p className="mt-3 text-green-400">{message}</p>}
      <p className="mt-3 text-xs text-moon-200">{i18n["settings.geo.attribution"]}</p>
    </div>
  );
}
