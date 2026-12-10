import React, { useEffect, useState } from "react";
import { api } from "../services/api.ts";
import { Link } from "react-router-dom";
import i18n from "../i18n/de.json";

export default function People() {
  const [people, setPeople] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    const fetchPeople = async () => {
      try {
        const resp = await api.get("/persons");
        setPeople(resp.data);
      } catch (e) {
        setError(e.response?.data?.detail || i18n["people.loadError"]);
      }
    };
    fetchPeople();
  }, []);

  return (
    <div className="p-4">
      <h2 className="text-2xl font-bold mb-4">{i18n["people.title"]}</h2>
      {error && <div className="text-red-600 mb-2">{error}</div>}
      {people.length === 0 && <p>{i18n["empty.none"]}</p>}
      <table className="w-full table-auto border-collapse">
        <thead className="bg-moon-700 text-white">
          <tr>
            <th className="p-2 border">{i18n["people.column.id"]}</th>
            <th className="p-2 border">{i18n["people.column.name"]}</th>
            <th className="p-2 border">{i18n["people.column.email"]}</th>
            <th className="p-2 border">{i18n["people.column.actions"]}</th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id} className="border-b">
              <td className="p-2 border">{p.id}</td>
              <td className="p-2 border">{p.name}</td>
              <td className="p-2 border">{p.email || "-"}</td>
              <td className="p-2 border text-sm text-gray-300">
                <Link to={`/people/${p.id}/edit`}>{i18n["people.edit"]}</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
