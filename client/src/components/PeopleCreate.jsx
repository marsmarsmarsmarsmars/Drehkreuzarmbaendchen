import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { createPerson } from "../services/api.ts";
import { useSessionDraft } from "../hooks/useSessionDraft.js";
import { useGeoSuggestions } from "../hooks/useGeoSuggestions.js";
import i18n from "../i18n/de.json";

const EMPTY = {
  uid: "",
  surname: "",
  given_name: "",
  birthdate: "",
  gender: "",
  user_account_id: "",
  username: "",
  email: "",
  phone: "",
  plz: "",
  ort: "",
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

export default function PeopleCreate() {
  const navigate = useNavigate();
  // Flüchtiger Entwurf: Eingaben überleben einen Maskenwechsel/Reload.
  const [fields, setFields, clearDraft] = useSessionDraft("people-create", EMPTY);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // PLZ→Ort-Vorschläge (Fremddaten, opt-in; leer ohne Geo-Sync).
  const ortOptions = useGeoSuggestions(fields.plz);

  const set = (key, value) => setFields((f) => ({ ...f, [key]: value }));

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError("");
    if (!fields.surname.trim()) {
      setError(i18n["people.nameRequired"]);
      return;
    }
    setSaving(true);
    try {
      const payload = { ...fields };
      // Datum: leer → null (sonst 422 beim Backend)
      payload.birthdate = fields.birthdate || null;
      const res = await createPerson(payload);
      const warnings = res && !res.offline ? res.warnings || [] : [];
      clearDraft();
      navigate("/people", {
        state: {
          message: i18n["people.created"].replace("{name}", fields.surname.trim()),
          ...(warnings.length > 0 ? { warnings } : {}),
        },
      });
    } catch (err) {
      setError(err.response?.data?.detail || i18n["people.create.error"]);
      setSaving(false);
    }
  };

  return (
    <div className="w-full max-w-xl">
      <h2 className="text-2xl font-bold mb-4">{i18n["people.create.title"]}</h2>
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
        {error && <p className="text-red-400">{error}</p>}
        <div className="flex gap-2">
          <button
            id="person-save-button"
            type="submit"
            disabled={saving}
            className="bg-moon-600 hover:bg-moon-500 disabled:opacity-50 text-white py-1 px-3 rounded"
          >
            {i18n["people.create.button"]}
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
