import React, { useCallback, useEffect, useState } from "react";
import { fetchAuditLog } from "../services/api.ts";
import i18n from "../i18n/de.json";
import EmptyState from "./EmptyState.jsx";

const PAGE_SIZE = 50;

const EMPTY_FILTERS = { entity: "", action: "", user: "", from: "", to: "" };

export default function AuditLog() {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [applied, setApplied] = useState(EMPTY_FILTERS);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async (activeFilters, pageOffset) => {
    try {
      const res = await fetchAuditLog({
        entity: activeFilters.entity || undefined,
        action: activeFilters.action || undefined,
        user: activeFilters.user || undefined,
        from: activeFilters.from || undefined,
        to: activeFilters.to || undefined,
        limit: PAGE_SIZE,
        offset: pageOffset,
      });
      setData(res);
      setError("");
    } catch (e) {
      setError(e.response?.data?.detail || i18n["audit.error"]);
    }
  }, []);

  useEffect(() => {
    load(applied, offset);
  }, [applied, offset, load]);

  const setField = (key, value) => setFilters((f) => ({ ...f, [key]: value }));

  const handleFilter = (e) => {
    e.preventDefault();
    setOffset(0);
    setApplied({ ...filters });
  };

  const handleReset = () => {
    setFilters(EMPTY_FILTERS);
    setOffset(0);
    setApplied(EMPTY_FILTERS);
  };

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(Math.floor(offset / PAGE_SIZE) + 1, pages);
  const pageInfo = i18n["audit.pageInfo"]
    .replace("{{page}}", String(currentPage))
    .replace("{{pages}}", String(pages))
    .replace("{{total}}", String(total));

  const formatTs = (ts) => {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString("de-DE");
  };

  const inputClass =
    "border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white";

  return (
    <div className="p-6 w-full max-w-6xl">
      <h2 className="text-2xl font-bold mb-1">{i18n["audit.title"]}</h2>
      <p className="mb-4 text-sm text-moon-200">{i18n["audit.intro"]}</p>

      {/* Filterleiste */}
      <form
        id="audit-filter-form"
        onSubmit={handleFilter}
        className="bg-moon-800 p-4 rounded mb-4"
      >
        <div className="grid gap-3 md:grid-cols-5">
          <label className="block">
            <span className="block mb-1">{i18n["audit.filter.entity"]}</span>
            <input
              id="audit-filter-entity"
              type="text"
              value={filters.entity}
              onChange={(e) => setField("entity", e.target.value)}
              className={`w-full ${inputClass}`}
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["audit.filter.action"]}</span>
            <input
              id="audit-filter-action"
              type="text"
              value={filters.action}
              onChange={(e) => setField("action", e.target.value)}
              className={`w-full ${inputClass}`}
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["audit.filter.user"]}</span>
            <input
              id="audit-filter-user"
              type="text"
              value={filters.user}
              onChange={(e) => setField("user", e.target.value)}
              className={`w-full ${inputClass}`}
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["audit.filter.from"]}</span>
            <input
              id="audit-filter-from"
              type="date"
              value={filters.from}
              onChange={(e) => setField("from", e.target.value)}
              className={`w-full ${inputClass}`}
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["audit.filter.to"]}</span>
            <input
              id="audit-filter-to"
              type="date"
              value={filters.to}
              onChange={(e) => setField("to", e.target.value)}
              className={`w-full ${inputClass}`}
            />
          </label>
        </div>
        <div className="mt-3 flex gap-2">
          <button
            id="audit-filter-button"
            type="submit"
            className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
          >
            {i18n["audit.filter.button"]}
          </button>
          <button
            id="audit-reset-button"
            type="button"
            onClick={handleReset}
            className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
          >
            {i18n["audit.reset"]}
          </button>
        </div>
      </form>

      {error && <p className="mb-3 text-red-400">{error}</p>}

      {data && data.items.length === 0 && (
        <EmptyState id="audit-empty" icon="📜" text={i18n["audit.empty"]} />
      )}

      {data && data.items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full bg-moon-800 text-white text-sm">
            <thead>
              <tr>
                <th className="p-2 text-left">{i18n["audit.column.time"]}</th>
                <th className="p-2 text-left">{i18n["audit.column.user"]}</th>
                <th className="p-2 text-left">{i18n["audit.column.action"]}</th>
                <th className="p-2 text-left">{i18n["audit.column.entity"]}</th>
                <th className="p-2 text-left">{i18n["audit.column.entityId"]}</th>
                <th className="p-2 text-left">{i18n["audit.column.ip"]}</th>
                <th className="p-2 text-left">{i18n["audit.column.detail"]}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.id} className="border-b border-moon-700 align-top">
                  <td className="p-2 whitespace-nowrap">{formatTs(item.ts)}</td>
                  <td className="p-2 whitespace-nowrap">{item.username || "-"}</td>
                  <td className="p-2 whitespace-nowrap">{item.action}</td>
                  <td className="p-2 whitespace-nowrap">{item.entity || "-"}</td>
                  <td className="p-2">{item.entity_id ?? "-"}</td>
                  <td className="p-2 whitespace-nowrap">{item.ip || "-"}</td>
                  <td className="p-2 font-mono text-xs">
                    {item.detail ? JSON.stringify(item.detail) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      <div className="mt-4 flex items-center gap-3">
        <button
          id="audit-prev"
          type="button"
          disabled={offset === 0}
          onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
          className="bg-moon-600 hover:bg-moon-500 disabled:opacity-40 disabled:cursor-not-allowed text-white py-1 px-3 rounded"
        >
          {i18n["audit.prev"]}
        </button>
        <button
          id="audit-next"
          type="button"
          disabled={offset + PAGE_SIZE >= total}
          onClick={() => setOffset((o) => o + PAGE_SIZE)}
          className="bg-moon-600 hover:bg-moon-500 disabled:opacity-40 disabled:cursor-not-allowed text-white py-1 px-3 rounded"
        >
          {i18n["audit.next"]}
        </button>
        <span id="audit-total" className="text-sm text-moon-200">
          {pageInfo}
        </span>
      </div>
    </div>
  );
}
