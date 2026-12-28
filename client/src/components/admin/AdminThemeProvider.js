// FILE: client/src/components/admin/AdminThemeProvider.js
"use client";

import { useState, useSyncExternalStore } from "react";
import "./admin-ui.css";

const themeKey = "admin_dark_mode";
function readTheme() {
  try { return localStorage.getItem(themeKey) === "true"; }
  catch { return false; }
}
function watchTheme(notify) {
  window.addEventListener("storage", notify);
  window.addEventListener("admin-theme", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("admin-theme", notify);
  };
}

export default function AdminThemeProvider({ children }) {
  const stored = useSyncExternalStore(watchTheme, readTheme, () => false);
  const [fallback, setFallback] = useState(null);
  const darkMode = fallback ?? stored;
  const toggleDarkMode = () => {
    try {
      localStorage.setItem(themeKey, String(!darkMode));
      setFallback(null);
      window.dispatchEvent(new Event("admin-theme"));
    } catch { setFallback(!darkMode); }
  };

  return (
    <div
      className={`admin-wrapper min-h-screen transition-colors duration-300 ${darkMode ? "dark bg-gray-900 text-gray-100" : "bg-brand-cream text-gray-900"}`}
    >
      {/* Floating Dark Mode Toggle Button */}
      <div className="fixed bottom-6 right-6 z-50">
        <button
          onClick={toggleDarkMode}
          className={`px-4 py-2 rounded-full shadow-lg text-xs font-bold tracking-wider uppercase transition-all flex items-center gap-2 ${
            darkMode
              ? "bg-brand-sand text-gray-950 hover:bg-white"
              : "bg-brand-african text-white hover:bg-brand-coffee"
          }`}
          aria-label="Toggle Admin Dark Mode"
        >
          {darkMode ? "☀️ Light Mode" : "🌙 Dark Mode"}
        </button>
      </div>

      {/* Dark styling now lives in globals.css under ".admin-wrapper.dark" and
          covers the whole panel (sidebar, header, cards, tables, forms). */}
      <div>{children}</div>
    </div>
  );
}
