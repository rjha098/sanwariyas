// FILE: client/src/providers/AuthProvider.js
"use client";

import {
  useState,
  useEffect,
  useCallback,
  createContext,
  useMemo,
} from "react";
import { useAnalytics } from "@/components/layout/CookieSettings";
import { usePathname } from "next/navigation";
import api, {
  unifiedLogin,
  verifyOTP,
  checkAuthSession,
  customerSignup,
  authLogout,
} from "@/lib/api";

import { activeRole, tokenStorage } from "@/lib/tokenStorage";
import {
  releaseThisDevice,
  syncPushSession,
  rememberPendingRelease,
  retryPendingRelease,
} from "@/lib/pushClient";

export const AuthContext = createContext(null);

const CACHE_KEY = "sanwariyas_session_verified";
const USER_KEY = "sanwariyas_user";
const CACHE_TTL_MS = 60 * 1000;

// Request Promise Deduplication with TTL Safety
let activeSessionValidationPromise = null;
let activeValidationTimeout = null;

//  ENTERPRISE FIX: Protect against LocalStorage XSS Poisoning
const decodeJWTPayload = (token) => {
  try {
    const base64Url = token.split(".")[1];
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(window.atob(base64));
  } catch (e) {
    return null;
  }
};

export function AuthProvider({ children }) {
  const [token, setToken] = useState(null);
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);

  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [otpPending, setOtpPending] = useState(false);
  const [emailHint, setEmailHint] = useState("");
  const [devOtp, setDevOtp] = useState("");
  const [otpRole, setOtpRole] = useState("");
  const [otpIdentifier, setOtpIdentifier] = useState("");
  const [otpError, setOtpError] = useState("");
  const [verifyingOtp, setVerifyingOtp] = useState(false);

  const [signupError, setSignupError] = useState("");
  const [signingUp, setSigningUp] = useState(false);
  const [signupDone, setSignupDone] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  // ── Restore session on page load ─────────
  useEffect(() => {
    let isMounted = true;
    // Coalesce Strict Mode mounts before reading the cache or starting validation.
    queueMicrotask(() => {
      if (!isMounted) return;
      const savedToken = tokenStorage.get();
      let savedUserStr;
      try { savedUserStr = savedToken && localStorage.getItem(USER_KEY); }
      catch { setAuthChecking(false); return; }

      if (savedToken && !activeRole(decodeJWTPayload(savedToken)?.role)) {
        tokenStorage.clear();
        try { localStorage.removeItem(USER_KEY); } catch {}
        try { sessionStorage.removeItem(CACHE_KEY); } catch {}
        syncPushSession(null);
        setAuthChecking(false);
        return;
      }
      if (!savedToken) {
        syncPushSession(null);
        if (isMounted) setAuthChecking(false);
        return;
      }

      if (savedUserStr) {
        try {
          const parsedUser = JSON.parse(savedUserStr);
          const decodedToken = decodeJWTPayload(savedToken);

          // XSS Verification: Local user object MUST match signed JWT claims
          if (
            !decodedToken ||
            decodedToken.role !== parsedUser.role ||
            decodedToken.email !== parsedUser.email ||
            !decodedToken.sessionId ||
            (decodedToken.id || null) !== (parsedUser.id || parsedUser._id || null)
          ) {
            throw new Error("Local cache poisoned or mismatched with JWT.");
          }

          setToken(savedToken);
          setUser(parsedUser);

          let lastVerified;
          try { lastVerified = sessionStorage.getItem(CACHE_KEY); } catch {}
          if (
            lastVerified &&
            Date.now() - parseInt(lastVerified, 10) < CACHE_TTL_MS
          ) {
            if (isMounted) setAuthChecking(false);
            return;
          }
        } catch (e) {
          tokenStorage.clear();
          try { localStorage.removeItem(USER_KEY); } catch {}
        }
      }

      // Safe Promise Deduplication with TTL
      // Safe Promise Deduplication with TTL
      if (!activeSessionValidationPromise) {
        // Bootstraps session natively relying on the secure Cookie instead of purely saved token
        activeSessionValidationPromise = checkAuthSession().finally(() => {
          activeSessionValidationPromise = null;
          if (activeValidationTimeout) clearTimeout(activeValidationTimeout);
        });

        activeValidationTimeout = setTimeout(() => {
          activeSessionValidationPromise = null;
        }, 10000);
      }

      activeSessionValidationPromise
        .then((data) => {
          if (!isMounted || tokenStorage.get() !== savedToken) return;
          const sid = decodeJWTPayload(savedToken)?.sessionId;
          if (data?.success && activeRole(data.user?.role) && sid && sid === decodeJWTPayload(data.token)?.sessionId) {
            tokenStorage.set(data.token);
            localStorage.setItem(USER_KEY, JSON.stringify(data.user));
            try { sessionStorage.setItem(CACHE_KEY, Date.now().toString()); } catch {}
            setToken(data.token);
            setUser(data.user);
          } else {
            setToken(null);
            setUser(null);
            tokenStorage.clear();
            try { localStorage.removeItem(USER_KEY); } catch {}
          }
        })
        .catch((err) => {
          if (!isMounted || tokenStorage.get() !== savedToken) return;
          if (
            err.isLocalPreflightReject ||
            err.response?.status === 401 ||
            err.response?.status === 403
          ) {
            tokenStorage.clear();
            try { localStorage.removeItem(USER_KEY); } catch {}
            setToken(null);
            setUser(null);
          }
        })
        .finally(() => {
          if (isMounted) setAuthChecking(false);
        });

    });
    return () => {
      isMounted = false;
    };
  }, []);

  // Listen for background token refreshes from api.js

  useEffect(() => {
    const handleTokenRefresh = (e) => {
      const claims = decodeJWTPayload(e.detail);
      if (!activeRole(claims?.role)) {
        if (tokenStorage.get() === e.detail) tokenStorage.clear();
        return;
      }
      setToken(e.detail);
      if (claims?.email) {
        setUser((prev) => {
          if (
            !prev ||
            (prev.email === claims.email && prev.name === claims.name)
          ) {
            return prev;
          }
          const next = {
            ...prev,
            email: claims.email,
            name: claims.name ?? prev.name,
          };
          try {
            localStorage.setItem(USER_KEY, JSON.stringify(next));
          } catch (err) {}
          return next;
        });
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("auth:token_refreshed", handleTokenRefresh);
      return () =>
        window.removeEventListener("auth:token_refreshed", handleTokenRefresh);
    }
  }, []);

  useEffect(() => {
    const endSession = () => {
      setToken(null);
      setUser(null);
      syncPushSession(null);
      window.dispatchEvent(new Event("sanwariyas:cart-clear"));
      try {
        for(const key of Object.keys(sessionStorage))
          if(key.startsWith("sw.checkout.")) sessionStorage.removeItem(key);
      } catch { /* storage unavailable */ }
      for (const key of [CACHE_KEY, "sanwariyas_buynow", "sanwariyas_buynow_order"])
        try { sessionStorage.removeItem(key); } catch {}
    };
    const handleStorageChange = (e) => {
      if (e.key !== null && !["sanwariyas_token", USER_KEY].includes(e.key)) return;
      const current = tokenStorage.get();
      if (!current) return endSession();
      const claims = decodeJWTPayload(current);
      let stored;
      try { stored = JSON.parse(localStorage.getItem(USER_KEY)); } catch {}
      if (!claims?.sessionId || !activeRole(claims.role) || !stored || claims.email !== stored.email ||
          claims.role !== stored.role || (claims.id || null) !== (stored.id || stored._id || null))
        return endSession();
      if (token && decodeJWTPayload(token)?.sessionId !== claims.sessionId) endSession();
      setToken(current);
      setUser(stored);
    };
    window.addEventListener("sanwariyas:session-ended", endSession);
    window.addEventListener("storage", handleStorageChange);
    return () => {
      window.removeEventListener("sanwariyas:session-ended", endSession);
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [token]);

  const login = useCallback(async (identifier, password) => {
    setLoggingIn(true);
    setLoginError("");
    setSignupError("");
    setSignupDone(false);

    try {
      const data = await unifiedLogin({ identifier, password });

      if (data.requires2FA) {
        setOtpPending(true);
        setOtpRole(data.role || "admin");
        setOtpIdentifier(identifier);
        setEmailHint(data.emailHint || "");
        setDevOtp(data.devOtp || "");
        return { success: true, requires2FA: true };
      }

      if (data && data.success && data.token && data.user) {
        tokenStorage.set(data.token);
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        try { sessionStorage.setItem(CACHE_KEY, Date.now().toString()); } catch {}
        setToken(data.token);
        setUser(data.user);
        return {
          success: true,
          requires2FA: false,
          role: data.user.role,
          token: data.token,
          user: data.user,
        };
      } else {
        throw new Error("Invalid authentication response received.");
      }
    } catch (err) {
      const message =
        err.response?.data?.message ||
        err.message ||
        "Login failed. Please check your credentials.";
      setLoginError(message);
      return { success: false, error: message, retryAfterSeconds: err.retryAfterSeconds };
    } finally {
      setLoggingIn(false);
    }
  }, []);

  const submitOtp = useCallback(
    async (otp) => {
      setVerifyingOtp(true);
      setOtpError("");
      try {
        const data = await verifyOTP({
          otp,
          role: otpRole || "admin",
          identifier: otpIdentifier,
        });

        if (data && data.success && data.token && data.user) {
          tokenStorage.set(data.token);
          localStorage.setItem(USER_KEY, JSON.stringify(data.user));
          try { sessionStorage.setItem(CACHE_KEY, Date.now().toString()); } catch {}
          setToken(data.token);
          setUser(data.user);

          setOtpPending(false);
          setOtpRole("");
          setOtpIdentifier("");
          setDevOtp("");
          return { success: true, role: data.user.role };
        } else {
          throw new Error("Invalid backend token response.");
        }
      } catch (err) {
        const message =
          err.response?.data?.message || "Invalid OTP. Please try again.";
        setOtpError(message);
        return { success: false, error: message, retryAfterSeconds: err.retryAfterSeconds };
      } finally {
        setVerifyingOtp(false);
      }
    },
    [otpRole, otpIdentifier],
  );

  const cancelOtp = useCallback(() => {
    setOtpPending(false);
    setOtpError("");
    setEmailHint("");
    setDevOtp("");
    setOtpRole("");
    setOtpIdentifier("");
  }, []);

  const signup = useCallback(async (formData) => {
    setSigningUp(true);
    setSignupError("");
    setSignupDone(false);
    try {
      await customerSignup(formData);
      setSignupDone(true);
      return { success: true };
    } catch (err) {
      const message =
        err.response?.data?.message || "Signup failed. Please try again.";
      // `errors` = field-wise messages from the backend validator
      // ({ email: "...", phone: "..." }) so the form can show each one
      // right next to its field.
      const fieldErrors = err.response?.data?.errors || null;
      // When the backend gave field-wise errors the form shows them next
      // to the fields, so we skip the generic toast for those.
      if (!fieldErrors) setSignupError(message);
      return { success: false, error: message, fieldErrors };
    } finally {
      setSigningUp(false);
    }
  }, []);

  // Store a finished session exactly like the normal customer login does.
  const applySession = useCallback((data) => {
    try {
      tokenStorage.set(data.token);
      if (tokenStorage.get() !== data.token) throw new Error();
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    } catch {
      if (tokenStorage.get() === data.token) tokenStorage.clear();
      authLogout(data.token).catch(() => {});
      throw new Error("Allow site storage to stay signed in, then retry.");
    }
    try { sessionStorage.setItem(CACHE_KEY, Date.now().toString()); } catch {}
    setToken(data.token);
    setUser(data.user);
  }, []);

  // Google step 1: send Google's ID token; the backend verifies it.
  // Returns { needsProfile, signupToken, profile } for a first-time user,
  // or { success, role } when an existing Google user is signed in.
  const googleLogin = useCallback(
    async (credential) => {
      setGoogleBusy(true);
      setLoginError("");
      try {
        const res = await api.post("/auth/google", { credential }, { skipRateLimitRetry: true });
        const data = res.data;
        if (data?.needsProfile) {
          return {
            success: true,
            needsProfile: true,
            signupToken: data.signupToken,
            profile: data.profile,
          };
        }
        if (data?.success && data.token && data.user) {
          applySession(data);
          return { success: true, role: data.user.role };
        }
        throw new Error("Invalid authentication response received.");
      } catch (err) {
        // A password account already uses this email: the backend asks the
        // person to confirm ownership with that account's password.
        if (err.response?.data?.code === "GOOGLE_LINK_REQUIRED") {
          return {
            success: false,
            needsLink: true,
            linkToken: err.response.data.linkToken,
          };
        }
        const message =
          err.response?.data?.message ||
          err.userMessage || err.message ||
          "Google sign-in failed. Please try again.";
        setLoginError(message);
        return { success: false, error: message };
      } finally {
        setGoogleBusy(false);
      }
    },
    [applySession],
  );

  // Connect Google to an EXISTING password account (password = proof).
  const googleLinkExisting = useCallback(
    async (linkToken, password) => {
      setGoogleBusy(true);
      try {
        const res = await api.post(
          "/auth/google/link-existing",
          { linkToken, password },
          { skipRateLimitRetry: true },
        );
        const data = res.data;
        if (data?.success && data.token && data.user) {
          applySession(data);
          return { success: true, role: data.user.role };
        }
        throw new Error("Invalid authentication response received.");
      } catch (err) {
        const d = err.response?.data || {};
        return {
          success: false,
          error: d.message || err.message || "Could not connect Google.",
          attemptsLeft: d.attemptsLeft,
          retryAfterSeconds: d.retryAfterSeconds,
        };
      } finally {
        setGoogleBusy(false);
      }
    },
    [applySession],
  );

  const googleComplete = useCallback(
    async (payload) => {
      setGoogleBusy(true);
      try {
        const res = await api.post("/auth/google/complete", payload, { skipRateLimitRetry: true });
        const data = res.data;
        if (data?.success && data.token && data.user) {
          applySession(data);
          return { success: true, role: data.user.role };
        }
        throw new Error("Invalid authentication response received.");
      } catch (err) {
        const message =
          err.response?.data?.message ||
          err.message ||
          "Could not create your account. Please try again.";
        const fieldErrors = err.response?.data?.errors || null;
        if (!fieldErrors) setLoginError(message);
        return { success: false, error: message, fieldErrors };
      } finally {
        setGoogleBusy(false);
      }
    },
    [applySession],
  );

  const logout = useCallback(() => {
    const saved = tokenStorage.get();
    if (saved && (!token || saved === token)) {
      syncPushSession(null);
      authLogout(saved).catch(() => {});
      releaseThisDevice().then((endpoint) => {
        if (!tokenStorage.get() && endpoint) rememberPendingRelease(endpoint);
      }).catch(() => {});
    }
    if (saved && token && saved !== token) return;
    tokenStorage.clear();
    setToken(null);
    setUser(null);
    setLoginError("");
    setOtpError("");
    setOtpPending(false);
    setOtpRole("");
    setOtpIdentifier("");
    setDevOtp("");
    setSignupError("");
    setSignupDone(false);
  }, [token]);

  // Keep the push service worker told about who is signed in (covers login, restored
  // sessions and switching accounts). Only a signed-in user is announced here; the explicit
  // "logged out" record is written by logout() above, so a page reload can never wrongly mark
  // a signed-in browser as logged out.
  useEffect(() => {
    if (!token || !user) return;
    syncPushSession(user);
  }, [token, user]);

  useEffect(() => {
    retryPendingRelease();
  }, []);

  const contextValue = useMemo(
    () => ({
      token,
      user,
      authChecking,
      isAuthenticated: !!token && !!user,
      isAdmin: user?.role === "admin",
      isStaff: user?.role === "staff",
      isCustomer: user?.role === "customer",
      login,
      loginError,
      setLoginError,
      loggingIn,
      otpPending,
      emailHint,
      devOtp,
      otpError,
      verifyingOtp,
      submitOtp,
      cancelOtp,
      signup,
      signupError,
      setSignupError,
      signingUp,
      signupDone,
      googleLogin,

      googleComplete,
      googleLinkExisting,
      applyAuthSession: applySession,
      googleBusy,
      logout,
    }),

    [
      token,
      user,
      authChecking,
      loginError,
      loggingIn,
      otpPending,
      emailHint,
      devOtp,
      otpError,
      verifyingOtp,
      signupError,
      signingUp,
      signupDone,
      login,
      submitOtp,
      cancelOtp,
      signup,
      googleLogin,
      googleComplete,
      googleLinkExisting,
      applySession,
      googleBusy,
      logout,
    ],
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
      {!authChecking && <Activity token={token} role={user?.role} />}
    </AuthContext.Provider>
  );
}

let tabId;
let sequence = 0;
function Activity({ token, role }) {
  const path = usePathname();
  const slug = path?.match(/^\/products\/([^/]+)\/?$/)?.[1] || "";
  const team = role === "admin" || role === "staff";
  const analytics = useAnalytics();
  const countVisitors = analytics && (/^\/(products|lookbook|about|blog|faq)(\/|$)/.test(path) || path === "/");
  const [info, setInfo] = useState(null);
  const [dismissed, dismiss] = useState("");

  useEffect(() => {
    if (!team && !countVisitors) return;
    let stopped = false, active = false, timer, last = 0;
    const interval = team ? 60000 : 25000;
    const headers = token ? { Authorization: "Bearer " + token } : {};
    let browser;
    if (!team) {
      try {
        tabId ||= crypto.randomUUID();
        const key = "sanwariyas_presence";
        if (!localStorage.getItem(key)) localStorage.setItem(key, crypto.randomUUID());
        browser = localStorage.getItem(key);
      } catch {
        // No stable browser key. Do not inflate counts by inventing a new viewer per tab.
        if (!token) return;
      }
    }
    const report = (leave = false) => {
      clearTimeout(timer);
      if (leave && !active) return;
      active = !leave;
      last = ++sequence;
      const current = last;
      if (leave) {
        if (browser) {
          fetch(api.defaults.baseURL + "/auth/heartbeat", {
            method: "POST", keepalive: true, credentials: "omit",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ presence: { browser, tab: tabId, sequence: current, leave: true } }),
          }).catch(() => {});
        }
        return;
      }
      const payload = browser ? { presence: {
        browser, tab: tabId, sequence: current, slug,
      } } : {};
      api.post("/auth/heartbeat", payload, { headers, timeout: 10000, skipRateLimitRetry: true })
        .then(({ data }) => {
          if (!stopped && current === last && browser)
            setInfo({ path, token, data });
        })
        .catch(() => { if (!stopped && current === last) setInfo(null); });
      timer = setTimeout(() => report(), interval);
    };
    const hide = () => { report(true); if (!stopped) setInfo(null); };
    const sync = () => {
      if (document.hidden) hide();
      else if (!active) report();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", sync);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", sync);
      report(true);
    };
  }, [path, slug, team, token, countVisitors]);

  if (!path || team) return null;
  const others = countVisitors && slug && info?.path === path && info.token === token && dismissed !== path
    ? info.data.others : 0;
  const message = others === 1 ? "Someone else is viewing this product." :
    others > 1 ? others + " other people are viewing this product." : "";
  return (
    <>
      {message && (
        <aside className="pointer-events-none fixed left-3 sm:left-6 z-30 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-brand-terracotta/20 bg-white/95 text-brand-coffee shadow-md flex items-center gap-2 pl-4 pr-1 text-xs font-sans"
          style={{ bottom: "calc(5.5rem + env(safe-area-inset-bottom))" }}>
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-emerald-700" />
          <span role="status">{message}</span>
          <button className="pointer-events-auto w-10 h-11 text-lg" type="button" aria-label="Dismiss activity" onClick={() => dismiss(path)}>×</button>
        </aside>
      )}
    </>
  );
}
