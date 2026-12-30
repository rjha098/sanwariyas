// FILE: server/services/authService.js

//usage---->>>> controllers/authController.js & services/authService.js: Handles the heavy lifting of user identity. It processes customer signups, issues HTTP-only cookies, triggers Resend OTP emails for staff/admin 2FA, and seamlessly merges old "guest" inquiries into new accounts based on matching phone/email data.

import { staffAccessEnabled } from "../config/staffAccess.js";
import crypto from "crypto";
import {
  guardKey,
  assertNotLocked,
  claimSend,
  countAttempt,
  failAttempt,
  clearAttempts,
  guardStatus, hmac, saveCode, OTP_POLICY, reserveSignInAttempt,
} from "../utils/otpGuard.js";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { Resend } from "resend";
import { escapeHtml } from "../utils/escapeHtml.js";
import User from "../models/User.js";
import Inquiry from "../models/Inquiry.js";
import { safeCompare } from "../utils/authUtils.js";

import {
  validatePassword,
  validateConfirmPassword,
  validateName,
  validatePhone,
  validateCompany,
  validateCountry,
  validateCountryMatchesDial,
  SIGNUP_DUPLICATE_MESSAGE,
} from "../utils/validators.js";

import {
  normalizeEmail,
  normalizePhone,
  loginLookup,
} from "../utils/normalize.js";

import OtpGuard from "../models/OtpGuard.js";

export const sendEmail = async ({ to, subject, html }) => {
  if (!process.env.RESEND_API_KEY) {
    // console.warn("[email] RESEND_API_KEY not set — skipping.");
    return false;
  }
  try {
    const resend = new Resend(process.env.RESEND_API_KEY);

    const { error } = await resend.emails.send({
      from:
        process.env.RESEND_FROM_EMAIL || "Sanwariyas <onboarding@resend.dev>",
      to,
      subject,
      html,
    });
    if (error) {
      console.error("[email] Delivery rejected");
      return false;
    }
    return true;
  } catch (error) {
    // console.error("[email] Failed to send email via Resend:", error.message);
    return false;
  }
};

export const generateOtp = () => String(crypto.randomInt(100000, 999999));

// Admin challenges use a keyed, subject-specific hash.

export const maskEmail = (email = "") =>
  email.replace(/(.{2}).+(@.+)/, "$1***$2");

async function requestVerification(user) {
  const key=guardKey("signup",user.email);
  await claimSend(key);
  const token=crypto.randomBytes(32).toString("hex");
  const digest=hmac("signup:"+token);
  const result=await User.updateOne({_id:user._id,email:user.email,isActive:true,role:"customer",isVerified:false},
    {$set:{verifyToken:digest,verifyExpiry:new Date(Date.now()+30*60000)}});
  if(result.matchedCount!==1) throw httpError(409,"Account changed. Please sign in again.");
  const url=new URL("/login",process.env.CLIENT_URL || "http://localhost:3000");
  url.hash="verify="+token;
  const sent=await sendEmail({to:user.email,subject:"Verify your SANWARIYAS email",
    html:`<p>Only confirm if you created this account. This link expires in 30 minutes.</p>
      <p><a href="${escapeHtml(url.href)}">Confirm my email</a></p>`});
  if(!sent){
    await User.updateOne({_id:user._id,verifyToken:digest},{$set:{verifyToken:null,verifyExpiry:null}});
    throw httpError(503,"Could not send verification. Sign in again in one minute to request a new link.");
  }
}

export const signupCustomer = async ({
  name,
  email,
  phone,
  countryCode,
  password,
  company,
  country,
}) => {
  if (!name || !email || !phone || !password) {
    const err = new Error("Name, email, phone and password are required.");
    err.statusCode = 400;
    throw err;
  }
  if (password.length < 8) {
    const err = new Error("Password must be at least 8 characters.");
    err.statusCode = 400;
    throw err;
  }

  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhone(phone);

  if (isReservedAdminEmail(cleanEmail)) {
    const err = new Error(SIGNUP_DUPLICATE_MESSAGE);
    err.statusCode = 409;
    throw err;
  }

  // Email or phone already used -> ONE neutral message (never says which).
  const existing = await User.findOne({
    $or: [{ email: cleanEmail }, { phone: cleanPhone }],
  }).collation({ locale: "en", strength: 2 }).select("_id");

  if (existing) {
    const err = new Error(SIGNUP_DUPLICATE_MESSAGE);
    err.statusCode = 409;
    throw err;
  }

  const user = await User.create({
    name: name.trim(),
    email: cleanEmail,
    phone: cleanPhone,
    countryCode: (countryCode || "91").trim(),
    company: company?.trim() || "",
    country: country?.trim() || "",
    password,
    role: "customer",
    isVerified: false,
  });

  // NOTE: guest inquiries are NOT linked here. Linking by matching email/phone
  // would let anyone who registers with someone else's contact details see
  // that person's inquiries. Inquiries are claimed only after the owner proves
  // access to the inquiry email with a one-time code (inquiryClaimService).

  await requestVerification(user);
  return { email: user.email, name: user.name };
};

export const verifyUserEmail = async (token) => {
  if (typeof token !== "string" || !token.trim() || token.length > 512) {
    const err = new Error("Token is required.");
    err.statusCode = 400;
    throw err;
  }

  const user = await User.findOneAndUpdate({
    verifyToken: hmac("signup:"+token.trim()), role: "customer", isActive: true, isVerified:false,
    verifyExpiry: { $gt: new Date() },
  }, { $set: { isVerified: true, verifyToken: null, verifyExpiry: null } });

  if (!user) {
    const err = new Error(
      "Invalid or expired verification link. Sign in to request a new one.",
    );
    err.statusCode = 400;
    throw err;
  }

  return { email: user.email };
};

// ═════════════════════════════════════════════════════════════════
// ADMIN LOGIN (shared, expiring OTP challenges)
// ═════════════════════════════════════════════════════════════════

const teamLoginAllowed = role => role === "admin" || (role === "staff" && staffAccessEnabled());
const resetRoles = () => ({ $in: staffAccessEnabled() ? ["admin","customer","staff"] : ["admin","customer"] });

export const initiateAdminLogin = async (adminEmail) => {
  const otp = generateOtp();
  adminEmail=normalizeEmail(adminEmail);
  const key=guardKey("admin-login",adminEmail);
  const user=await User.findOne({email:adminEmail}).select("_id isActive role").lean();
  if (user ? !user.isActive || !teamLoginAllowed(user.role) :
      !adminEmail || adminEmail!==normalizeEmail(process.env.ADMIN_EMAIL)) throw httpError(403,"Access denied.");
  await assertNotLocked(key);
  await claimSend(key);
  const codeHash=hmac(key+":"+otp);
  await saveCode(key,{codeHash,meta:{id:user?String(user._id):null,role:user?.role||"admin"}});

  const sent = await sendEmail({
    to: adminEmail,
    subject: "SANWARIYAS — Your Admin Login OTP",
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #E8D5A3">
        <h2 style="color:#574325;margin:0 0 8px">Admin Login OTP</h2>
        <p style="color:#70543E;font-size:14px;margin:0 0 24px">Your one-time code expires in <strong>10 minutes</strong>.</p>
        <div style="background:#f5efe4;border:1px solid #E8D5A3;padding:20px;text-align:center;margin-bottom:24px">
          <span style="font-size:40px;font-weight:bold;letter-spacing:14px;color:#574325">${otp}</span>
        </div>
      </div>`,
  });

  if (!sent) {
    await OtpGuard.updateOne({key,codeHash},{$set:{codeHash:null,codeExpiry:null,meta:null}});
    throw httpError(503, "Unable to send the sign-in code. Please retry.");
  }

  return maskEmail(adminEmail);
};

export const verifyAdminOtp = async (adminEmail, otp) => {
  adminEmail=normalizeEmail(adminEmail);
  const key=guardKey("admin-login",adminEmail);
  const {attempts,match}=await reserveSignInAttempt(key);
  const user=await User.findOne({email:adminEmail}).select("role isActive").lean();
  if(user ? !user.isActive || !teamLoginAllowed(user.role) :
    !adminEmail || adminEmail!==normalizeEmail(process.env.ADMIN_EMAIL)) await failAttempt(key,attempts,undefined,match);
  const identity={id:user?String(user._id):null,role:user?.role||"admin"};
  const result=await OtpGuard.updateOne({key,codeHash:hmac(key+":"+String(otp).trim()),
    "meta.id":identity.id,"meta.role":identity.role,codeExpiry:{$eq:match.codeExpiry,$gt:new Date()},lockedUntil:null,
    attempts:{$lte:OTP_POLICY.MAX_ATTEMPTS}},
    {$set:{attempts:0,codeHash:null,codeExpiry:null,meta:null}},{writeConcern:{w:"majority"}});
  if(result.modifiedCount!==1) await failAttempt(key,attempts,undefined,match);
  return identity;
};

// ═════════════════════════════════════════════════════════════════
// DIRECT LOGIN VALIDATION
// ═════════════════════════════════════════════════════════════════

// The old hard-coded dummy was 59 chars (a valid bcrypt hash is 60), so
// bcrypt.compare returned instantly and "unknown account" was measurably
// faster than "wrong password". A real hash (same cost factor 12) keeps both
// paths equally slow. Computed once at startup.
const DUMMY_HASH = bcrypt.hashSync("sanwariyas-dummy-password", 12);

export const loginUser = async (identifier, password) => {
  const lookup=loginLookup(identifier);
  const candidates=lookup ? await User.find({...lookup,isActive:true}).limit(2) : [];
  const INVALID_CREDENTIALS_MESSAGE =
    "Invalid credentials. Please check your details.";

  if (candidates.length !== 1) {
    await bcrypt.compare(password, DUMMY_HASH); // Fake password check time burn karne ke liye
    const err = new Error(INVALID_CREDENTIALS_MESSAGE);
    err.statusCode = 401;
    throw err;
  }

  let user = null;
  for (const candidate of candidates) {
    // Google-first accounts have NO password yet: spend the same time and
    // never match (generic "invalid credentials", no information leak).
    const passwordOk = candidate.password
      ? await bcrypt.compare(password, candidate.password)
      : (await bcrypt.compare(password, DUMMY_HASH), false);
    if (passwordOk && (candidate.role !== "staff" || staffAccessEnabled())) {
      user = candidate;
      break;
    }
  }

  if (!user) {
    const err = new Error(INVALID_CREDENTIALS_MESSAGE);
    err.statusCode = 401;
    throw err;
  }

  if(user.role==="customer" && user.isVerified!==true) {
    await requestVerification(user);
    throw httpError(403,"Verify your email before signing in. Check your inbox for a new link.");
  }
  const verified = {
    id: user._id.toString(),
    email: user.email,
    phone: user.phone,
    name: user.name,
    role: user.role,
  };
  // Only the session writer needs the credential snapshot. Never serialize it.
  return Object.defineProperty(verified, "loginMatch", { value: {
    password: user.password, currentSessionId: user.currentSessionId ?? null,
  } });
};

// ═════════════════════════════════════════════════════════════════
// FORGOT PASSWORD FLOW  (3 steps)
//   1. initiateForgotPassword  -> emails a 6-digit code (generic response)
//   2. verifyResetCode         -> checks code, returns one-time resetToken
//   3. resetUserPassword       -> uses resetToken + new password
// ═════════════════════════════════════════════════════════════════
const RESET_OTP_TTL_MS = 10 * 60 * 1000; // code valid for 10 minutes
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000; // screen-2 token valid for 10 minutes
const RESET_RESEND_COOLDOWN_MS = 60 * 1000; // at most one email per minute
const RESET_MAX_ATTEMPTS = 5; // wrong guesses allowed per code

// HMAC (keyed with the server secret) instead of a bare sha256: a leaked DB
// alone is not enough to brute-force a 6-digit code offline.
const resetHash = (value) => {
  const secret = process.env.AUTH_SECRET || process.env.ADMIN_JWT_SECRET;
  if (!secret) {
    throw new Error("AUTH_SECRET / ADMIN_JWT_SECRET is not set.");
  }
  return crypto
    .createHmac("sha256", secret)
    .update(String(value))
    .digest("hex");
};

const badRequest = (message, extra = {}) => {
  const err = new Error(message);
  err.statusCode = 400;
  Object.assign(err, extra);
  return err;
};

export const initiateForgotPassword = async (identifier) => {
  // Password reset is EMAIL-OTP ONLY.
  const cleanEmail = normalizeEmail(identifier);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw badRequest("Please enter a valid email address.");
  }

  // The limits are keyed by the (hashed) EMAIL and apply identically whether
  // or not an account exists, so lockout / cooldown responses reveal nothing
  // about account existence.
  const key = guardKey("reset", cleanEmail);
  await assertNotLocked(key); // active lockout => no new code, even on resend
  const { resendAfterSeconds } = await claimSend(key); // cooldown + hourly cap

  // SECURITY: identical response whether or not an account exists. Email
  // sending is NOT awaited so the response time does not reveal it either.
  const GENERIC_RESPONSE = {
    message:
      "If an account exists for this email, a 6-digit reset code has been sent.",
    resendAfterSeconds,
  };

  const user = await User.findOne({ email: cleanEmail, isActive: true, role: resetRoles() });
  if (!user) return GENERIC_RESPONSE;

  const otp = generateOtp();

  const issued = await User.updateOne(
    { _id: user._id, isActive: true, email: cleanEmail, role: resetRoles(), currentSessionId: user.currentSessionId ?? null },
    {
      $set: {
        resetOtpHash: resetHash(otp),
        resetOtpExpiry: new Date(Date.now() + RESET_OTP_TTL_MS),
        resetOtpAttempts: 0,
        resetTokenHash: null,
        resetTokenExpiry: null,
      },
    },
  );

  if (!issued.matchedCount) return GENERIC_RESPONSE;
  // NOTE: the failed-attempt counter lives in OtpGuard and is deliberately NOT
  // reset here, so requesting a new code can never bypass the lockout.

  // Fire-and-forget (see timing note above).
  sendEmail({
    to: user.email,
    subject: "SANWARIYAS — Password Reset Code",
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #E8D5A3">
        <p style="font-size:11px;letter-spacing:4px;text-transform:uppercase;color:#C9A84C;margin:0 0 16px">Sanwariyas</p>
        <h2 style="color:#574325;margin:0 0 8px">Password Reset Code</h2>
        <p style="color:#70543E;font-size:14px;margin:0 0 24px">Your one-time code expires in <strong>10 minutes</strong>.</p>
        <div style="background:#f5efe4;border:1px solid #E8D5A3;padding:20px;text-align:center;margin-bottom:24px">
          <span style="font-size:40px;font-weight:bold;letter-spacing:14px;color:#574325">${otp}</span>
        </div>
        <p style="color:#999;font-size:12px">If you did not request this, please ignore this email.</p>
      </div>`,
  })
    .then((sent) => {
      if (!sent) console.error("[auth] Reset email not delivered");
    })
    .catch(() => {});

  return GENERIC_RESPONSE;
};

// STEP 2 — verify the emailed code. Returns a one-time resetToken.
export const verifyResetCode = async (email, otp) => {
  const cleanEmail = normalizeEmail(email);
  const code = typeof otp === "string" ? otp.trim() : "";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !/^\d{6}$/.test(code)) {
    throw badRequest("Invalid or expired code.");
  }

  const key = guardKey("reset", cleanEmail);
  await assertNotLocked(key);
  // Atomic: this attempt is counted BEFORE the code is compared, so parallel
  // guesses can never exceed the maximum.
  const attempts = await countAttempt(key);

  const user = await User.findOne({
    email: cleanEmail,
    isActive: true,
    role: resetRoles(),
    resetOtpHash: { $ne: null },
    resetOtpExpiry: { $gt: new Date() },
  });

  const ok = !!user && safeCompare(user.resetOtpHash, resetHash(code));
  if (!ok) await failAttempt(key, attempts); // always throws

  // Correct code -> burn it (single use) and issue the screen-2 token.
  // The filter on resetOtpHash makes this succeed only once, even if the
  // same correct code is submitted twice at the same moment.
  const resetToken = crypto.randomBytes(32).toString("hex");
  const consumed = await User.updateOne(
    { _id: user._id, email: cleanEmail, isActive: true, role: resetRoles(), resetOtpHash: user.resetOtpHash,
      resetOtpExpiry: { $gt: new Date() } },
    {
      $set: {
        resetOtpHash: null,
        resetOtpExpiry: null,
        resetOtpAttempts: 0,
        resetTokenHash: resetHash(resetToken),
        resetTokenExpiry: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    },
  );
  if (consumed.matchedCount !== 1) throw badRequest("Invalid or expired code.");

  await clearAttempts(key);
  return { resetToken };
};

// UI helper: current lockout / resend state for this email (same shape for
// existing and non-existing accounts).
export const getResetStatus = async (email) => {
  const cleanEmail = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw badRequest("Please enter a valid email address.");
  }
  return guardStatus(guardKey("reset", cleanEmail));
};

// STEP 3 — set the new password (needs the resetToken from step 2).
export const resetUserPassword = async (
  email,
  resetToken,
  newPassword,
  confirmPassword,
) => {
  const cleanEmail = normalizeEmail(email);

  // Same rules as signup (server/utils/validators.js). Checked BEFORE the
  // token is consumed so a weak-password typo does not force a restart.
  const fieldErrors = {};
  const pwErr = validatePassword(newPassword);
  if (pwErr) fieldErrors.password = pwErr;
  const confirmErr = pwErr
    ? ""
    : validateConfirmPassword(newPassword, confirmPassword);
  if (confirmErr) fieldErrors.confirmPassword = confirmErr;
  if (Object.keys(fieldErrors).length > 0) {
    throw badRequest(Object.values(fieldErrors)[0], { fieldErrors });
  }

  // The password, reset grant and current session change in the same write.
  const invalid = () => badRequest(
    "Your reset session is invalid or has expired. Please request a new code.",
  );
  if (typeof resetToken !== "string" || !/^[a-f0-9]{64}$/.test(resetToken)) throw invalid();
  const grant = { email: cleanEmail, isActive: true, role: resetRoles(), resetTokenHash: resetHash(resetToken) };
  const user = await User.exists({ ...grant, resetTokenExpiry: { $gt: new Date() } });
  if (!user) throw invalid();
  const password = await bcrypt.hash(newPassword, 12);
  const changed = await User.updateOne(
    { ...grant, _id: user._id, resetTokenExpiry: { $gt: new Date() } },
    { $set: { password, currentSessionId: null, resetTokenHash: null, resetTokenExpiry: null,
      isVerified:true,verifyToken:null,verifyExpiry:null,
      resetOtpHash: null, resetOtpExpiry: null, resetOtpAttempts: 0 } },
  );
  if (changed.matchedCount !== 1) throw invalid();

  return true;
};

// ═════════════════════════════════════════════════════════════════
// GOOGLE SIGN-IN  (Google Identity Services ID-token flow)
//   Browser gets an ID token from Google -> POST /auth/google -> we VERIFY it
//   here (signature, issuer, audience = our client id, expiry, email_verified).
//   Rules:
//     * known Google account            -> sign in
//     * email already has a local account -> REFUSE (409). No auto-linking:
//       signup does not verify email ownership, so linking by email alone
//       would let someone pre-register a victim's email and keep access.
//     * brand-new person                 -> they must add phone/company/country
//       (phone is mandatory + unique in this B2B app) via /auth/google/complete.
// ═════════════════════════════════════════════════════════════════
const httpError = (statusCode, message, extra = {}) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
};

const GOOGLE_SIGNIN_DENIED =
  "Unable to sign in with Google. Please try another sign-in method.";

const isReservedAdminEmail = (email) => {
  const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL || "");
  return adminEmail !== "" && normalizeEmail(email) === adminEmail;
};

const googleSignupSecret = () => {
  const secret = process.env.AUTH_SECRET || process.env.ADMIN_JWT_SECRET;
  if (!secret) throw new Error("AUTH_SECRET / ADMIN_JWT_SECRET is not set.");
  return secret;
};

// Verifies the ID token with Google's public keys. google-auth-library is
// loaded lazily so the server still boots if it is not installed yet.
let verifier;
export const verifyGoogleCredential = async (credential) => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) throw httpError(503, "Google sign-in is not configured.");
  if (
    typeof credential !== "string" ||
    credential.length < 20 ||
    credential.length > 4096
  ) {
    throw httpError(400, "Invalid Google credential.");
  }

  let payload;
  try {
    const { OAuth2Client } = await import("google-auth-library");
    if (verifier?.audience !== clientId)
      verifier = { audience: clientId, client: new OAuth2Client(clientId) };
    const ticket = await verifier.client.verifyIdToken({
      idToken: credential,
      audience: clientId,
    });
    payload = ticket.getPayload();
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND") {
      throw httpError(503, "Google sign-in is not available right now.");
    }
    if (error?.response?.status >= 500 || ["ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET"].includes(error?.code))
      throw httpError(503, "Google is temporarily unavailable. Try again shortly.");
    // 400 (not 401) on purpose: the client's 401 interceptor treats 401 as
    // "session expired" and would try a token refresh.
    throw httpError(400, "Google sign-in expired or could not be verified. Choose your account again.");
  }

  if (!Number.isFinite(payload?.exp) || payload.exp * 1000 <= Date.now())
    throw httpError(400, "Google sign-in expired. Choose your account again.");
  if (typeof payload.sub !== "string" || !payload.sub.trim() || typeof payload.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email.trim()) || payload.email_verified !== true) {
    throw httpError(400, "Your Google email address is not verified.");
  }

  return {
    sub: String(payload.sub),
    email: normalizeEmail(payload.email),
    name: typeof payload.name === "string" ? payload.name : "",
  };
};

// `verify` is injectable only so tests can run without calling Google.
export const googleSignIn = async (
  credential,
  verify = verifyGoogleCredential,
) => {
  const identity = await verify(credential);
  const g = { ...identity, email: normalizeEmail(identity.email) };

  if (isReservedAdminEmail(g.email)) {
    throw httpError(403, GOOGLE_SIGNIN_DENIED);
  }

  const user = await User.findOne({ googleId: g.sub });
  if (user) {
    if (!user.isActive) {
      throw httpError(403, "This account has been deactivated.");
    }
    if (user.role !== "customer") {
      throw httpError(
        403,
        "Staff and admin accounts must sign in with their password and verification code.",
      );
    }
    return { needsProfile: false, user };
  }

  // Fail closed on ambiguous legacy case variants. The verified subject
  // above remains authoritative for accounts already linked.
  const matches = await User.find({ email: g.email }).collation({ locale: "en", strength: 2 }).limit(2);
  if (matches.length > 1) throw httpError(409, "Please contact support to check your sign-in methods.");
  const [existing] = matches;
  if (existing && (!existing.isActive || normalizeEmail(existing.email) !== g.email))
    throw httpError(403, GOOGLE_SIGNIN_DENIED);

  if (existing) {
    // Never merge by email string alone. If this is an active customer account
    // with a password and no Google identity yet, offer a LINK step that
    // requires the account password (proof of ownership).
    const linkable =
      existing.isActive &&
      existing.role === "customer" &&
      !!existing.password &&
      !existing.googleId;
    if (existing.role !== "customer") {
      throw httpError(403, GOOGLE_SIGNIN_DENIED);
    }
    if (!linkable) {
      throw httpError(
        409,
        "An account with this email already exists. Please sign in with your email and password.",
      );
    }
    const linkToken = jwt.sign(
      { type: "google_link", sub: g.sub, email: g.email, account: String(existing._id) },
      googleSignupSecret(),
      { algorithm: "HS256", expiresIn: "15m" },
    );
    throw httpError(
      409,
      "An account with this email already exists. Enter your password once to connect Google to it.",
      { code: "GOOGLE_LINK_REQUIRED", linkToken },
    );
  }
  // New person: short-lived signed token carrying what Google verified, so the
  // profile step cannot be used with an email/Google id the client made up.
  const signupToken = jwt.sign(
    { type: "google_signup", sub: g.sub, email: g.email, name: g.name },
    googleSignupSecret(),
    { algorithm: "HS256", expiresIn: "15m" },
  );

  return {
    needsProfile: true,
    signupToken,
    profile: { email: g.email, name: g.name },
  };
};

export const googleCompleteSignup = async ({
  signupToken,
  name,
  phone,
  countryCode,
  company,
  country,
}) => {
  let claims;
  try {
    claims = jwt.verify(signupToken, googleSignupSecret(), {
      algorithms: ["HS256"],
    });
    if (claims.type !== "google_signup") throw new Error("wrong type");
  } catch {
    throw httpError(
      400,
      "Your Google sign-up session expired. Please sign in with Google again.",
    );
  }

  if (isReservedAdminEmail(claims.email)) {
    throw httpError(403, GOOGLE_SIGNIN_DENIED);
  }

  const cc = String(countryCode ?? "")
    .replace(/\D/g, "")
    .trim();
  const cleanName = typeof name === "string" ? name.trim() : "";
  const cleanCompany = typeof company === "string" ? company.trim() : "";
  const cleanCountry = typeof country === "string" ? country.trim() : "";

  // Same validators as normal signup (server/utils/validators.js).
  const errors = {};
  const nameErr = validateName(cleanName);
  if (nameErr) errors.name = nameErr;
  const phoneErr = validatePhone(phone, cc);
  if (phoneErr) errors.phone = phoneErr;
  const companyErr = validateCompany(cleanCompany);
  if (companyErr) errors.company = companyErr;
  const countryErr =
    validateCountry(cleanCountry) ||
    validateCountryMatchesDial(cleanCountry, cc);
  if (countryErr) errors.country = countryErr;
  if (Object.keys(errors).length > 0) {
    throw httpError(400, "Please correct the highlighted fields.", {
      fieldErrors: errors,
    });
  }

  const cleanPhone = normalizePhone(phone);

  const clash = await User.findOne({
    $or: [
      { email: claims.email },
      { phone: cleanPhone },
      { googleId: claims.sub },
    ],
  }).collation({ locale: "en", strength: 2 }).select("email phone googleId");

  if (clash) {
    // Phone numbers are NOT proven by Google, so a phone clash gets the same
    // neutral message as normal signup. (The email here is already proven by
    // Google, so it is fine to tell its owner that the account exists.)
    if (clash.phone === cleanPhone) {
      throw httpError(409, SIGNUP_DUPLICATE_MESSAGE);
    }
    throw httpError(409, "An account with this email already exists.");
  }

  try {
    return await User.create({
      name: cleanName,
      email: claims.email,
      phone: cleanPhone,
      countryCode: cc,
      company: cleanCompany,
      country: cleanCountry,

      // No password is invented: this account has none until the owner sets one
      // (verified by email code) — see accountService.confirmSetPassword.
      isVerified: true,
      googleId: claims.sub,
      authProvider: "google",
    });
  } catch (error) {
    if (error?.code === 11000) {
      const isPhone = !!error.keyPattern?.phone;
      throw httpError(
        409,
        isPhone
          ? SIGNUP_DUPLICATE_MESSAGE
          : "An account with this email already exists.",
      );
    }
    throw error;
  }
};
