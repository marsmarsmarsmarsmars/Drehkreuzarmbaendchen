// ---------------------------------------------------------------------------
// Erscheinungsbild (Skins, Logo, Umgebungs-Badge) – installationsweiter Store.
//
// Werte kommen öffentlich von GET /api/appearance (keine Anmeldung nötig,
// die Anmeldeseite braucht Skin/Logo/Badge schon vor dem Login) und werden
// in localStorage zwischengespeichert, damit beim ersten Rendern keine
// falsche Farbigkeit aufblitzt (Module-Import liest synchron den Cache).
//
// Skin-Wechsel: <html data-skin="…"> → CSS-Variablen in src/index.css.
// Logo/Badge sind skinunabhängig: in jedem Skin einbindbar.
// ---------------------------------------------------------------------------
import { api } from "./api.ts";

const CACHE_KEY = "appearance";

// theme-color-Meta (mobile Browser-Chrome) pro Skin; Fallback = moon.
const THEME_COLORS = {
  moon: "#0c4a6e",
  dlrg: "#280609",
};

let state = { skin: "moon", logoUrl: "", envBadge: "" };
const listeners = new Set();

export function getAppearance() {
  return state;
}

export function subscribeAppearance(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applySkin(skin) {
  if (typeof document === "undefined") return;
  const id = skin || "moon";
  document.documentElement.dataset.skin = id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLORS[id] || THEME_COLORS.moon);
}

function emit() {
  listeners.forEach((listener) => listener(state));
}

function setState(next) {
  state = { ...state, ...next };
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(state));
  } catch {
    /* privater Modus o. Ä. – Apply funktioniert trotzdem */
  }
  applySkin(state.skin);
  emit();
}

// Synchronous aus dem Cache lesen (beim ersten Rendern schon korrekt).
try {
  const cached = localStorage.getItem(CACHE_KEY);
  if (cached) {
    const parsed = JSON.parse(cached);
    if (parsed && typeof parsed === "object") {
      state = { ...state, ...parsed };
    }
  }
} catch {
  /* ignorieren – Default bleibt */
}
applySkin(state.skin);

/** Werte von der API laden und übernehmen (nach Login, nach Settings-Speichern). */
export async function loadAppearance() {
  try {
    const res = await api.get("/appearance");
    setState({
      skin: res.data?.skin || "moon",
      logoUrl: res.data?.logo_url || "",
      envBadge: res.data?.env_badge || "",
    });
  } catch {
    /* Offline/kein Backend: Cache-behaltbar bleiben */
  }
}
