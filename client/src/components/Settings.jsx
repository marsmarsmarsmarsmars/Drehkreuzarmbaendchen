import React, { useEffect, useState } from "react";
import { fetchRanges, createRange, fetchBands } from "../services/api.ts";
import i18n from "../i18n/de.json";

function formatTs(ts) {
  if (!ts) return "-";
  return new Date(ts).toLocaleString("de-DE");
}

export default function Settings() {
  const [ranges, setRanges] = useState([]);
  const [bands, setBands] = useState([]);
  const [rangeStart, setRangeStart] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [r, b] = await Promise.all([fetchRanges(), fetchBands()]);
      setRanges(r);
      setBands(b);
    } catch (e) {
      setError(e.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreateRange = async (e) => {
    e.preventDefault();
    setError("");
    const start = parseInt(rangeStart, 10);
    const end = parseInt(rangeEnd, 10);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
      setError(`${i18n["settings.ranges.start"]} > ${i18n["settings.ranges.end"]}`);
      return;
    }
    setBusy(true);
    try {
      await createRange(start, end, true);
      setRangeStart("");
      setRangeEnd("");
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4">
      <h2 className="text-2xl font-bold mb-4">{i18n["settings.title"]}</h2>

      <section className="mb-8">
        <h3 className="text-xl font-semibold mb-2">{i18n["settings.ranges"]}</h3>
        {error && <div id="settings-error" className="text-red-600 mb-2">{error}</div>}

        <form onSubmit={handleCreateRange} className="flex flex-wrap items-end gap-2 mb-4">
          <div>
            <label className="block text-sm" htmlFor="range-start">{i18n["settings.ranges.start"]}</label>
            <input
              id="range-start"
              type="number"
              className="w-32 p-2 rounded bg-moon-700 text-white"
              value={rangeStart}
              onChange={(e) => setRangeStart(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-sm" htmlFor="range-end">{i18n["settings.ranges.end"]}</label>
            <input
              id="range-end"
              type="number"
              className="w-32 p-2 rounded bg-moon-700 text-white"
              value={rangeEnd}
              onChange={(e) => setRangeEnd(e.target.value)}
              required
            />
          </div>
          <button type="submit" id="range-create-button" disabled={busy} className="bg-blue-500 text-white px-4 py-2 rounded">
            {busy ? "…" : i18n["settings.ranges.button"]}
          </button>
        </form>

        <table className="w-full table-auto border-collapse">
          <thead className="bg-moon-700 text-white">
            <tr>
              <th className="p-2 border">{i18n["settings.ranges.column.id"]}</th>
              <th className="p-2 border">{i18n["settings.ranges.column.start"]}</th>
              <th className="p-2 border">{i18n["settings.ranges.column.end"]}</th>
            </tr>
          </thead>
          <tbody>
            {ranges.length === 0 && (
              <tr><td colSpan={3} className="p-2">{i18n["settings.ranges.empty"]}</td></tr>
            )}
            {ranges.map((r) => (
              <tr key={r.id} className="border-b">
                <td className="p-2 border">{r.id}</td>
                <td className="p-2 border">{r.range_start}</td>
                <td className="p-2 border">{r.range_end}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h3 className="text-xl font-semibold mb-2">{i18n["bands.title"]} ({bands.length})</h3>
        <table className="w-full table-auto border-collapse">
          <thead className="bg-moon-700 text-white">
            <tr>
              <th className="p-2 border">{i18n["bands.column.number"]}</th>
              <th className="p-2 border">{i18n["bands.column.status"]}</th>
              <th className="p-2 border">{i18n["bands.column.issueDate"]}</th>
              <th className="p-2 border">{i18n["bands.column.returnDate"]}</th>
            </tr>
          </thead>
          <tbody>
            {bands.length === 0 && (
              <tr><td colSpan={4} className="p-2">{i18n["empty.none"]}</td></tr>
            )}
            {bands.slice(0, 50).map((b) => (
              <tr key={b.id} className="border-b">
                <td className="p-2 border">{b.number}</td>
                <td className="p-2 border">{b.issued ? i18n["dashboard.status.issued"] : i18n["dashboard.status.available"]}</td>
                <td className="p-2 border">{formatTs(b.issued_date)}</td>
                <td className="p-2 border">{formatTs(b.returned_date)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
