import React, { useEffect, useState } from "react";
import { fetchLive } from "../services/api.ts";
import i18n from "../i18n/de.json";

/**
 * Live-Anzeigemodus für TV/Wand (Runde 5, Punkt 31).
 * Vollbild, Auto-Refresh alle 30 s, große Kacheln + Ereignis-Ticker.
 * Daten come from the public, PIN-freien Endpunkt GET /api/live (nur
 * unempfindliche Zählwerte, keine E-Mail-Adressen/Personendetails).
 */
export default function Live() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const live = await fetchLive();
        if (alive) {
          setData(live);
          setError(false);
        }
      } catch {
        if (alive) setError(true);
      }
    };
    load();
    const timer = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const tiles = data
    ? [
        [i18n["live.tile.available"], data.summary.available],
        [i18n["live.tile.out"], data.summary.currently_out],
        [i18n["live.tile.issuedToday"], data.summary.issued_today],
        [i18n["live.tile.lost"], data.summary.lost],
      ]
    : [];

  return (
    <div className="min-h-screen bg-moon-900 text-white p-6 flex flex-col" id="live-view">
      <h1 className="text-3xl font-bold mb-6 text-center">{i18n["live.title"]}</h1>
      {error && <p className="text-red-400 text-center mb-4">{i18n["health.unavailable"]}</p>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {tiles.map(([label, value]) => (
          <div key={label} className="bg-moon-800 rounded-lg p-6 text-center">
            <div className="text-6xl font-bold mb-2">{value}</div>
            <div className="text-xl text-moon-200">{label}</div>
          </div>
        ))}
      </div>
      <div className="bg-moon-800 rounded-lg p-4 flex-1 overflow-auto">
        <h2 className="text-xl font-semibold mb-3">{i18n["live.ticker"]}</h2>
        <ul className="space-y-1 text-lg">
          {(data?.events || []).map((e, i) => (
            <li key={i} className="border-b border-moon-700 py-1">
              <span className="text-moon-200 mr-3">{e.zeit}</span>
              {e.aktion}
              {e.band != null && <span className="text-moon-200"> · #{e.band}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}