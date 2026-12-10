import axios from "axios";
import { useState, useEffect } from "react";

// ---------------------------------------------------------------------------
// Axios instance – base URL will be proxied by Vite dev server to FastAPI
// ---------------------------------------------------------------------------
export const api = axios.create({
  baseURL: "/api",
});

// Attach JWT token to every request if present
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("access_token");
  if (token) {
    config.headers = config.headers ?? {};
    config.headers["Authorization"] = `Bearer ${token}`;
  }
  return config;
});

// ---------------------------------------------------------------------------
// Simple auth hook – provides token and login / logout helpers
// ---------------------------------------------------------------------------
// Zentrale Auth-Quelle: localStorage + eine Listener-Liste, damit jede
// useAuth()-Instanz (App, Login, Sidebar) nach Login/Logout neu rendert.
// Ohne dieses Abonnement würde z. B. die App nach dem Login nicht merken,
// dass das Token gesetzt wurde, und die Route /dashboard würde auf /login
// umleiten (stale token im App-Closure).
type AuthListener = () => void;
const authListeners: AuthListener[] = [];
function emitAuthChange() {
  for (const l of authListeners.slice()) l();
}

export function useAuth() {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener: AuthListener = () => bump((n) => n + 1);
    authListeners.push(listener);
    return () => {
      const i = authListeners.indexOf(listener);
      if (i >= 0) authListeners.splice(i, 1);
    };
  }, []);
  const token = localStorage.getItem("access_token");

  const login = async (username: string, password: string) => {
    const form = new URLSearchParams();
    form.append("username", username);
    form.append("password", password);
    const response = await api.post("/login", form, {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    const access_token = response.data.access_token;
    localStorage.setItem("access_token", access_token);
    emitAuthChange();
  };

  const logout = () => {
    localStorage.removeItem("access_token");
    emitAuthChange();
  };

  return { token, login, logout };
}

// ---------------------------------------------------------------------------
// Helper functions for the UI (bands, issue, return, export, ranges, persons)
// ---------------------------------------------------------------------------
export const fetchBands = async () => {
  const res = await api.get("/bands");
  return res.data;
};

export const issueBand = async (bandId: number, personName: string) => {
  await api.post(`/bands/${bandId}/issue`, { person_name: personName });
};

export const returnBand = async (bandId: number) => {
  await api.post(`/bands/${bandId}/return`);
};

export const exportData = async (format: "json" | "csv" = "json") => {
  const res = await api.get("/export", { params: { format } });
  return res.data;
};

export const fetchRanges = async () => {
  const res = await api.get("/ranges");
  return res.data;
};

export const createRange = async (rangeStart: number, rangeEnd: number, createBands: boolean = true) => {
  const res = await api.post("/ranges", {
    range_start: rangeStart,
    range_end: rangeEnd,
  });
  const range = res.data;
  if (createBands) {
    for (let n = rangeStart; n <= rangeEnd; n++) {
      try {
        await api.post("/bands", { number: n, range_id: range.id });
      } catch {
        // Band-Nummer könnte bereits vergeben sein – überspringen
      }
    }
  }
  return range;
};

export const createPerson = async (name: string, email?: string) => {
  const res = await api.post("/persons", { name, email: email || undefined });
  return res.data;
};
