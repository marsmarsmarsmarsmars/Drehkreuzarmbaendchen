import React, { useEffect, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import {
  fetchStatsSummary,
  fetchStatsSeries,
  fetchStatsAvailability,
  fetchStatsTop,
  fetchStatsGroups,
  fetchStatsCsv,
  fetchStatsPdf,
} from "../services/api.ts";
import i18n from "../i18n/de.json";

const TILE_KEYS = [
  ["issued_today", "stats.tile.issuedToday"],
  ["issued_month", "stats.tile.issuedMonth"],
  ["currently_out", "stats.tile.currentlyOut"],
  ["available", "stats.tile.available"],
  ["lost", "stats.tile.lost"],
  ["total", "stats.tile.total"],
];

function Tile({ value }) {
  return (
    <div className="bg-moon-800 text-white rounded p-4 text-center">
      <div className="text-3xl font-bold">{value}</div>
    </div>
  );
}

export default function Stats() {
  const [summary, setSummary] = useState(null);
  const [series, setSeries] = useState(null);
  const [availability, setAvailability] = useState(null);
  const [top, setTop] = useState(null);
  const [groups, setGroups] = useState(null);
  const [granularity, setGranularity] = useState("day");
  const [error, setError] = useState("");

  const load = async (gran) => {
    try {
      const [s, ser, av, tp, gr] = await Promise.all([
        fetchStatsSummary(),
        fetchStatsSeries(gran, 30),
        fetchStatsAvailability(7),
        fetchStatsTop("persons", 30),
        fetchStatsGroups(30),
      ]);
      setSummary(s);
      setSeries(ser);
      setAvailability(av);
      setTop(tp);
      setGroups(gr);
      setError("");
    } catch (e) {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  };

  useEffect(() => {
    load(granularity);
  }, [granularity]);

  const download = async (fn, filename, fallbackType) => {
    try {
      const blob = await fn();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e.response?.data?.detail || i18n["error.generic"]);
    }
  };

  const seriesData = series
    ? series.labels.map((label, i) => ({
        label,
        [i18n["stats.series.issued"]]: series.issued[i],
        [i18n["stats.series.returned"]]: series.returned[i],
      }))
    : [];

  const availabilityData = availability
    ? availability.labels.map((label, i) => ({
        label,
        [i18n["stats.availability.available"]]: availability.available[i],
      }))
    : [];

  const topData = top
    ? top.items.map((item) => ({
        name: item.name,
        [i18n["stats.top.uses"]]: item.nutzungen,
      }))
    : [];

  return (
    <div className="w-full">
      <h1 className="text-2xl font-bold mb-4">{i18n["stats.title"]}</h1>
      {error && <p className="mb-3 text-red-400">{error}</p>}

      {/* Kennzahlen-Kacheln (Punkt 25) */}
      <div id="stats-tiles" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
        {summary
          ? TILE_KEYS.map(([key, labelKey]) => (
              <div key={key}>
                <Tile value={summary[key]} />
                <p className="text-xs text-moon-200 text-center mt-1">{i18n[labelKey]}</p>
              </div>
            ))
          : Array.from({ length: 6 }).map((_, i) => <Tile key={i} value="…" />)}
      </div>

      {/* Verlaufs-Diagramm (Punkt 26) */}
      <section className="mb-6">
        <div className="flex items-center gap-2 mb-2">
          <h2 className="text-lg font-semibold">{i18n["stats.series.title"]}</h2>
          <select
            id="stats-granularity"
            value={granularity}
            onChange={(e) => setGranularity(e.target.value)}
            className="bg-moon-900 text-white border border-moon-600 rounded px-2 py-1 text-sm"
          >
            <option value="day">{i18n["stats.granularity.day"]}</option>
            <option value="week">{i18n["stats.granularity.week"]}</option>
            <option value="month">{i18n["stats.granularity.month"]}</option>
          </select>
        </div>
        <div className="bg-moon-800 rounded p-2" style={{ height: 260 }}>
          {series && (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={seriesData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey={i18n["stats.series.issued"]} fill="#38bdf8" />
                <Bar dataKey={i18n["stats.series.returned"]} fill="#4ade80" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      {/* Verfügbarkeitskurve (Punkt 27) */}
      <section className="mb-6">
        <h2 className="text-lg font-semibold mb-2">{i18n["stats.availability.title"]}</h2>
        <div className="bg-moon-800 rounded p-2" style={{ height: 200 }}>
          {availability && (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={availabilityData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Line type="monotone" dataKey={i18n["stats.availability.available"]} stroke="#facc15" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      {/* Top-Listen (Punkt 29) */}
      <section className="mb-6">
        <h2 className="text-lg font-semibold mb-2">{i18n["stats.top.title"]}</h2>
        <div className="bg-moon-800 rounded p-2" style={{ height: 240 }}>
          {top && (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topData} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={140} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey={i18n["stats.top.uses"]} fill="#a78bfa" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      {/* Trainingsgruppen (Punkt 30) */}
      <section className="mb-6">
        <h2 className="text-lg font-semibold mb-2">{i18n["stats.groups.title"]}</h2>
        <table id="stats-groups-table" className="w-full text-sm bg-moon-800 rounded overflow-hidden">
          <thead>
            <tr className="text-left">
              <th className="p-2">{i18n["stats.groups.name"]}</th>
              <th className="p-2">{i18n["stats.groups.members"]}</th>
              <th className="p-2">{i18n["stats.groups.issued"]}</th>
            </tr>
          </thead>
          <tbody>
            {(groups || []).map((g) => (
              <tr key={g.gruppe} className="border-t border-moon-700">
                <td className="p-2">{g.gruppe}</td>
                <td className="p-2">{g.mitglieder}</td>
                <td className="p-2">{g.ausgaben_zeitraum}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Export (Punkt 32) */}
      <div className="flex gap-2">
        <button
          id="stats-export-csv"
          onClick={() => download(fetchStatsCsv, "statistik.csv")}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {i18n["stats.export.csv"]}
        </button>
        <button
          id="stats-export-pdf"
          onClick={() => download(fetchStatsPdf, "statistik.pdf")}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {i18n["stats.export.pdf"]}
        </button>
      </div>
    </div>
  );
}