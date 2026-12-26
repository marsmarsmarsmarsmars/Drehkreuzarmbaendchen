import React, { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  fetchBands,
  getPerson,
  issueBandToPerson,
  personBands,
  personHistory,
  updatePerson,
} from "../services/api.ts";
import { formatDateTime } from "./BandHistoryModal.jsx";
import { useSessionDraft, readSessionDraft } from "../hooks/useSessionDraft.js";
import { useGeoSuggestions } from "../hooks/useGeoSuggestions.js";
import i18n from "../i18n/de.json";

const ACTION_KEYS = {
  ISSUE: "action.issue",
  RETURN: "action.return",
  RESERVE: "action.reserve",
  CANCEL_RESERVE: "action.cancel_res",
  LOSS: "action.loss",
  RESTORE: "action.restore",
  SWAP_OUT: "action.swap_out",
  SWAP_IN: "action.swap_in",
};

const FIELDS = [
  { key: "uid", label: i18n["people.field.uid"], type: "text" },
  { key: "given_name", label: i18n["people.field.givenName"], type: "text" },
  { key: "surname", label: i18n["people.field.surname"], type: "text" },
  { key: "birthdate", label: i18n["people.field.birthdate"], type: "date" },
  { key: "gender", label: i18n["people.field.gender"], type: "text" },
  { key: "user_account_id", label: i18n["people.field.userAccountId"], type: "text" },
  { key: "username", label: i18n["people.field.username"], type: "text" },
  { key: "email", label: i18n["people.email"], type: "email" },
  { key: "phone", label: i18n["people.field.phone"], type: "tel" },
  { key: "plz", label: i18n["people.field.plz"], type: "text", inputMode: "numeric", maxLength: 5 },
  { key: "ort", label: i18n["people.field.ort"], type: "text", list: "person-ort-options" },
];

function PersonHistory({ personId, onClose }) {
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    personHistory(personId)
      .then(setEntries)
      .catch((e) => setError(e.response?.data?.detail || i18n["error.generic"]));
  }, [personId]);

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-3xl w-full mx-4">
        <h3 className="text-xl font-semibold mb-3">{i18n["modal.history.title"]}</h3>
        {error && <p className="mb-3 text-red-400">{error}</p>}
        {!error && entries.length === 0 && (
          <p className="mb-3">{i18n["modal.history.empty"]}</p>
        )}
        {entries.length > 0 && (
          <div className="overflow-x-auto max-h-96">
            <table className="min-w-full bg-moon-900">
              <thead>
                <tr>
                  <th className="p-2 text-left">{i18n["modal.history.timestamp"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.action"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.band"]}</th>
                  <th className="p-2 text-left">{i18n["modal.history.user"]}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id} className="border-b border-moon-700">
                    <td className="p-2 whitespace-nowrap">{formatDateTime(entry.timestamp)}</td>
                    <td className="p-2">{i18n[ACTION_KEYS[entry.action]] || entry.action}</td>
                    <td className="p-2">{entry.band_id}</td>
                    <td className="p-2">{entry.username || "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4">
          <button
            type="button"
            onClick={onClose}
            className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
          >
            {i18n["button.close"]}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function PersonEdit() {
  const { personId } = useParams();
  const navigate = useNavigate();
  const pid = Number(personId);
  // Flüchtiger Entwurf: Eingaben überleben Maskenwechsel/Reload; nach
  // erfolgreichem Speichern wird der Entwurf verworfen.
  const [fields, setFields, clearDraft] = useSessionDraft(`person-edit-${pid}`, null);
  const [person, setPerson] = useState(null);
  const [bands, setBands] = useState([]);
  const [availableBands, setAvailableBands] = useState([]);
  const [bandId, setBandId] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [saveError, setSaveError] = useState("");
  const [warnings, setWarnings] = useState([]);
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  // PLZ→Ort-Vorschläge (Fremddaten, opt-in; leer ohne Geo-Sync).
  const ortOptions = useGeoSuggestions(fields?.plz || "");

  const loadBands = useCallback(async () => {
    try {
      setBands(await personBands(pid));
      setAvailableBands(
        (await fetchBands()).filter((b) => b.status === "verfügbar")
      );
    } catch {
      /* optional */
    }
  }, [pid]);

  useEffect(() => {
    getPerson(pid)
      .then((p) => {
        setPerson(p);
        const loaded = {
          uid: p.uid || "",
          given_name: p.given_name || "",
          surname: p.surname || "",
          birthdate: p.birthdate || "",
          gender: p.gender || "",
          user_account_id: p.user_account_id || "",
          username: p.username || "",
          email: p.email || "",
          phone: p.phone || "",
          plz: p.plz || "",
          ort: p.ort || "",
        };
        // Unsicher gespeicherter Entwurf (falls vorhanden) schlägt die
        // Serverdaten – der Nutzer verliert seine Eingabe nicht.
        const draft = readSessionDraft(`person-edit-${pid}`);
        setFields(draft && typeof draft === "object" ? { ...loaded, ...draft } : loaded);
      })
      .catch((e) =>
        setError(e.response?.data?.detail || i18n["person.loadError"])
      );
    loadBands();
  }, [pid, loadBands]);

  const set = (key, value) => setFields((f) => ({ ...f, [key]: value }));

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError("");
    setInfo("");
    if (!fields.surname.trim()) {
      setSaveError(i18n["people.nameRequired"]);
      return;
    }
    setSaving(true);
    try {
      const payload = { ...fields };
      // Datum: leer → null (PATCH: Feld bleibt unverändert/leer; "" wäre 422)
      payload.birthdate = fields.birthdate || null;
      const res = await updatePerson(pid, payload);
      setWarnings(res && !res.offline ? res.warnings || [] : []);
      clearDraft();
      setInfo(i18n["people.saved"]);
      loadBands();
    } catch (err) {
      if (err.response?.status === 403) {
        setSaveError(i18n["error.notAdmin"]);
      } else {
        setSaveError(err.response?.data?.detail || i18n["people.saveError"]);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleIssue = async () => {
    if (!bandId) return;
    setError("");
    setInfo("");
    try {
      await issueBandToPerson(pid, Number(bandId));
      const num = availableBands.find((b) => b.id === Number(bandId))?.number;
      setInfo(i18n["people.issueSuccess"].replace("{number}", num ?? ""));
      setBandId("");
      loadBands();
    } catch (err) {
      setError(err.response?.data?.detail || i18n["error.generic"]);
      loadBands();
    }
  };

  if (error) {
    return <p className="text-red-400">{error}</p>;
  }
  if (!person || !fields) {
    return null;
  }

  return (
    <div className="w-full">
      <h2 className="text-2xl font-bold mb-4">
        {i18n["people.edit.title"]}: {person.full_name}
      </h2>
      <div className="grid md:grid-cols-2 gap-4">
        <form onSubmit={handleSave} className="bg-moon-800 text-white p-4 rounded space-y-3">
          {FIELDS.map((f) => (
            <label key={f.key} className="block">
              <span className="block mb-1">{f.label}</span>
              <input
                id={f.key === "surname" ? "person-name" : "person-" + f.key}
                type={f.type}
                inputMode={f.inputMode}
                maxLength={f.maxLength}
                list={f.list}
                value={fields[f.key]}
                onChange={(e) => set(f.key, e.target.value)}
                className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
              />
            </label>
          ))}
          <datalist id="person-ort-options">
            {ortOptions.map((o) => (
              <option key={o.plz + "-" + o.ort} value={o.ort} />
            ))}
          </datalist>
          {saveError && <p className="text-red-400">{saveError}</p>}
          {warnings.length > 0 && (
            <div className="text-amber-300">
              <p className="font-semibold">{i18n["people.warnings"]}</p>
              <ul className="list-disc list-inside">
                {warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {info && <p className="text-green-400">{info}</p>}
          <div className="flex gap-2">
            <button
              id="person-save-button"
              type="submit"
              disabled={saving}
              className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
            >
              {i18n["button.save"]}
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

        <div className="bg-moon-800 text-white p-4 rounded">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-lg font-semibold">{i18n["people.bands.title"]}</h3>
            <button
              type="button"
              onClick={() => setShowHistory(true)}
              className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
            >
              {i18n["people.history"]}
            </button>
          </div>
          {bands.length === 0 ? (
            <p>{i18n["people.bands.empty"]}</p>
          ) : (
            <ul className="mb-4 space-y-1">
              {bands.map((b) => (
                <li key={b.id} className="flex justify-between border-b border-moon-700 pb-1">
                  <span>
                    {b.number} ({i18n["bands.column.status"]}: {b.status})
                  </span>
                  {b.issued_date && (
                    <span className="text-sm text-moon-200">{formatDateTime(b.issued_date)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-end gap-2">
            <label className="block flex-1">
              <span className="block mb-1">{i18n["people.issueBand"]}</span>
              <select
                id="person-band-select"
                value={bandId}
                onChange={(e) => setBandId(e.target.value)}
                className="w-full border border-moon-600 rounded px-2 py-1 bg-moon-900 text-white"
              >
                <option value="">{i18n["people.availableBandPlaceholder"]}</option>
                {availableBands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.number}
                  </option>
                ))}
              </select>
            </label>
            <button
              id="person-issue-button"
              type="button"
              onClick={handleIssue}
              disabled={!bandId}
              className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
            >
              {i18n["dashboard.issue"]}
            </button>
          </div>
          {availableBands.length === 0 && bandId === "" && (
            <p className="mt-2 text-xs text-moon-200">{i18n["people.noAvailableBands"]}</p>
          )}
          {error && <p className="mt-2 text-red-400">{error}</p>}
        </div>
      </div>

      {showHistory && <PersonHistory personId={pid} onClose={() => setShowHistory(false)} />}
    </div>
  );
}
