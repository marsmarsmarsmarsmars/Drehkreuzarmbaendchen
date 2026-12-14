import React, { useEffect, useState } from "react";
import {
  fetchRanges,
  createRange,
  updateRange,
  deleteRange,
  createBandsForRange,
} from "../services/api.ts";
import i18n from "../i18n/de.json";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseEntryTimes(text) {
  return String(text || "")
    .split(/[\s,;/]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

const EMPTY_FORM = {
  name: "",
  range_start: "",
  range_end: "",
  valid_until: "",
  color: "",
  entryTimes: "",
  note: "",
};

export default function Settings() {
  const [ranges, setRanges] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editId, setEditId] = useState(null);

  const load = async () => {
    try {
      setRanges(await fetchRanges());
    } catch (e) {
      setError(e.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const setField = (field, value) => setForm((f) => ({ ...f, [field]: value }));

  const validate = () => {
    const start = Number(form.range_start);
    const end = Number(form.range_end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) {
      return i18n["settings.ranges.rangeError"];
    }
    if (form.color && !COLOR_RE.test(form.color.trim())) {
      return i18n["settings.ranges.colorError"];
    }
    const times = parseEntryTimes(form.entryTimes);
    if (times.length > 0 && times.some((t) => !TIME_RE.test(t))) {
      return i18n["settings.ranges.entryTimesError"];
    }
    return "";
  };

  const buildFields = () => ({
    name: form.name.trim() || undefined,
    range_start: Number(form.range_start),
    range_end: Number(form.range_end),
    valid_until: form.valid_until || undefined,
    color: form.color.trim() || undefined,
    entry_times: parseEntryTimes(form.entryTimes),
    note: form.note.trim() || undefined,
  });

  const afterBandsCreated = (res, from, to) => {
    const msg = i18n["settings.ranges.bandsCreated"]
      .replace("{count}", String(res.created))
      .replace("{from}", String(from))
      .replace("{to}", String(to));
    setMessage(msg);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      const range = await createRange(buildFields());
      const res = await createBandsForRange(range.id);
      afterBandsCreated(res, range.range_start, range.range_end);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const startEdit = (range) => {
    setEditId(range.id);
    setForm({
      name: range.name || "",
      range_start: String(range.range_start),
      range_end: String(range.range_end),
      valid_until: range.valid_until || "",
      color: range.color || "",
      entryTimes: (range.entry_times || []).join(", "),
      note: range.note || "",
    });
    setError("");
    setMessage("");
  };

  const handleEdit = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      await updateRange(editId, buildFields());
      setMessage(i18n["settings.ranges.saved"]);
      setEditId(null);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const handleDelete = async (range) => {
    const label = range.name || `${range.range_start}–${range.range_end}`;
    const confirmText = i18n["settings.ranges.deleteConfirm"]
      .replace("{range}", label)
      .replace("{from}", String(range.range_start))
      .replace("{to}", String(range.range_end));
    if (!window.confirm(confirmText)) return;
    try {
      await deleteRange(range.id);
      setMessage(i18n["settings.ranges.deleted"]);
      setError("");
      if (editId === range.id) {
        setEditId(null);
        setForm(EMPTY_FORM);
      }
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  const handleCreateBands = async (range) => {
    setError("");
    try {
      const res = await createBandsForRange(range.id);
      afterBandsCreated(res, range.range_start, range.range_end);
      await load();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["settings.ranges.error"]);
    }
  };

  return (
    <div className="p-6 w-full max-w-5xl">
      <h2 className="text-2xl font-bold mb-4">{i18n["settings.title"]}</h2>
      <h3 className="text-xl font-semibold mb-3">{i18n["settings.ranges"]}</h3>

      <form
        onSubmit={editId ? handleEdit : handleCreate}
        className="bg-moon-800 p-4 rounded mb-4"
      >
        <p className="font-semibold mb-3">
          {editId
            ? i18n["settings.ranges.editTitle"].replace("{name}", form.name || `#${editId}`)
            : i18n["settings.ranges.add"]}
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="block mb-1">{i18n["settings.ranges.start"]}</span>
            <input
              id="range-start"
              type="number"
              required
              value={form.range_start}
              onChange={(e) => setField("range_start", e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["settings.ranges.end"]}</span>
            <input
              id="range-end"
              type="number"
              required
              value={form.range_end}
              onChange={(e) => setField("range_end", e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["settings.ranges.name"]}</span>
            <input
              id="range-name"
              type="text"
              value={form.name}
              onChange={(e) => setField("name", e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["settings.ranges.color"]}</span>
            <input
              id="range-color"
              type="text"
              value={form.color}
              onChange={(e) => setField("color", e.target.value)}
              placeholder="#e01e37"
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["settings.ranges.validUntil"]}</span>
            <input
              id="range-valid-until"
              type="date"
              value={form.valid_until}
              onChange={(e) => setField("valid_until", e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
          </label>
          <label className="block">
            <span className="block mb-1">{i18n["settings.ranges.entryTimes"]}</span>
            <input
              id="range-entry-times"
              type="text"
              value={form.entryTimes}
              onChange={(e) => setField("entryTimes", e.target.value)}
              placeholder="09:00, 18:30"
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
            <span className="block mt-1 text-xs text-moon-200">
              {i18n["settings.ranges.entryTimesHint"]}
            </span>
          </label>
          <label className="block md:col-span-2">
            <span className="block mb-1">{i18n["settings.ranges.note"]}</span>
            <input
              id="range-note"
              type="text"
              value={form.note}
              onChange={(e) => setField("note", e.target.value)}
              className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
            />
          </label>
        </div>
        <div className="mt-3 flex gap-2">
          <button
            id={editId ? "range-edit-button" : "range-create-button"}
            type="submit"
            className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
          >
            {editId ? i18n["button.save"] : i18n["settings.ranges.button"]}
          </button>
          {editId && (
            <button
              type="button"
              onClick={() => {
                setEditId(null);
                setForm(EMPTY_FORM);
                setError("");
              }}
              className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
            >
              {i18n["button.cancel"]}
            </button>
          )}
        </div>
        {error && <p className="mt-3 text-red-400">{error}</p>}
        {message && <p className="mt-3 text-green-400">{message}</p>}
      </form>

      {ranges.length === 0 ? (
        <p>{i18n["settings.ranges.empty"]}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full bg-moon-800 text-white">
            <thead>
              <tr>
                <th className="p-2 text-left">{i18n["settings.ranges.column.id"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.name"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.start"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.end"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.color"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.entryTimes"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.validUntil"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.note"]}</th>
                <th className="p-2 text-left">{i18n["settings.ranges.column.actions"]}</th>
              </tr>
            </thead>
            <tbody>
              {ranges.map((r) => (
                <tr key={r.id} className="border-b border-moon-700">
                  <td className="p-2">{r.id}</td>
                  <td className="p-2">{r.name || "-"}</td>
                  <td className="p-2">{r.range_start}</td>
                  <td className="p-2">{r.range_end}</td>
                  <td className="p-2">
                    {r.color ? (
                      <span className="inline-flex items-center gap-1">
                        <span
                          className="inline-block w-3 h-3 rounded"
                          style={{ backgroundColor: r.color }}
                        />
                        <span>{r.color}</span>
                      </span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="p-2">{(r.entry_times || []).join(", ") || "-"}</td>
                  <td className="p-2">{r.valid_until || "-"}</td>
                  <td className="p-2">{r.note || "-"}</td>
                  <td className="p-2 whitespace-nowrap space-x-2">
                    <button
                      onClick={() => startEdit(r)}
                      className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
                    >
                      {i18n["settings.ranges.edit"]}
                    </button>
                    <button
                      onClick={() => handleDelete(r)}
                      className="bg-moon-300 hover:bg-moon-200 text-black py-1 px-2 rounded"
                    >
                      {i18n["settings.ranges.delete"]}
                    </button>
                    <button
                      onClick={() => handleCreateBands(r)}
                      className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
                    >
                      {i18n["settings.ranges.createBands"]}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
