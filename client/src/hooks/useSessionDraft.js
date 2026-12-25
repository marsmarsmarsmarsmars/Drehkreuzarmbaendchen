import { useCallback, useState } from "react";

// ---------------------------------------------------------------------------
// Flüchtige Formular-Entwürfe in sessionStorage
//
// Formulareingaben (Person anlegen/bearbeiten, neuen Gruppennamen, …) werden
// nur für die Browser-Sitzung festgehalten: Verlässt die Anwendung ein Formular
// (Maskenwechsel, Fehlerfall, Reload), werden die Eingaben beim Zurückkehren
// wiederhergestellt. Nach erfolgreichem Speichern wird der Entwurf verworfen.
//
// Bewusst sessionStorage (nicht localStorage): Entwürfe sollen nicht über die
// Sitzung hinaus überleben und sind pro Tab/Session getrennt.
// ---------------------------------------------------------------------------

const PREFIX = "draft:";

function readDraft(storageKey) {
  try {
    const raw = sessionStorage.getItem(storageKey);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeDraft(storageKey, value) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    /* best effort: sessionStorage voll oder nicht verfügbar */
  }
}

/** Liest einen Entwurf direkt (z. B. zum Überlagern von Serverdaten beim Laden). */
export function readSessionDraft(key) {
  return readDraft(PREFIX + key);
}

/**
 * In sessionStorage flüchtig gehaltener Formular-State, der beim nächsten
 * Mount automatisch wiederhergestellt wird.
 *
 * - `initial`: Standardwert. Bei Objekten wird der gespeicherte Entwurf
 *   flach über `initial` gemischt (neue Felder in `initial` funktionieren
 *   auch mit alten Entwürfen).
 * - Gibt `[value, update, clear]` zurück:
 *   - `update(nextOrFn)`: setzt den neuen Wert und persistiert ihn sofort.
 *   - `clear()`: verwirft den Entwurf (nach erfolgreichem Speichern aufrufen).
 */
export function useSessionDraft(key, initial) {
  const storageKey = PREFIX + key;
  const [value, setValue] = useState(() => {
    const draft = readDraft(storageKey);
    if (draft === null) return initial;
    if (
      initial !== null &&
      typeof initial === "object" &&
      !Array.isArray(initial) &&
      draft !== null &&
      typeof draft === "object" &&
      !Array.isArray(draft)
    ) {
      return { ...initial, ...draft };
    }
    return draft;
  });

  const update = useCallback(
    (next) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        writeDraft(storageKey, resolved);
        return resolved;
      });
    },
    [storageKey]
  );

  const clear = useCallback(() => {
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* ignoring */
    }
  }, [storageKey]);

  return [value, update, clear];
}
