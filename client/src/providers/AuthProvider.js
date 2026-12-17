// FILE: client/src/providers/AuthProvider.js
"use client";

import {
  useState,
  useEffect,
  useCallback,
  createContext,
  useMemo,
} from "react";
import api, {
  unifiedLogin,
  verifyOTP,
  checkAuthSession,
  customerSignup,
  authLogout,
} from "@/lib/api";

import { tokenStorage } from "@/lib/tokenStorage";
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
    const savedToken = tokenStorage.get();
    const savedUserStr = localStorage.getItem(USER_KEY);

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

        const lastVerified = sessionStorage.getItem(CACHE_KEY);
        if (
          lastVerified &&
          Date.now() - parseInt(lastVerified, 10) < CACHE_TTL_MS
        ) {
          if (isMounted) setAuthChecking(false);
          return;
        }
      } catch (e) {
        tokenStorage.clear();
        localStorage.removeItem(USER_KEY);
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
        if (data?.success && data.user && sid && sid === decodeJWTPayload(data.token)?.sessionId) {
          tokenStorage.set(data.token);
          localStorage.setItem(USER_KEY, JSON.stringify(data.user));
          sessionStorage.setItem(CACHE_KEY, Date.now().toString());
          setToken(data.token);
          setUser(data.user);
        } else {
          tokenStorage.clear();
          localStorage.removeItem(USER_KEY);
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
          localStorage.removeItem(USER_KEY);
          setToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (isMounted) setAuthChecking(false);
      });

    return () => {
      isMounted = false;
    };
  }, []);

  // Listen for background token refreshes from api.js

  useEffect(() => {
    const handleTokenRefresh = (e) => {
      setToken(e.detail);
      // The refreshed token carries the CURRENT email/name from the DB.
      const claims = decodeJWTPayload(e.detail);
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
      for (const key of [CACHE_KEY, "sanwariyas_buynow", "sanwariyas_buynow_order"])
        sessionStorage.removeItem(key);
    };
    const handleStorageChange = (e) => {
      if (e.key !== null && !["sanwariyas_token", USER_KEY].includes(e.key)) return;
      const current = tokenStorage.get();
      if (!current) return endSession();
      const claims = decodeJWTPayload(current);
      let stored;
      try { stored = JSON.parse(localStorage.getItem(USER_KEY)); } catch {}
      if (!claims?.sessionId || !stored || claims.email !== stored.email ||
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
        sessionStorage.setItem(CACHE_KEY, Date.now().toString());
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
      return { success: false, error: message };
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
          sessionStorage.setItem(CACHE_KEY, Date.now().toString());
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
        return { success: false, error: message };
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
    tokenStorage.set(data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    sessionStorage.setItem(CACHE_KEY, Date.now().toString());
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
        const res = await api.post("/auth/google", { credential });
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
          err.message ||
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
        const res = await api.post("/auth/google/complete", payload);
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

  //Universal heartbeat — fires for EVERY authenticated user (customer
  // or admin) on EVERY page, regardless of screen size.
  useEffect(() => {
    if (!token) return;

    const ping = () => {
      api
        .post(
          "/auth/heartbeat",
          {},
          { headers: { Authorization: `Bearer ${token}` } },
        )
        .catch(() => {});
    };

    ping();
    const intervalId = setInterval(ping, 60000);
    return () => clearInterval(intervalId);
  }, [token]);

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
    <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>
  );
}
