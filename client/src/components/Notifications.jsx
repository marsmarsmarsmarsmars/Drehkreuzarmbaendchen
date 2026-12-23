import React, { useCallback, useEffect, useState } from "react";
import {
  useAuth,
  fetchNotifications,
  markAllNotificationsRead,
  deleteNotification,
} from "../services/api.ts";
import i18n from "../i18n/de.json";
import EmptyState from "./EmptyState.jsx";

/**
 * Benachrichtigungshistorie (Punkt 7): alle Benachrichtigungen,
 * Filter „nur ungelesene“, alles-lesen, einzeln löschen.
 */
export default function Notifications() {
  const { token } = useAuth();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [unread, setUnread] = useState(0);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const page = await fetchNotifications({ unread: unreadOnly, limit: 100 });
      setItems(page.items);
      setTotal(page.total);
      setUnread(page.unread);
      setError("");
    } catch {
      setError(i18n["notifications.error"]);
    }
  }, [token, unreadOnly]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 60000);
    return () => clearInterval(timer);
  }, [load]);

  if (!token) return null;

  const handleMarkAll = async () => {
    try {
      await markAllNotificationsRead();
      setMessage(i18n["notifications.markAllDone"]);
      await load();
    } catch {
      setError(i18n["notifications.error"]);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteNotification(id);
      await load();
    } catch {
      setError(i18n["notifications.error"]);
    }
  };

  const formatTs = (ts) => {
    try {
      return new Date(ts + (ts.endsWith("Z") ? "" : "Z")).toLocaleString("de-DE");
    } catch {
      return ts;
    }
  };

  return (
    <div className="p-6 w-full max-w-4xl">
      <h2 className="text-2xl font-bold mb-2">{i18n["notifications.title"]}</h2>
      <p className="text-sm text-moon-200 mb-4">{i18n["notifications.intro"]}</p>

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <label className="flex items-center gap-2">
          <input
            id="notifications-unread-only"
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => setUnreadOnly(e.target.checked)}
            className="w-4 h-4"
          />
          <span>{i18n["notifications.filterUnread"]}</span>
        </label>
        <button
          id="notifications-mark-all"
          type="button"
          onClick={handleMarkAll}
          className="bg-moon-600 hover:bg-moon-500 text-white py-1 px-3 rounded"
        >
          {i18n["notifications.markAllRead"]}
        </button>
        <button
          id="notifications-refresh"
          type="button"
          onClick={load}
          className="bg-moon-700 hover:bg-moon-600 text-white py-1 px-3 rounded"
        >
          {i18n["notifications.refresh"]}
        </button>
        <span className="text-sm text-moon-200">
          {i18n["notifications.countInfo"]
            .replace("{total}", String(total))
            .replace("{unread}", String(unread))}
        </span>
      </div>

      {error && <p className="mb-3 text-red-400">{error}</p>}
      {message && <p className="mb-3 text-green-400">{message}</p>}

      {items.length === 0 ? (
        <EmptyState icon="🔔" text={i18n["notifications.empty"]} />
      ) : (
        <ul className="space-y-2">
          {items.map((note) => (
            <li
              key={note.id}
              className={`bg-moon-800 rounded p-3 ${note.read ? "opacity-60" : ""}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-moon-200 mb-1">
                    {note.type} · {formatTs(note.ts)}
                  </div>
                  <div className="whitespace-pre-wrap break-words">{note.message}</div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(note.id)}
                  className="text-sm text-red-300 hover:text-red-200 shrink-0"
                >
                  {i18n["notifications.delete"]}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
