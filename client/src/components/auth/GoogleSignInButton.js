// FILE: client/src/components/auth/GoogleSignInButton.js
// PURPOSE: "Continue with Google" button (Google Identity Services).
// Renders nothing unless NEXT_PUBLIC_GOOGLE_CLIENT_ID is set, so the login
// page keeps working exactly as before until Google is configured.
"use client";

import { useEffect, useRef, useState } from "react";

const GSI_SRC = "https://accounts.google.com/gsi/client";
const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() || "";

let gsiPromise = null;
const loadGsi = () => {
  if (typeof window === "undefined") return Promise.reject(new Error("ssr"));
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!gsiPromise) {
    gsiPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = GSI_SRC;
      s.async = true;
      s.defer = true;
      const fail = () => {
        clearTimeout(timer);
        s.remove();
        gsiPromise = null;
        reject(new Error("Google sign-in unavailable"));
      };
      const timer = setTimeout(fail, 12000);
      s.referrerPolicy = "no-referrer";
      s.onload = () => {
        if (!window.google?.accounts?.id) return fail();
        clearTimeout(timer);
        resolve();
      };
      s.onerror = fail;
      document.head.appendChild(s);
    });
  }
  return gsiPromise;
};

export default function GoogleSignInButton({ onCredential, disabled = false }) {
  const boxRef = useRef(null);
  const cbRef = useRef(onCredential);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // Keep the latest callback without re-initialising Google every render.
  useEffect(() => {
    cbRef.current = disabled ? null : onCredential;
  }, [onCredential, disabled]);

  useEffect(() => {
    if (!CLIENT_ID || !attempt) return undefined;
    let cancelled = false, submitting = false;
    const box = boxRef.current;

    loadGsi()
      .then(() => {
        if (cancelled || !boxRef.current) return;
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          auto_select: false,
          callback: async (resp) => {
            if (cancelled || submitting || !cbRef.current) return;
            if (!resp?.credential) { setFailed(true); return; }
            submitting = true;
            try { await cbRef.current(resp.credential); }
            catch { if (!cancelled) setFailed(true); }
            finally { submitting = false; }
          },
          ux_mode: "popup",
        });
        box.replaceChildren();
        const width = Math.min(
          400,
          Math.max(200, Math.floor(boxRef.current.offsetWidth || 320)),
        );
        window.google.accounts.id.renderButton(boxRef.current, {
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "rectangular",
          width,
        });
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) { setLoading(false); setFailed(true); }
      });

    return () => {
      cancelled = true;
      box?.replaceChildren();
    };
  }, [attempt]);

  if (!CLIENT_ID) return null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3" aria-hidden="true">
        <span className="flex-1 h-px bg-brand-lightgold/40" />
        <span className="font-sans text-[10px] tracking-[0.2em] uppercase text-brand-mud">
          or
        </span>
        <span className="flex-1 h-px bg-brand-lightgold/40" />
      </div>
      {failed && <p role="alert" className="text-sm text-red-800">
        Google sign-in did not finish. Allow pop-ups and retry, or use email sign-in.
      </p>}
      {(!attempt || failed) && <button type="button" disabled={disabled}
        className="w-full rounded-lg border border-brand-coffee px-4 py-3 text-sm text-brand-coffee"
        onClick={() => { setLoading(true); setFailed(false); setAttempt(n => n + 1); }}>
        {failed ? "Retry Google sign-in" : "Continue with Google"}
      </button>}
      {loading && <p role="status" className="text-sm">Loading Google sign-in…</p>}
      <div
        style={!attempt || failed ? { display: "none" } : undefined}
        ref={boxRef}
        className={`w-full flex justify-center min-h-[44px] ${
          disabled ? "pointer-events-none opacity-50" : ""
        }`}
      />
    </div>
  );
}