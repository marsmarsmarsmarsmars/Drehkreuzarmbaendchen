import React, { useEffect, useState } from "react";
import { fetchPersons } from "../services/api.ts";
import { Link, useLocation } from "react-router-dom";
import i18n from "../i18n/de.json";
import EmptyState from "./EmptyState.jsx";

export default function People() {
  const location = useLocation();
  const [people, setPeople] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchPersons()
      .then(setPeople)
      .catch((e) => setError(e.response?.data?.detail || i18n["people.loadError"]));
  }, []);

  return (
    <div className="w-full">
      <h2 className="text-2xl font-bold mb-4">{i18n["people.title"]}</h2>
      {location.state?.message && (
        <p className="mb-3 text-green-400">{location.state.message}</p>
      )}
      {location.state?.warnings?.length > 0 && (
        <div className="mb-3 text-amber-300">
          <p className="font-semibold">{i18n["people.warnings"]}</p>
          <ul className="list-disc list-inside">
            {location.state.warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="mb-3 text-red-400">{error}</p>}
      {people.length === 0 && (
        <EmptyState
          icon="👥"
          text={i18n["empty.persons"]}
          ctaLabel={i18n["empty.persons.cta"]}
          ctaTo="/people/create"
        />
      )}
      {people.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full bg-moon-800 text-white">
            <thead>
              <tr>
                <th className="p-2 text-left">{i18n["people.column.id"]}</th>
                <th className="p-2 text-left">{i18n["people.column.uid"]}</th>
                <th className="p-2 text-left">{i18n["people.column.givenName"]}</th>
                <th className="p-2 text-left">{i18n["people.column.surname"]}</th>
                <th className="p-2 text-left">{i18n["people.column.birthdate"]}</th>
                <th className="p-2 text-left">{i18n["people.column.gender"]}</th>
                <th className="p-2 text-left">{i18n["people.column.username"]}</th>
                <th className="p-2 text-left">{i18n["people.column.email"]}</th>
                <th className="p-2 text-left">{i18n["people.column.phone"]}</th>
                <th className="p-2 text-left">{i18n["people.column.actions"]}</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id} className="border-b border-moon-700">
                  <td className="p-2">{p.id}</td>
                  <td className="p-2">{p.uid || "–"}</td>
                  <td className="p-2">{p.given_name || "–"}</td>
                  <td className="p-2">{p.surname}</td>
                  <td className="p-2">{p.birthdate || "–"}</td>
                  <td className="p-2">{p.gender || "–"}</td>
                  <td className="p-2">{p.username || "–"}</td>
                  <td className="p-2">{p.email || "–"}</td>
                  <td className="p-2">{p.phone || "–"}</td>
                  <td className="p-2 whitespace-nowrap">
                    <Link
                      to={`/people/${p.id}/edit`}
                      className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-2 rounded"
                    >
                      {i18n["people.edit"]}
                    </Link>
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
