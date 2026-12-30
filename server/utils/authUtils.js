// // FILE: server/utils/authUtils.js

// // usage  ->>>.  Manages the generation and verification of JWTs (Access and Refresh tokens) and includes safeCompare to block timing attacks. It also holds the role-based protection middlewares (requireAuth, requireAdmin).

// import jwt from "jsonwebtoken";
// import crypto from "crypto";
// import User from "../models/User.js";
// import AdminSession from "../models/AdminSession.js";

// export const setAdminSession = async (email, sessionId) => {
//   await AdminSession.findByIdAndUpdate(
//     email,
//     { sessionId },
//     { upsert: true, setDefaultsOnInsert: true },
//   );
// };

// export const getAdminSession = async (email) => {
//   const doc = await AdminSession.findById(email).lean();
//   return doc ? doc.sessionId : null;
// };

// export const deleteAdminSession = async (email) => {
//   await AdminSession.findByIdAndDelete(email);
// };

// const getSecret = () => {
//   const secret = process.env.ADMIN_JWT_SECRET || process.env.AUTH_SECRET;
//   if (!secret) {
//     throw new Error(
//       "AUTH_SECRET / ADMIN_JWT_SECRET is not set in environment variables.",
//     );
//   }
//   return secret;
// };

// const ACCESS_TOKEN_EXPIRY = "10m";
// const REFRESH_TOKEN_EXPIRY = "7d";

// // Constant-time string comparison to prevent Timing Attacks
// export const safeCompare = (a, b) => {
//   const strA = String(a ?? "");
//   const strB = String(b ?? "");
//   const hashA = crypto.createHash("sha256").update(strA).digest();
//   const hashB = crypto.createHash("sha256").update(strB).digest();
//   return crypto.timingSafeEqual(hashA, hashB) && strA.length === strB.length;
// };

// export const createAccessToken = (payload) =>
//   jwt.sign({ ...payload, type: "access" }, getSecret(), {
//     algorithm: "HS256",
//     expiresIn: ACCESS_TOKEN_EXPIRY, // "15m"
//   });

// export const createRefreshToken = (payload) =>
//   jwt.sign({ ...payload, type: "refresh" }, getSecret(), {
//     algorithm: "HS256",
//     expiresIn: REFRESH_TOKEN_EXPIRY,
//   });

// export const verifyAccessToken = (token) => {
//   const decoded = jwt.verify(token, getSecret(), { algorithms: ["HS256"] });
//   if (decoded.type !== "access") {
//     const err = new Error("Invalid token type.");
//     err.statusCode = 401;
//     throw err;
//   }
//   return decoded;
// };

// export const verifyRefreshToken = (token) => {
//   const decoded = jwt.verify(token, getSecret(), { algorithms: ["HS256"] });
//   if (decoded.type !== "refresh") {
//     const err = new Error("Invalid token type.");
//     err.statusCode = 401;
//     throw err;
//   }
//   return decoded;
// };

// // ── Route protection middlewares ─────────────────────────────
// export const requireRole = (allowedRoles) => async (req, res, next) => {
//   try {
//     const header = req.headers.authorization || "";
//     const token = header.startsWith("Bearer ") ? header.slice(7) : null;

//     if (!token) {
//       return res
//         .status(401)
//         .json({ success: false, message: "Authentication required." });
//     }

//     // Verify fast, short-lived Access Token purely in memory. NO DATABASE HIT.
//     const payload = verifyAccessToken(token);
//     const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];

//     if (!roles.includes(payload.role)) {
//       return res
//         .status(403)
//         .json({ success: false, message: "Access denied." });
//     }

//     req.authUser = payload;
//     next();
//   } catch (error) {
//     // If Access Token is expired, trigger 401. Frontend interceptor will catch this and call /refresh automatically.
//     return res.status(401).json({ success: false, message: "Token expired" });
//   }
// };

// export const requireAdmin = requireRole("admin");
// export const requireStaff = requireRole(["admin", "staff"]);
// export const requireAuth = requireRole(["admin", "staff", "customer"]);






// FILE: server/utils/authUtils.js

// usage  ->>>.  Manages the generation and verification of JWTs (Access and Refresh tokens) and includes safeCompare to block timing attacks. It also holds the role-based protection middlewares (requireAuth, requireAdmin).

import jwt from "jsonwebtoken";
import crypto from "crypto";
import User from "../models/User.js";
import AdminSession from "../models/AdminSession.js";

export const setAdminSession = async (email, sessionId) => {
  await AdminSession.findByIdAndUpdate(
    email,
    { sessionId },
    { upsert: true, setDefaultsOnInsert: true },
  );
};

export const getAdminSession = async (email) => {
  const doc = await AdminSession.findById(email).lean();
  return doc ? doc.sessionId : null;
};

export const deleteAdminSession = (email, sessionId) =>
  AdminSession.deleteOne({ _id: email, sessionId });

const getSecret = () => {
  const secret = process.env.ADMIN_JWT_SECRET || process.env.AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "AUTH_SECRET / ADMIN_JWT_SECRET is not set in environment variables.",
    );
  }
  return secret;
};

const ACCESS_TOKEN_EXPIRY = "10m";
const REFRESH_TOKEN_EXPIRY = "7d";

// Constant-time string comparison to prevent Timing Attacks
export const safeCompare = (a, b) => {
  const strA = String(a ?? "");
  const strB = String(b ?? "");
  const hashA = crypto.createHash("sha256").update(strA).digest();
  const hashB = crypto.createHash("sha256").update(strB).digest();
  return crypto.timingSafeEqual(hashA, hashB) && strA.length === strB.length;
};

export const createAccessToken = (payload) =>
  jwt.sign({ ...payload, type: "access" }, getSecret(), {
    algorithm: "HS256",
    expiresIn: ACCESS_TOKEN_EXPIRY, // "15m"
  });

export const createRefreshToken = (payload) =>
  jwt.sign({ ...payload, type: "refresh" }, getSecret(), {
    algorithm: "HS256",
    expiresIn: REFRESH_TOKEN_EXPIRY,
  });

export const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, getSecret(), { algorithms: ["HS256"] });
  if (decoded.type !== "access") {
    const err = new Error("Invalid token type.");
    err.statusCode = 401;
    throw err;
  }
  return decoded;
};

// Logout only: identifies WHO is logging out from an access token even if it has already
// expired (access tokens live 10 minutes, so they are usually expired by logout time).
// The signature and token type are still verified. It can only be used to end that
// token's own session, never to gain access.
export const verifyAccessTokenIgnoringExpiry = (token) => {
  const decoded = jwt.verify(token, getSecret(), {
    algorithms: ["HS256"],
    ignoreExpiration: true,
  });
  if (decoded.type !== "access") {
    const err = new Error("Invalid token type.");
    err.statusCode = 401;
    throw err;
  }
  return decoded;
};

export const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, getSecret(), { algorithms: ["HS256"] });
  if (decoded.type !== "refresh") {
    const err = new Error("Invalid token type.");
    err.statusCode = 401;
    throw err;
  }
  return decoded;
};

// ── Route protection middlewares ─────────────────────────────
import { staffAccessEnabled } from "../config/staffAccess.js";
export async function verifyLiveAccess(token) {
  const payload = verifyAccessToken(token);
  const { id, email, role, sessionId } = payload;
  if (role === "staff" && !staffAccessEnabled())
    throw Object.assign(new Error("Access denied."), { statusCode: 403 });
  const revoked = () => Object.assign(new Error("Session revoked."), { statusCode: 401 });
  if (typeof sessionId !== "string" || !sessionId) throw revoked();
  if (!id) {
    if (role !== "admin" || !email || email !== process.env.ADMIN_EMAIL?.trim().toLowerCase() ||
        await getAdminSession(email) !== sessionId) throw revoked();
    // The configured address and active server session have both been verified.
    return { ...payload, auditId: "env-admin-" + crypto.createHash("sha256").update(email).digest("hex") };
  }
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id)) throw revoked();
  const owner = await User.findById(id)
    .select("currentSessionId role isActive department email name company").lean();
  if (!owner || owner.isActive !== true || owner.role !== role ||
      owner.currentSessionId !== sessionId) throw revoked();
  return { ...payload, auditId:id, hasCompany: Boolean(owner.company?.trim()), email: owner.email, name: owner.name, department: owner.department || "General" };
}

export const requireRole = (allowedRoles) => async (req, res, next) => {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;

    if (!token) {
      return res
        .status(401)
        .json({ success: false, message: "Authentication required." });
    }

    const payload = await verifyLiveAccess(token);
    const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];

    if (!roles.includes(payload.role)) {
      return res
        .status(403)
        .json({ success: false, message: "Access denied." });
    }

    req.authUser = payload;
    next();
  } catch (error) {
    if (error.statusCode === 403) return res.status(403).json({ success: false, message: "Access denied." });
    if (error.statusCode !== 401 && !(error instanceof jwt.JsonWebTokenError))
      return res.status(503).json({ success: false, message: "Session check unavailable." });
    return res.status(401).json({ success: false,
      message: error.statusCode === 401 ? "Session revoked." : "Token expired" });
  }
};

export const requireAdmin = requireRole("admin");
export const requireStaff = requireRole(["admin", "staff"]);
export const requireAuth = requireRole(["admin", "staff", "customer"]);

// Stay public only when no credentials were sent. Invalid tokens follow normal refresh handling.
export const optionalAuth = (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  res.vary("Authorization");
  return req.headers.authorization ? requireAuth(req, res, next) : next();
};

export const auditIdentity = (actor) =>
  actor?.id ? String(actor.id) :
  actor?.role === "admin" && /^env-admin-[a-f0-9]{64}$/.test(actor.auditId) ? actor.auditId : null;

