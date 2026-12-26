import { useSyncExternalStore } from "react";
import { getAppearance, subscribeAppearance } from "../services/appearance.js";

/**
 * Reaktiver Zugriff auf das Erscheinungsbild (Skin, Logo-URL, Umgebungs-Badge).
 * Der Store lebt in services/appearance.js; Änderungen (z. B. nach dem Speichern
 * in den Einstellungen) benachrichtigen alle Nutzer über useSyncExternalStore.
 */
export default function useAppearance() {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}
