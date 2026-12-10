import React, { useState } from "react";
import { api } from "../services/api.ts";
import i18n from "../i18n/de.json";

export default function PeopleImport() {
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!file) {
      setError(i18n["people.import.fileRequired"]);
      return;
    }
    const formData = new FormData();
    formData.append("file", file);
    try {
      const resp = await api.post("/persons/import", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      alert(resp.data.detail || i18n["people.import.success"]);
      setFile(null);
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || i18n["people.import.error"]);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 p-4 border rounded">
      <h2 className="text-xl font-bold mb-4">{i18n["people.import.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="mb-2">
          <label className="block" htmlFor="person-file">{i18n["people.import.file"]}</label>
          <input
            id="person-file"
            type="file"
            accept=".csv"
            className="w-full p-2 rounded bg-moon-700 text-white"
            onChange={(e) => setFile(e.target.files[0])}
          />
        </div>
        <button type="submit" id="person-import-button" className="bg-blue-500 text-white px-4 py-2 rounded">{i18n["people.import.button"]}</button>
      </form>
    </div>
  );
}
