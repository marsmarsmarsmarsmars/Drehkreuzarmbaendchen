import React, { useEffect, useState, useCallback } from "react";
import { fetchBands } from "../services/api.ts";
import BandTable from "./BandTable.jsx";
import i18n from "../i18n/de.json";
import EmptyState from "./EmptyState.jsx";

export default function Bands() {
  const [bands, setBands] = useState([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setBands(await fetchBands());
      setError("");
    } catch (e) {
      setError(e.response?.data?.detail || i18n["bands.loadError"]);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="w-full">
      <h2 className="text-2xl font-bold mb-4">{i18n["bands.title"]}</h2>
      {error && <p className="mb-3 text-red-400">{error}</p>}
      {bands.length === 0 && (
        <EmptyState
          icon="🎟️"
          text={i18n["empty.bands"]}
          ctaLabel={i18n["empty.bands.cta"]}
          ctaTo="/settings"
        />
      )}
      {bands.length > 0 && <BandTable bands={bands} onChanged={load} />}
    </div>
  );
}
