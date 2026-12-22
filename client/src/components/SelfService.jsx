import React, { useEffect, useState } from "react";
import { fetchPersons, fetchBands, useAuth } from "../services/api.ts";
import i18n from "../i18n/de.json";
import { formatDateTime } from "./BandHistoryModal.jsx";

const STATUS_KEYS = {
  verfügbar: "dashboard.status.available",
  reserviert: "dashboard.status.reserved",
  ausgegeben: "dashboard.status.issued",
  verlust: "dashboard.status.lost",
};

/**
 * Selbstbedienungs-Ansicht (Rolle „selfservice“): Der Nutzer sieht
 * ausschließlich seinen eigenen Personeneintrag und seine eigenen Bändchen.
 * Die Backend-Filterung (Listen-Endpunkte geben für selfservice nur die
 * eigenen Daten zurück) ist die eigentliche Sicherheitsgrenze; hier geht es
 * um Bedienbarkeit.
 */
export default function SelfService() {
  const { role } = useAuth();
  const [persons, setPersons] = useState(null);
  const [bands, setBands] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedPersons, loadedBands] = await Promise.all([
          fetchPersons(),
          fetchBands(),
        ]);
        if (cancelled) return;
        setPersons(loadedPersons);
        setBands(loadedBands);
        setError("");
      } catch (e) {
        if (!cancelled) setError(e.response?.data?.detail || i18n["error.generic"]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (role && role !== "selfservice") {
    return (
      <div className="p-6">
        <h2 className="text-2xl font-bold mb-4">{i18n["selfservice.title"]}</h2>
        <p>{i18n["selfservice.notForRole"]}</p>
      </div>
    );
  }

  const person = persons && persons.length > 0 ? persons[0] : null;

  return (
    <div className="p-6 w-full max-w-3xl">
      <h2 className="text-2xl font-bold mb-2">{i18n["selfservice.title"]}</h2>
      <p className="text-sm text-moon-200 mb-4">{i18n["selfservice.intro"]}</p>
      {error && <div className="text-red-400 mb-2">{error}</div>}
      {persons === null ? (
        <p>…</p>
      ) : person ? (
        <div className="space-y-6">
          <div className="bg-moon-800 p-4 rounded" id="selfservice-person">
            <h3 className="font-semibold mb-2">{i18n["selfservice.person"]}</h3>
            <dl className="grid grid-cols-1 md:grid-cols-2 gap-2 text-sm">
              <div>
                <dt className="text-moon-200">{i18n["people.field.surname"]}</dt>
                <dd id="selfservice-surname">{person.surname || "–"}</dd>
              </div>
              <div>
                <dt className="text-moon-200">{i18n["people.field.givenName"]}</dt>
                <dd id="selfservice-given-name">{person.given_name || "–"}</dd>
              </div>
              {person.username && (
                <div>
                  <dt className="text-moon-200">{i18n["people.field.username"]}</dt>
                  <dd id="selfservice-username">{person.username}</dd>
                </div>
              )}
            </dl>
          </div>
          <div className="bg-moon-800 p-4 rounded">
            <h3 className="font-semibold mb-2">{i18n["selfservice.bandsTitle"]}</h3>
            {bands.length === 0 ? (
              <p id="selfservice-no-bands">{i18n["selfservice.noBands"]}</p>
            ) : (
              <table className="min-w-full text-white" id="selfservice-bands">
                <thead>
                  <tr className="text-left text-moon-200">
                    <th className="p-2">{i18n["selfservice.column.number"]}</th>
                    <th className="p-2">{i18n["selfservice.column.status"]}</th>
                    <th className="p-2">{i18n["selfservice.column.issued"]}</th>
                  </tr>
                </thead>
                <tbody>
                  {bands.map((b) => (
                    <tr key={b.id} className="border-t border-moon-700">
                      <td className="p-2">{b.number}</td>
                      <td className="p-2">{i18n[STATUS_KEYS[b.status]] || b.status}</td>
                      <td className="p-2">{formatDateTime(b.issued_date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-moon-800 p-4 rounded" id="selfservice-unlinked">
          {i18n["selfservice.noPerson"]}
        </div>
      )}
    </div>
  );
}