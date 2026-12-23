import React from "react";
import i18n from "../i18n/de.json";
import HelpTip from "./HelpTip.jsx";

export default function Guide() {
  const sections = Array.isArray(i18n["guide.sections"]) ? i18n["guide.sections"] : [];

  return (
    <div className="w-full max-w-3xl">
      <h2 className="text-2xl font-bold mb-4">{i18n["guide.title"]}</h2>
      <p className="mb-6">{i18n["guide.body"]}</p>
      <div className="space-y-6">
        {sections.map((s, i) => (
          <section key={i} className="bg-moon-800 dark:bg-slate-900 text-white p-4 rounded">
            <h3 className="text-xl font-semibold mb-2">
              {s.title}
              <HelpTip text={s.help} label={`${i18n["hotkeys.help"]}: ${s.title}`} />
            </h3>
            {s.intro && <p className="mb-2">{s.intro}</p>}
            {Array.isArray(s.points) && s.points.length > 0 && (
              <ul className="list-disc pl-6 space-y-1">
                {s.points.map((p, j) => (
                  <li key={j}>{p}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
