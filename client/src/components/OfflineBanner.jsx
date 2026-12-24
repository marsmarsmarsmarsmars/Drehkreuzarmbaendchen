import React, { useEffect, useState } from "react";
import i18n from "../i18n/de.json";
import { useQueueStatus, listEntries, removeEntry } from "../services/offlineQueue.js";

/**
 * Offline-Banner (Runde 7, Punkt 35).
 *
 * Zeigt an, wenn die App offline ist und Schreib-Operationen in der
 * Warteschlange liegen („Offline – N Änderungen in Warteschlange") bzw.
 * wenn nach Wieder Online noch Sync-Einträge ausstehen. Konflikte
 * (Server-Stand gewinnt, z. B. Bändchen inzwischen zurückgegeben) werden
 * gelistet und können einzeln verworfen werden.
 */
export default function OfflineBanner() {
  const { online, pending, conflicts } = useQueueStatus();
  const [showConflicts, setShowConflicts] = useState(false);
  const [conflictEntries, setConflictEntries] = useState([]);

  // Konflikte neu laden, wenn sich die Anzahl ändert.
  useEffect(() => {
    listEntries()
      .then((entries) => setConflictEntries(entries.filter((e) => e.status === "conflict")))
      .catch(() => {});
  }, [conflicts]);

  if (online && pending === 0 && conflicts === 0) return null;

  // Meldungstext: offline immer zeigen; online nur wenn noch Sync aussteht.
  const message = !online
    ? i18n["offline.banner.offline"].replace("{count}", String(pending))
    : pending > 0
      ? i18n["offline.banner.syncing"].replace("{count}", String(pending))
      : null;

  const discard = async (id) => {
    await removeEntry(id);
    setConflictEntries((list) => list.filter((e) => e.id !== id));
  };

  return (
    <div
      id="offline-banner"
      className="mb-3 rounded border border-amber-500 bg-amber-950/80 text-amber-100 px-3 py-2 text-sm"
      data-testid="offline-banner"
    >
      <div className="flex items-center gap-2 flex-wrap">
        {message && <span>{message}</span>}
        {conflicts > 0 && (
          <button
            id="offline-conflicts-toggle"
            type="button"
            className="underline decoration-dotted hover:text-white"
            onClick={() => setShowConflicts((v) => !v)}
          >
            {i18n["offline.conflicts.title"]} ({conflicts})
          </button>
        )}
      </div>
      {showConflicts && (
        <ul className="mt-2 space-y-1">
          {conflictEntries.length === 0 && <li>{i18n["offline.conflicts.empty"]}</li>}
          {conflictEntries.map((e) => (
            <li key={e.id} className="flex items-center gap-2 text-xs">
              <span className="font-mono">{e.method} {e.url}</span>
              <span className="text-red-300 truncate">{e.error}</span>
              <button
                type="button"
                className="underline hover:text-white"
                onClick={() => discard(e.id)}
              >
                {i18n["offline.conflicts.discard"]}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
