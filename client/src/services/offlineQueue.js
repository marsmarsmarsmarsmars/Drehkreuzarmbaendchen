// Offline-Warteschlange (Runde 7, Punkt 35).
//
// Tresen-Schreib-Operationen (Ausgabe, Rückgabe, Verlust, Tausch,
// Reservierung, Personen anlegen) laufen offline nicht verloren: sie werden
// in einer IndexedDB-Queue (FIFO) abgelegt und beim nächsten Online-Moment
// in Reihenfolge an die API gesendet. Jeder Eintrag trägt einen
// Idempotency-Key; das Backend replayt verarbeitete Schlüssel 24 h, dadurch
// entstehen bei doppelten Sync-Anläufen keine Duplikate.
//
// Konflikte (z. B. Bändchen ist inzwischen zurückgegeben): der Server-Stand
// gewinnt – der Eintrag wird als „Konflikt" markiert und muss im UI
// verworfen/bestätigt werden.

import { useEffect, useState } from "react";
import { api } from "./api.ts";

const DB_NAME = "drehkreuz-offline";
const STORE = "queue";
const DB_VERSION = 1;

let dbPromise = null;
function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

// ---------------------------------------------------------------------------
// Zustand für die UI (Banner): kleine Listener-Liste nach dem useAuth-Muster.
// ---------------------------------------------------------------------------
const queueListeners = new Set();
function emitQueueChange() {
  // Set ist nicht slice-bar → in Array kopieren (Listener dürfen sich
  // während der Emission ab-/anmelden).
  for (const l of Array.from(queueListeners)) l();
}

/** abonniert Queue-Änderungen; liefert eine Abmelde-Funktion. */
export function subscribeQueue(listener) {
  queueListeners.add(listener);
  return () => queueListeners.delete(listener);
}

/** React-Hook: { online, pending, conflicts } für das Offline-Banner. */
export function useQueueStatus() {
  const [state, setState] = useState({ online: true, pending: 0, conflicts: 0 });
  useEffect(() => {
    let mounted = true;
    const update = () => {
      listEntries()
        .then((entries) => {
          if (!mounted) return;
          setState({
            online: navigator.onLine !== false,
            pending: entries.filter((e) => e.status === "pending").length,
            conflicts: entries.filter((e) => e.status === "conflict").length,
          });
        })
        .catch(() => {});
    };
    update();
    const unsub = subscribeQueue(update);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      mounted = false;
      unsub();
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return state;
}

// ---------------------------------------------------------------------------
// Queue-Zugriffe
// ---------------------------------------------------------------------------

/** Einen Schreib-Operation in die Queue legen (FIFO über autoIncrement-ID). */
export async function enqueueWrite(entry) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).add({
      method: entry.method,
      url: entry.url,
      data: entry.data ?? null,
      idempotencyKey: entry.idempotencyKey,
      ts: Date.now(),
      status: "pending",
      error: null,
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  emitQueueChange();
}

/** Alle Einträge, aufsteigend nach ID (Einsende-Reihenfolge). */
export async function listEntries() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => a.id - b.id));
    req.onerror = () => reject(req.error);
  });
}

/** Einen Eintrag aus der Queue entfernen (nach Conflict-Verwerfung). */
export async function removeEntry(id) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  emitQueueChange();
}

// ---------------------------------------------------------------------------
// Sync-Worker: sendet die Queue FIFO an die API.
//
// 2xx           → Eintrag entfernen
// 4xx (≠ 401)  → als „Konflikt" markieren (Server-Stand gewinnt), weiter
// 401/5xx/Netz  → Sync abbrechen, Eintrag bleibt pending (nächster Versuch)
// ---------------------------------------------------------------------------
let flushing = false;
export async function flushQueue() {
  if (flushing) return;
  flushing = true;
  try {
    const entries = await listEntries();
    for (const entry of entries) {
      if (entry.status !== "pending") continue;
      try {
        await api.request({
          method: entry.method,
          url: entry.url,
          data: entry.data ?? undefined,
          headers: { "Idempotency-Key": entry.idempotencyKey },
        });
        await removeEntry(entry.id);
      } catch (err) {
        const status = err && err.response ? err.response.status : null;
        if (status !== null && status >= 400 && status < 500 && status !== 401) {
          // Server lehnt ab → Konflikt markieren, Sync trotzdem fortsetzen.
          await markConflict(entry.id, err);
        } else {
          // Netzwerkfehler, 401 (Token abgelaufen) oder 5xx → später erneut.
          break;
        }
      }
    }
  } finally {
    flushing = false;
    emitQueueChange();
  }
}

async function markConflict(id, err) {
  const db = await openDB();
  const detail =
    (err && err.response && err.response.data && err.response.data.detail) ||
    (err && err.message) ||
    "Konflikt";
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const entry = getReq.result;
      if (entry) {
        entry.status = "conflict";
        entry.error = String(detail);
        store.put(entry);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  emitQueueChange();
}

// ---------------------------------------------------------------------------
// Start des Sync-Worker: bei jedem `online`-Event + alle 30 s.
// ---------------------------------------------------------------------------
let syncTimer = null;
export function startOfflineSync() {
  const onOnline = () => flushQueue();
  window.addEventListener("online", onOnline);
  if (!syncTimer) {
    syncTimer = setInterval(() => flushQueue(), 30_000);
  }
  flushQueue();
  return () => {
    window.removeEventListener("online", onOnline);
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  };
}
