import React, { useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import Login from "./components/Login.jsx";
import SetupAdmin from "./components/SetupAdmin.jsx";
import Dashboard from "./components/Dashboard.jsx";
import Sidebar from "./components/Sidebar.jsx";
import Bands from "./components/Bands.jsx";
import Guide from "./components/Guide.jsx";
import People from "./components/People.jsx";
import PeopleCreate from "./components/PeopleCreate.jsx";
import PeopleImport from "./components/PeopleImport.jsx";
import Groups from "./components/Groups.jsx";
import Settings from "./components/Settings.jsx";
import PersonEdit from "./components/PersonEdit.jsx";
import UsersList from "./components/UsersList.jsx";
import UserCreate from "./components/UserCreate.jsx";
import UserEdit from "./components/UserEdit.jsx";
import AuditLog from "./components/AuditLog.jsx";
import SelfService from "./components/SelfService.jsx";
import Stats from "./components/Stats.jsx";
import Live from "./components/Live.jsx";
import Notifications from "./components/Notifications.jsx";
import NotificationBell from "./components/NotificationBell.jsx";
import GlobalSearch from "./components/GlobalSearch.jsx";
import ThemeToggle from "./components/ThemeToggle.jsx";
import ShortcutsOverlay from "./components/ShortcutsOverlay.jsx";
import OfflineBanner from "./components/OfflineBanner.jsx";
import useHotkeys from "./hooks/useHotkeys.js";
import useAppearance from "./hooks/useAppearance.js";
import { applyTheme } from "./components/ThemeToggle.jsx";
import { loadAppearance } from "./services/appearance.js";
import { useAuth } from "./services/api.ts";
import { startOfflineSync } from "./services/offlineQueue.js";

export default function App() {
  const { token, role } = useAuth();
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Erscheinungsbild (Skin/Logo/Umgebungs-Badge): öffentlich von der API,
  // skinunabhängig – das Badge macht Test- vom Produktivsystem unterscheidbar.
  const appearance = useAppearance();

  // Theme früh anwenden (Runde 6, Punkt 38), damit beim ersten Rendern
  // keine falsche Farbigkeit aufblitzt.
  React.useEffect(() => {
    let mode = "auto";
    try {
      mode = localStorage.getItem("theme") || "auto";
    } catch {
      /* ignorieren */
    }
    applyTheme(mode);
  }, []);

  // Erscheinungswerte vom Server laden (Cache deckt den ersten Render ab).
  React.useEffect(() => {
    loadAppearance();
  }, []);

  // Offline-Sync-Worker starten (Runde 7, Punkt 35): bei jedem online-Event
  // und alle 30 s wird die Warteschlange an die API gesendet.
  React.useEffect(() => startOfflineSync(), []);

  // Tastaturkürzel (Punkt 39): ? öffnet das Kürzel-Overlay.
  useHotkeys({ onHelp: () => setShowShortcuts(true) });

  return (
    <div className="flex h-screen">
      {/* Umgebungs-Badge: z. B. „TESTSYSTEM“ – prominent über der gesamten
          App (auch auf der Anmeldeseite), damit Test- und Produktivsystem
          auf einen Blick unterscheidbar sind. Leer = kein Badge. */}
      {appearance.envBadge && (
        <div
          id="env-badge"
          className="fixed top-0 left-1/2 -translate-x-1/2 z-50 bg-yellow-400 text-black font-bold tracking-wide px-4 py-1 rounded-b-lg shadow-lg border-x-2 border-b-2 border-black"
        >
          {appearance.envBadge}
        </div>
      )}
      <Sidebar />
      {token && <NotificationBell />}
      {token && (
        <div className="fixed top-2 right-14 z-30 flex items-center gap-2">
          <GlobalSearch />
          <ThemeToggle />
        </div>
      )}
      {showShortcuts && <ShortcutsOverlay onClose={() => setShowShortcuts(false)} />}
      <div className="flex-1 min-w-0 overflow-auto p-4 md:ml-64">
        {token && <OfflineBanner />}
        <Routes>
          <Route path="/" element={<Login />} />
          <Route path="/login" element={<Login />} />
          <Route path="/setup" element={<SetupAdmin />} />
          <Route path="/dashboard" element={token ? <Dashboard /> : <Navigate to="/login" replace />} />
          <Route path="/bands" element={token ? <Bands /> : <Navigate to="/login" replace />} />
          <Route path="/guide" element={token ? <Guide /> : <Navigate to="/login" replace />} />
          <Route path="/people" element={token ? <People /> : <Navigate to="/login" replace />} />
          <Route path="/people/create" element={token ? <PeopleCreate /> : <Navigate to="/login" replace />} />
          <Route path="/people/import" element={token ? <PeopleImport /> : <Navigate to="/login" replace />} />
          <Route path="/people/:personId/edit" element={token ? <PersonEdit /> : <Navigate to="/login" replace />} />
          <Route path="/groups" element={token ? <Groups /> : <Navigate to="/login" replace />} />
          <Route path="/stats" element={token && (role === "admin" || role === "staff") ? <Stats /> : <Navigate to={token ? "/dashboard" : "/login"} replace />} />
          <Route path="/live" element={<Live />} />
          <Route path="/notifications" element={token ? <Notifications /> : <Navigate to="/login" replace />} />
          <Route path="/settings" element={token ? <Settings /> : <Navigate to="/login" replace />} />
          <Route path="/selfservice" element={token ? <SelfService /> : <Navigate to="/login" replace />} />
          <Route
            path="/audit"
            element={
              token && role === "admin" ? (
                <AuditLog />
              ) : (
                <Navigate to={token ? "/dashboard" : "/login"} replace />
              )
            }
          />
          <Route path="/users" element={token ? <UsersList /> : <Navigate to="/login" replace />} />
          <Route path="/users/create" element={token ? <UserCreate /> : <Navigate to="/login" replace />} />
          <Route path="/users/:userId/edit" element={token ? <UserEdit /> : <Navigate to="/login" replace />} />
          <Route path="*" element={<Navigate to={token ? "/dashboard" : "/login"} replace />} />
        </Routes>
      </div>
    </div>
  );
}

