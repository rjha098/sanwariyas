// FILE: client/src/providers/ToastProvider.js
// PURPOSE: One shared toast for the whole app, built on the existing Toast.js.
// Only ONE toast is shown at a time (a new one replaces the old one), and an
// identical message fired again within 800 ms is ignored (double-click guard).
"use client";

import { createContext, useCallback, useMemo, useRef, useState } from "react";
import Toast from "@/components/ui/Toast";

export const ToastContext = createContext(null);

const DURATION = { success: 3500, info: 4500, error: 6000 };

export function ToastProvider({ children }) {
  const [toast, setToast] = useState({
    id: 0,
    isVisible: false,
    message: "",
    type: "success",
  });
  const idRef = useRef(0);
  const lastRef = useRef({ key: "", at: 0 });

  const hideToast = useCallback(
    () => setToast((t) => ({ ...t, isVisible: false })),
    [],
  );

  const showToast = useCallback((message, type = "success") => {
    if (!message) return;
    const safeType = DURATION[type] ? type : "info";
    const key = `${safeType}:${message}`;
    const now = Date.now();
    if (lastRef.current.key === key && now - lastRef.current.at < 800) return;
    lastRef.current = { key, at: now };
    idRef.current += 1;
    setToast({
      id: idRef.current,
      isVisible: true,
      message: String(message),
      type: safeType,
    });
  }, []);

  const api = useMemo(
    () => ({
      showToast,
      hideToast,
      success: (m) => showToast(m, "success"),
      error: (m) => showToast(m, "error"),
      info: (m) => showToast(m, "info"),
    }),
    [showToast, hideToast],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <Toast
        key={toast.id}
        isVisible={toast.isVisible}
        message={toast.message}
        type={toast.type}
        duration={DURATION[toast.type]}
        onClose={hideToast}
      />
    </ToastContext.Provider>
  );
}
