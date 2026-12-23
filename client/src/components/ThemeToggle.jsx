import React, { useEffect, useState } from "react";
import i18n from "../i18n/de.json";

// ---------------------------------------------------------------------------
// Theme-Umschalter (Runde 6, Punkt 38): Auto/System → Hell → Dunkel.
//
// Die Wahl liegt in `localStorage` (`theme`); „dunkel" (bzw. „auto" bei
// Systemeinstellung dunkel) setzt die Klasse `dark` auf <html>, wofür
// Tailwind `darkMode: "class"` konfiguriert ist.
// ---------------------------------------------------------------------------

const MODES = ["auto", "light", "dark"];
const LABELS = { auto: "theme.auto", light: "theme.light", dark: "theme.dark" };
const ICONS = { auto: "🌗", light: "☀️", dark: "🌙" };

export function applyTheme(mode) {
  const dark =
    mode === "dark" ||
    (mode === "auto" &&
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", Boolean(dark));
  }
}

export default function ThemeToggle() {
  const [mode, setMode] = useState(() => {
    try {
      return localStorage.getItem("theme") || "auto";
    } catch {
      return "auto";
    }
  });

  useEffect(() => {
    applyTheme(mode);
    try {
      localStorage.setItem("theme", mode);
    } catch {
      // privater Modus o. Ä. – togglen funktioniert trotzdem
    }
  }, [mode]);

  // Bei „auto" auf Systemwechsel reagieren.
  useEffect(() => {
    if (mode !== "auto" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("auto");
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [mode]);

  const cycle = () => setMode((m) => MODES[(MODES.indexOf(m) + 1) % MODES.length]);

  return (
    <button
      type="button"
      id="theme-toggle"
      onClick={cycle}
      title={i18n[LABELS[mode]]}
      aria-label={i18n[LABELS[mode]]}
      className="bg-moon-700 hover:bg-moon-600 text-white border border-moon-600 rounded py-1 px-2 text-sm dark:bg-slate-800 dark:border-slate-600"
    >
      <span aria-hidden="true">{ICONS[mode]}</span>
      <span className="sr-only">{i18n[LABELS[mode]]}</span>
    </button>
  );
}
