import React, { useEffect, useState, useCallback } from "react";
import { fetchBands, exportData } from "../services/api.ts";
import BandTable from "./BandTable.jsx";
import i18n from "../i18n/de.json";

export default function Dashboard() {
  const [bands, setBands] = useState([]);
  const [error, setError] = useState("");
  const [lastExport, setLastExport] = useState(null);

  const loadBands = useCallback(async () => {
    try {
      setBands(await fetchBands());
      setError("");
    } catch (e) {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  }, []);

  useEffect(() => {
    loadBands();
  }, [loadBands]);

  const handleExport = async (format) => {
    try {
      const data = await exportData(format);
      const blob =
        data instanceof Blob
          ? data
          : new Blob(
              [typeof data === "string" ? data : JSON.stringify(data, null, 2)],
              { type: format === "csv" ? "text/csv" : "application/json" }
            );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "csv" ? "armbaendchen.csv" : "armbaendchen.json";
      a.click();
      URL.revokeObjectURL(url);
      setLastExport(new Date().toLocaleString("de-DE"));
      setError("");
    } catch (e) {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  };

  return (
    <div className="w-full">
      <h1 className="text-2xl font-bold mb-4">{i18n["dashboard.title"]}</h1>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          onClick={() => handleExport("json")}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {i18n["dashboard.export"]}
        </button>
        <button
          onClick={() => handleExport("csv")}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {i18n["dashboard.exportCsv"]}
        </button>
        {lastExport && (
          <span className="text-sm">{i18n["dashboard.lastExport"].replace("{{time}}", lastExport)}</span>
        )}
      </div>
      {error && <p className="mb-3 text-red-400">{error}</p>}
      {bands.length === 0 ? (
        <p className="mb-3">{i18n["dashboard.empty"]}</p>
      ) : (
        <BandTable bands={bands} onChanged={loadBands} />
      )}
    </div>
  );
}
