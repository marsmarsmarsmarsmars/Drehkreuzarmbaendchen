import { useEffect } from "react";

// ---------------------------------------------------------------------------
// Tastaturkürzel für den Tresen-Workflow (Runde 6, Punkt 39)
//
//   N = neue Ausgabe (erstes verfügbares Bändchen)
//   R = Rückgabe     (erstes ausgegebenes Bändchen)
//   V = Verlust       (erstes ausgegebenes Bändchen)
//   / = Suche fokussieren
//   Esc = Dialog schließen
//   ? = Kürzel-Overlay
//
// Der Hook lauscht global auf `keydown` und broadcastet die Kürzel als
// Custom-Events (`app-hotkey`); Komponenten (BandTable, GlobalSearch, App)
// abonnieren sie über `onHotkey`. In Textfeldern werden alle Kürzel außer
// Esc ignoriert, damit die Eingabe nicht gestört wird.
// ---------------------------------------------------------------------------

export const HOTKEY_EVENT = "app-hotkey";

export function emitHotkey(name) {
  window.dispatchEvent(new CustomEvent(HOTKEY_EVENT, { detail: name }));
}

/** Abonniert ein Kürzel-Event; gibt eine Abmeld-Funktion zurück. */
export function onHotkey(handler) {
  const listener = (e) => handler(e.detail);
  window.addEventListener(HOTKEY_EVENT, listener);
  return () => window.removeEventListener(HOTKEY_EVENT, listener);
}

function isTextEntry(target) {
  if (!target) return false;
  const tag = target.tagName ? target.tagName.toLowerCase() : "";
  return tag === "input" || tag === "textarea" || tag === "select" || Boolean(target.isContentEditable);
}

/** Globaler Tastatur-Listener; `onHelp` für das `?`-Overlay. */
export default function useHotkeys({ onHelp } = {}) {
  useEffect(() => {
    const handler = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key === "Escape") {
        // Esc funktioniert überall – auch wenn der Fokus in einem Feld sitzt.
        emitHotkey("esc");
        return;
      }
      if (isTextEntry(e.target)) return;
      if (key === "?") {
        e.preventDefault();
        emitHotkey("help");
        if (onHelp) onHelp();
        return;
      }
      const lower = key.toLowerCase();
      if (lower === "n" || lower === "r" || lower === "v") {
        emitHotkey(lower === "n" ? "issue" : lower === "r" ? "return" : "loss");
        return;
      }
      if (key === "/") {
        e.preventDefault();
        emitHotkey("search");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onHelp]);
}
