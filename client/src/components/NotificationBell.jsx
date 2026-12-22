import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  useAuth,
  fetchNotifications,
  markAllNotificationsRead,
  deleteNotification,
} from "../services/api.ts";
import i18n from "../i18n/de.json";

/**
 * Glocke im Header mit ungelesen-Zähler und Dropdown (Punkt 7).
 * Pollt alle 60 Sekunden; nur wenn eingeloggt.
 */
export default function NotificationBell() {
  const { token } = useAuth();
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const page = await fetchNotifications({ limit: 10 });
      setItems(page.items);
      setUnread(page.unread);
      setError("");
    } catch {
      setError(i18n["notifications.error"]);
    }
  }, [token]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 60000);
    return () => clearInterval(timer);
  }, [load]);

  if (!token) return null;

  const handleMarkAll = async () => {
    try {
      await markAllNotificationsRead();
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
    <div className="fixed top-2 right-2 z-30">
      <button
        id="notification-bell"
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="relative bg-moon-800 text-white rounded p-2 hover:bg-moon-700"
        aria-label={i18n["menu.notifications"]}
      >
        🔔
        {unread > 0 && (
          <span
            id="notification-badge"
            className="absolute -top-1 -right-1 bg-red-600 text-white text-xs rounded-full px-1.5"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          id="notification-dropdown"
          className="absolute right-0 mt-2 w-80 max-h-96 overflow-auto bg-moon-800 text-white rounded shadow-lg border border-moon-600"
        >
          <div className="flex items-center justify-between p-2 border-b border-moon-600">
            <span className="font-semibold">{i18n["notifications.title"]}</span>
            <button
              id="notification-mark-all"
              type="button"
              onClick={handleMarkAll}
              className="text-sm bg-moon-600 hover:bg-moon-500 rounded px-2 py-1"
            >
              {i18n["notifications.markAllRead"]}
            </button>
          </div>
          {error && <p className="p-2 text-red-400 text-sm">{error}</p>}
          {items.length === 0 ? (
            <p className="p-3 text-sm text-moon-200">{i18n["notifications.empty"]}</p>
          ) : (
            <ul>
              {items.map((note) => (
                <li
                  key={note.id}
                  className={`p-2 border-b border-moon-700 text-sm ${note.read ? "opacity-60" : ""}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs text-moon-200">
                        {note.type} · {formatTs(note.ts)}
                      </div>
                      <div className="whitespace-pre-wrap break-words">{note.message}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDelete(note.id)}
                      className="text-xs text-red-300 hover:text-red-200 shrink-0"
                      aria-label={i18n["notifications.delete"]}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="p-2 border-t border-moon-600 text-center">
            <Link
              to="/notifications"
              onClick={() => setOpen(false)}
              className="text-sm text-moon-200 hover:text-white"
            >
              {i18n["notifications.allLink"]}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
