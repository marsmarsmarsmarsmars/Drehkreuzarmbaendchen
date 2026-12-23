import React, { useState } from "react";

/**
 * Kontextspezifischer Hilfe-Hinweis (Runde 6, Punkt 42): ein kleines „?"-
 * Symbol, das einen Tooltip/Hinweis-Text ein-/ausblendet. Wird z. B. in
 * der Anleitung pro Sektion eingesetzt.
 */
export default function HelpTip({ text, label }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <span className="relative inline-block ml-2 align-middle">
      <button
        type="button"
        aria-label={label || text}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-moon-600 hover:bg-moon-500 text-white text-xs font-bold"
      >
        ?
      </button>
      {open && (
        <span className="absolute left-6 top-0 z-40 w-64 bg-moon-900 text-white text-sm border border-moon-600 rounded shadow-lg p-3 dark:bg-slate-800 dark:border-slate-600">
          {text}
        </span>
      )}
    </span>
  );
}
