import React, { useEffect, useState, useCallback } from "react";
import { fetchBands, exportData, fetchReport, fetchHealthz, fetchStatsSummary } from "../services/api.ts";
import BandTable from "./BandTable.jsx";
import i18n from "../i18n/de.json";

export default function Dashboard() {
  const [bands, setBands] = useState([]);
  const [error, setError] = useState("");
  const [lastExport, setLastExport] = useState(null);
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState(false);
  const [summary, setSummary] = useState(null);

  const loadSummary = useCallback(async () => {
    try {
      setSummary(await fetchStatsSummary());
    } catch {
      // Statistik ist nicht kritisch für das Dashboard
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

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

  // Serverstatus (DB, Scheduler, letzter Export, Version) – alle 60 s aktualisieren
  const loadHealth = useCallback(async () => {
    try {
      setHealth(await fetchHealthz());
      setHealthError(false);
    } catch {
      // Health-Check ist nicht kritisch – nur Anzeige
      setHealthError(true);
    }
  }, []);

  useEffect(() => {
    loadHealth();
    const timer = setInterval(loadHealth, 60000);
    return () => clearInterval(timer);
  }, [loadHealth]);

  const handleExport = async (format) => {
    try {
      const data = await exportData(format);
      const blob =
        data instanceof Blob
          ? data
          : new Blob(
              [typeof data === "string" ? data : JSON.stringify(data, null, 2)],
              { type: format === "csv" ? "text/csv" : format === "xlsx"
                  ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  : "application/json" }
            );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        format === "csv" ? "armbaendchen.csv"
        : format === "xlsx" ? "export.xlsx"
        : "armbaendchen.json";
      a.click();
      URL.revokeObjectURL(url);
      setLastExport(new Date().toLocaleString("de-DE"));
      setError("");
    } catch (e) {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  };

  // PDF-Bericht herunterladen (Punkt 18, Admin)
  const handleReport = async (kind) => {
    try {
      const blob = await fetchReport(kind);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = kind === "daily" ? "tagesbericht.pdf" : "wochenbericht.pdf";
      a.click();
      URL.revokeObjectURL(url);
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
        <button
          id="export-xlsx-button"
          onClick={() => handleExport("xlsx")}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {i18n["dashboard.exportXlsx"]}
        </button>
        <button
          id="report-daily-button"
          onClick={() => handleReport("daily")}
          className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
        >
          {i18n["dashboard.reportDaily"]}
        </button>
        <button
          id="report-weekly-button"
          onClick={() => handleReport("weekly")}
          className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
        >
          {i18n["dashboard.reportWeekly"]}
        </button>
        {lastExport && (
          <span className="text-sm">{i18n["dashboard.lastExport"].replace("{{time}}", lastExport)}</span>
        )}
      </div>
      {error && <p className="mb-3 text-red-400">{error}</p>}
      {/* Kennzahlen-Kacheln (Punkt 25) – nur für Rollen mit Statistikzugriff */}
      {summary && (
        <div id="dashboard-summary-tiles" className="mb-4 grid grid-cols-3 md:grid-cols-6 gap-2 text-center">
          {[
            ["dashboard.tile.issuedToday", summary.issued_today],
            ["dashboard.tile.issuedMonth", summary.issued_month],
            ["dashboard.tile.currentlyOut", summary.currently_out],
            ["dashboard.tile.available", summary.available],
            ["dashboard.tile.lost", summary.lost],
            ["dashboard.tile.total", summary.total],
          ].map(([key, value]) => (
            <div key={key} className="bg-moon-800 rounded p-2">
              <div className="text-xl font-bold text-white">{value}</div>
              <div className="text-xs text-moon-200">{i18n[key]}</div>
            </div>
          ))}
        </div>
      )}
      {bands.length === 0 ? (
        <p className="mb-3">{i18n["dashboard.empty"]}</p>
      ) : (
        <BandTable bands={bands} onChanged={loadBands} />
      )}

      {/* Serverstatus-Footer (Punkt 49) */}
      <footer
        id="dashboard-health"
        className="mt-6 border-t border-moon-700 pt-3 text-sm text-moon-200"
      >
        {healthError ? (
          <span>{i18n["health.unavailable"]}</span>
        ) : health ? (
          <span className="inline-flex flex-wrap gap-x-4 gap-y-1">
            <span>
              {i18n["health.db"]}:{" "}
              {health.db === "ok"
                ? i18n["health.db.ok"]
                : i18n["health.db.error"]}
            </span>
            <span>
              {i18n["health.scheduler"]}:{" "}
              {health.scheduler === "running"
                ? i18n["health.scheduler.running"]
                : i18n["health.scheduler.stopped"]}
            </span>
            <span>
              {i18n["health.lastExport"]}:{" "}
              {health.last_export
                ? new Date(health.last_export).toLocaleString("de-DE")
                : i18n["health.lastExport.none"]}
            </span>
            <span>
              {i18n["health.lastBackup"]}:{" "}
              {health.last_backup
                ? new Date(health.last_backup).toLocaleString("de-DE")
                : i18n["health.lastBackup.none"]}
            </span>
            <span>
              {i18n["health.lastNextcloudUpload"]}:{" "}
              {health.last_nextcloud_upload
                ? new Date(health.last_nextcloud_upload).toLocaleString("de-DE")
                : i18n["health.lastNextcloudUpload.none"]}
            </span>
            <span>
              {i18n["health.version"]}: {health.version}
            </span>
          </span>
        ) : null}
      </footer>
    </div>
  );
}
