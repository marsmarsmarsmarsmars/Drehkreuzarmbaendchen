import React, { useEffect, useState } from "react";
import { api } from "../services/api.ts";
import i18n from "../i18n/de.json";

function formatTs(ts) {
  if (!ts) return "-";
  return new Date(ts).toLocaleString("de-DE");
}

export default function Bands() {
  const [bands, setBands] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    const fetchBands = async () => {
      try {
        const resp = await api.get("/bands");
        setBands(resp.data);
      } catch (e) {
        setError(e.response?.data?.detail || i18n["bands.loadError"]);
      }
    };
    fetchBands();
  }, []);

  return (
    <div className="p-4">
      <h2 className="text-2xl font-bold mb-4">{i18n["bands.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      {bands.length === 0 && <p>{i18n["dashboard.empty"]}</p>}
      <table className="w-full table-auto border-collapse">
        <thead className="bg-moon-700 text-white">
          <tr>
            <th className="p-2 border">{i18n["bands.column.number"]}</th>
            <th className="p-2 border">{i18n["bands.column.status"]}</th>
            <th className="p-2 border">{i18n["bands.column.person"]}</th>
            <th className="p-2 border">{i18n["bands.column.issueDate"]}</th>
            <th className="p-2 border">{i18n["bands.column.returnDate"]}</th>
          </tr>
        </thead>
        <tbody>
          {bands.map((b) => (
            <tr key={b.id} className="border-b">
              <td className="p-2 border">{b.number}</td>
              <td className="p-2 border">{b.issued ? i18n["dashboard.status.issued"] : i18n["dashboard.status.available"]}</td>
              <td className="p-2 border">{b.person_name || "-"}</td>
              <td className="p-2 border">{formatTs(b.issued_date)}</td>
              <td className="p-2 border">{formatTs(b.returned_date)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
