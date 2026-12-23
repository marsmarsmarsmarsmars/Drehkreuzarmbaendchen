import React, { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function PeopleImport() {
  const navigate = useNavigate();
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [saving, setSaving] = useState(false);
  // Import-Vorschau (Runde 4, Punkt 23): Preview wird vor dem echten Import angezeigt
  const [preview, setPreview] = useState(null);

  const uploadFile = async (dryRun) => {
    const fd = new FormData();
    fd.append("file", file);
    const resp = await api.post("/persons/import", fd, {
      params: dryRun ? { dry_run: true } : undefined,
      headers: { "Content-Type": "multipart/form-data" },
    });
    return resp.data;
  };

  // Vorschau: prüft die Datei, ohne etwas zu speichern (Punkt 23)
  const handlePreview = async () => {
    setError("");
    setResult("");
    if (!file) {
      setError(i18n["people.import.fileRequired"]);
      return;
    }
    setSaving(true);
    try {
      const data = await uploadFile(true);
      setPreview(data);
    } catch (err) {
      setPreview(null);
      if (err.response?.status === 403) {
        setError(i18n["error.notAdmin"]);
      } else {
        setError(err.response?.data?.detail || i18n["people.import.error"]);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError("");
    setResult("");
    if (!file) {
      setError(i18n["people.import.fileRequired"]);
      return;
    }
    setSaving(true);
    try {
      const data = await uploadFile(false);
      setPreview(null);
      setResult(data?.detail || i18n["people.import.success"]);
    } catch (err) {
      if (err.response?.status === 403) {
        setError(i18n["error.notAdmin"]);
      } else {
        setError(err.response?.data?.detail || i18n["people.import.error"]);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="w-full max-w-xl">
      <h2 className="text-2xl font-bold mb-4">{i18n["people.import.title"]}</h2>
      <form onSubmit={handleImport} className="bg-moon-800 text-white p-4 rounded space-y-3">
        <label className="block">
          <span className="block mb-1">{i18n["people.import.file"]}</span>
          <input
            ref={inputRef}
            id="import-file"
            type="file"
            accept=".csv,.xml,.json,.xlsx,text/csv,application/xml,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setFile(e.target.files?.[0] || null);
              setPreview(null);
            }}
            className="w-full text-white bg-moon-900 border border-moon-600 rounded px-2 py-1"
          />
        </label>
        <p className="text-xs text-moon-200">{i18n["people.import.hint"]}</p>
        {result && <p id="import-result" className="text-green-400">{result}</p>}
        {error && <p className="text-red-400">{error}</p>}
        {preview && (
          <div id="import-preview" className="border border-moon-600 rounded p-3 space-y-2 text-sm">
            <p className="font-bold">
              {i18n["people.import.previewSummary"]
                .replace("{total}", preview.total)
                .replace("{valid}", preview.valid)
                .replace("{invalid}", preview.invalid.length)}
            </p>
            <p className="text-xs text-moon-200">{i18n["people.import.previewHint"]}</p>
            {preview.invalid.length > 0 && (
              <div>
                <p className="text-red-300">{i18n["people.import.previewInvalidRows"]}</p>
                <ul className="list-disc list-inside text-red-300">
                  {preview.invalid.slice(0, 20).map((row) => (
                    <li key={row.zeile}>
                      {i18n["people.import.previewRow"]} {row.zeile}: {row.fehler}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {preview.preview.length > 0 && (
              <div>
                <p className="text-green-300">{i18n["people.import.previewValidRows"]}</p>
                <ul className="list-disc list-inside text-moon-200">
                  {preview.preview.slice(0, 20).map((row) => (
                    <li key={row.zeile}>
                      {row.nachname}
                      {row.vorname ? `, ${row.vorname}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        <div className="flex gap-2">
          <button
            id="import-preview-button"
            type="button"
            onClick={handlePreview}
            disabled={saving}
            className="bg-moon-700 hover:bg-moon-600 disabled:opacity-50 text-white py-1 px-3 rounded"
          >
            {i18n["people.import.preview"]}
          </button>
          <button
            id="import-button"
            type="submit"
            disabled={saving}
            className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
          >
            {i18n["people.import.button"]}
          </button>
          <button
            type="button"
            onClick={() => navigate("/people")}
            className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
          >
            {i18n["button.cancel"]}
          </button>
        </div>
      </form>
    </div>
  );
}