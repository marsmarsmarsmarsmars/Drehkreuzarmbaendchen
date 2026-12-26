import React, { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../services/api.ts";
import useAppearance from "../hooks/useAppearance.js";
import i18n from "../i18n/de.json";

export default function Sidebar() {
  const location = useLocation();
  const { logout, role } = useAuth();
  const appearance = useAppearance();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(!open);

  // Hide sidebar on login or start page
  if (["/login", "/"].includes(location.pathname)) {
    return null;
  }

  const menuItems = [
    // Rolle „selfservice“ (Punkt 10): nur die eigene Band-Ansicht,
    // Anleitung und Abmeldung – keine Verwaltungsbereiche.
    ...(role === "selfservice"
      ? [
          { label: i18n["menu.selfservice"], to: "/selfservice" },
          { label: i18n["menu.guide"], to: "/guide" },
        ]
      : [
          { label: i18n["menu.bands"], to: "/bands" },
          {
            label: i18n["menu.people"],
            to: "/people",
            // readonly darf nur lesen: Anlegen/Import ausblenden
            children:
              role === "readonly"
                ? []
                : [
                    { label: i18n["menu.people.create"], to: "/people/create" },
                    { label: i18n["menu.people.import"], to: "/people/import" },
                  ],
          },
          { label: i18n["menu.groups"], to: "/groups" },
          // Statistik/Live-Ansicht ist admin/staff vorbehalten (Plan-Entscheidung
          // Runde 5); readonly und selfservice sehen keine Menüeinträge.
          ...(role === "admin" || role === "staff"
            ? [
                { label: i18n["menu.stats"], to: "/stats" },
                { label: i18n["menu.live"], to: "/live" },
              ]
            : []),
          { label: i18n["menu.notifications"], to: "/notifications" },
          {
            label: i18n["menu.settings"],
            to: "/settings",
            children: [
              { label: i18n["settings.ranges"], to: "/settings" },
              // Benutzerverwaltung und Audit-Log sind admin-only (Rolle aus
              // /me, gecacht; das Backend erzwingt es zusätzlich)
              ...(role === "admin" ? [{ label: i18n["menu.users"], to: "/users" }] : []),
              ...(role === "admin" ? [{ label: i18n["menu.audit"], to: "/audit" }] : []),
            ],
          },
          { label: i18n["menu.guide"], to: "/guide" },
        ]),
  ];

  return (
    <>
      {/* Hamburger for mobile */}
      <button
        id="menu-toggle"
        className="md:hidden p-2 fixed top-2 left-2 z-20 bg-moon-700 text-white rounded"
        onClick={toggle}
        aria-label={i18n["menu.open"]}
      >
        ☰
      </button>
      {/* Sidebar */}
      <nav
        id="sidebar"
        className={`fixed inset-y-0 left-0 bg-moon-800 dark:bg-slate-900 text-white w-64 transform ${open ? "translate-x-0" : "-translate-x-full"} md:translate-x-0 transition-transform duration-200 ease-in-out z-10`}
      >
        <div className="p-4 border-b border-moon-600">
          {/* Logo/Grafik: skinunabhängig einbindbar (Einstellungen →
              Erscheinungsbild), z. B. DLRG-Logo-Generator-URL */}
          {appearance.logoUrl && (
            <img
              id="sidebar-logo"
              src={appearance.logoUrl}
              alt={i18n["appearance.logo"]}
              className="max-h-14 w-auto mb-2 rounded bg-white p-1"
              loading="lazy"
            />
          )}
          <h2 className="text-lg font-bold">{i18n["app.title"]}</h2>
        </div>
        <ul className="mt-2">
          {menuItems.map((item) => (
            <React.Fragment key={item.to + "-" + item.label}>
              <li className="px-4 py-2 hover:bg-moon-700">
                <Link to={item.to} onClick={() => setOpen(false)}>{item.label}</Link>
              </li>
              {item.children && item.children.map((child) => (
                <li key={child.to} className="pl-8 pr-4 py-1 hover:bg-moon-700 text-sm text-gray-300">
                  <Link to={child.to} onClick={() => setOpen(false)}>{child.label}</Link>
                </li>
              ))}
            </React.Fragment>
          ))}
          <li className="px-4 py-2 mt-4 border-t border-moon-600">
            <button onClick={logout} className="w-full text-left hover:bg-moon-700">
              {i18n["menu.logout"]}
            </button>
          </li>
        </ul>
      </nav>
    </>
  );
}
