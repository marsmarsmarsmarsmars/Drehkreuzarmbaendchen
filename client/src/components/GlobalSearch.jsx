import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { searchAll, useAuth } from "../services/api.ts";
import { onHotkey } from "../hooks/useHotkeys.js";
import i18n from "../i18n/de.json";

const STATUS_KEYS = {
  verfügbar: "dashboard.status.available",
  reserviert: "dashboard.status.reserved",
  ausgegeben: "dashboard.status.issued",
  verlust: "dashboard.status.lost",
};

/**
 * Globale Suche (Runde 6, Punkt 34).
 *
 * Sucht in Personen, Bändchen und Ereignissen (Teiltreffer, gruppiert).
 * Tastatur: Pfeile navigieren, Enter öffnet, Esc schließt; `/` fokussiert
 * das Feld (Tastaturkürzel, Punkt 39).
 */
export default function GlobalSearch() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [results, setResults] = useState(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef(null);
  const boxRef = useRef(null);

  // `/`-Tastaturkürzel fokussiert das Suchfeld.
  useEffect(
    () =>
      onHotkey((name) => {
        if (name === "search") {
          inputRef.current?.focus();
          setOpen(true);
        }
      }),
    []
  );

  // Klick außerhalb schließt das Dropdown.
  useEffect(() => {
    const onDown = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // Suchanfrage mit Verzögerung (Debounce), damit nicht jeder Anschlag
  // eine Anfrage auslöst.
  useEffect(() => {
    const query = q.trim();
    if (!token || query.length < 1) {
      setResults(null);
      setOpen(false);
      return;
    }
    const timer = setTimeout(() => {
      searchAll(query, 5)
        .then((data) => {
          setResults(data);
          setOpen(true);
          setActive(-1);
        })
        .catch(() => {
          setResults(null);
          setOpen(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [q, token]);

  // Flache Liste für die Tastaturnavigation.
  const hits = results
    ? [
        ...results.persons.map((p) => ({ kind: "person", ...p })),
        ...results.bands.map((b) => ({ kind: "band", ...b })),
        ...results.events.map((ev) => ({ kind: "event", ...ev })),
      ]
    : [];

  const openHit = (hit) => {
    setOpen(false);
    setQ("");
    setResults(null);
    if (hit.kind === "person") navigate(`/people/${hit.id}/edit`);
    else navigate("/bands");
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (hits.length === 0 ? -1 : (i + 1) % hits.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (hits.length === 0 ? -1 : (i - 1 + hits.length) % hits.length));
    } else if (e.key === "Enter") {
      if (active >= 0 && active < hits.length) {
        e.preventDefault();
        openHit(hits[active]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  const groupLabel = {
    person: i18n["search.persons"],
    band: i18n["search.bands"],
    event: i18n["search.events"],
  };
  const hitText = (hit) => {
    if (hit.kind === "person") return hit.email ? `${hit.name} (${hit.email})` : hit.name;
    if (hit.kind === "band") {
      const status = i18n[STATUS_KEYS[hit.status]] || hit.status;
      return `${hit.number} – ${status}`;
    }
    return `${hit.action} – ${hit.person_name}${hit.band_number != null ? ` (${hit.band_number})` : ""}`;
  };

  if (!token) return null;

  return (
    <div className="relative" ref={boxRef}>
      <input
        ref={inputRef}
        id="global-search"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => results && setOpen(true)}
        placeholder={i18n["search.placeholder"]}
        aria-label={i18n["search.placeholder"]}
        className="w-44 md:w-64 bg-moon-700 text-white placeholder-moon-200 border border-moon-600 rounded py-1 px-2 text-sm focus:outline-none focus:border-moon-400 dark:bg-slate-800 dark:border-slate-600"
      />
      {open && results && (
        <div className="absolute right-0 mt-1 w-72 max-h-96 overflow-auto bg-moon-800 text-white rounded shadow-lg border border-moon-600 z-40 dark:bg-slate-900 dark:border-slate-700">
          {hits.length === 0 && <p className="p-3 text-moon-200">{i18n["search.empty"]}</p>}
          {hits.map((hit, i) => {
            const newGroup = i === 0 || hits[i - 1].kind !== hit.kind;
            return (
              <React.Fragment key={`${hit.kind}-${hit.id}-${i}`}>
                {newGroup && (
                  <p className="px-3 pt-2 pb-1 text-xs uppercase text-moon-300 dark:text-slate-400">
                    {groupLabel[hit.kind]}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => openHit(hit)}
                  onMouseEnter={() => setActive(i)}
                  className={`block w-full text-left px-3 py-1.5 text-sm ${
                    i === active ? "bg-moon-600" : "hover:bg-moon-700"
                  }`}
                >
                  {hitText(hit)}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
