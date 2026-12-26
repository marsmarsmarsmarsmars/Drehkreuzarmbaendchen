import { useEffect, useState } from "react";
import { fetchPlzSuggest } from "../services/api.ts";

// ---------------------------------------------------------------------------
// Autovervollständigung für das PLZ-Feld (Fremddaten, opt-in)
//
// Sobald die PLZ fünf Ziffern hat, fragt das Hook die backendseitige
// PLZ→Ort-Liste ab (debounced) und liefert Vorschläge für die Ort-Datalist.
// Ohne aktivierten Geo-Sync ist die Tabelle leer → das Backend antwortet
// immer mit `[]`, das Feld bleibt damit ohne Fremddaten nutzbar.
// ---------------------------------------------------------------------------

const PLZ_RE = /^\d{5}$/;

/**
 * @param {string} plz Wert des PLZ-Eingabefelds
 * @returns {{ plz: string, ort: string }[]} Vorschläge (leer, bis 5 Ziffern)
 */
export function useGeoSuggestions(plz) {
  const [options, setOptions] = useState([]);

  useEffect(() => {
    const q = (plz || "").trim();
    if (!PLZ_RE.test(q)) {
      setOptions([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchPlzSuggest(q)
        .then((res) => {
          if (!cancelled) setOptions(Array.isArray(res) ? res : []);
        })
        .catch(() => {
          if (!cancelled) setOptions([]);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [plz]);

  return options;
}

export default useGeoSuggestions;
