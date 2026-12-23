import React from "react";
import { Link } from "react-router-dom";

/**
 * Onboarding-Hinweis für leere Listen (Runde 6, Punkt 40).
 *
 * Zeigt Icon + Text und optional einen Call-to-Action (Button oder Link).
 * Die Texte liegen in `i18n/de.json` unter `empty.*`.
 */
export default function EmptyState({ icon = "📭", text, ctaLabel, ctaTo, onCta, id }) {
  return (
    <div
      id={id}
      className="flex flex-col items-center justify-center gap-3 rounded border border-dashed border-moon-600 py-10 text-center text-moon-200 dark:border-slate-700 dark:text-slate-400"
    >
      <div className="text-4xl" aria-hidden="true">
        {icon}
      </div>
      <p className="max-w-md px-4">{text}</p>
      {ctaLabel && ctaTo && (
        <Link
          to={ctaTo}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {ctaLabel}
        </Link>
      )}
      {ctaLabel && !ctaTo && onCta && (
        <button type="button" onClick={onCta} className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded">
          {ctaLabel}
        </button>
      )}
    </div>
  );
}
