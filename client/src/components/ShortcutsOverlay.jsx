import React, { useEffect } from "react";
import i18n from "../i18n/de.json";

/**
 * Overlay mit der Übersicht der Tastaturkürzel (Runde 6, Punkt 39).
 * Öffnet mit `?`, schließt mit Esc oder Klick auf „Schließen".
 */
export default function ShortcutsOverlay({ onClose }) {
  // Esc schließt das Overlay (Konsistenz mit allen anderen Dialogen).
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows = [
    { key: "N", desc: i18n["hotkeys.issue"] },
    { key: "R", desc: i18n["hotkeys.return"] },
    { key: "V", desc: i18n["hotkeys.loss"] },
    { key: "/", desc: i18n["hotkeys.search"] },
    { key: "Esc", desc: i18n["hotkeys.esc"] },
    { key: "?", desc: i18n["hotkeys.help"] },
  ];
  return (
    <div id="shortcuts-overlay" className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div
        className="bg-moon-800 text-white p-4 rounded shadow-lg max-w-md w-full mx-4 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-xl font-semibold mb-3">{i18n["hotkeys.title"]}</h3>
        <p className="mb-3 text-sm text-moon-200 dark:text-slate-400">{i18n["hotkeys.hint"]}</p>
        <table className="min-w-full text-sm">
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-moon-700 dark:border-slate-700">
                <td className="py-1.5 pr-4">
                  <kbd className="bg-moon-600 px-2 py-0.5 rounded font-mono">{r.key}</kbd>
                </td>
                <td className="py-1.5">{r.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-4 text-right">
          <button type="button" onClick={onClose} className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded">
            {i18n["hotkeys.close"]}
          </button>
        </div>
      </div>
    </div>
  );
}
