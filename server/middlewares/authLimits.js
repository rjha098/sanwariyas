import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { MongoRateLimitStore } from "../utils/mongoRateLimitStore.js";
import { guardKey } from "../utils/otpGuard.js";
import { normalizeEmail, normalizePhone, loginLookup } from "../utils/normalize.js";
import User from "../models/User.js";

const limit = (prefix, max, extra = {}) => rateLimit({
  windowMs: 900000, max, standardHeaders: true, legacyHeaders: false,
  store: new MongoRateLimitStore({ prefix }), passOnStoreError: false,
  handler(req, res) {
    const seconds = Math.max(1, Math.min(900, Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000) || 1));
    res.set("Retry-After", String(seconds)).status(429).json({
      success:false, message:"Too many attempts. Please try again later.", retryAfterSeconds:seconds,
    });
  },
  ...extra,
});

// All replicas share the network ceiling. Failed logins have a separate budget per identity.
export const authNetwork = limit("auth-net", 120);
export const authAction = limit("auth-action", 20, {
  keyGenerator: req => req.baseUrl + ":" + ipKeyGenerator(req.ip),
});
export async function loginKey(req) {
  const raw = req.body?.identifier;
  const key = typeof raw === "string" && raw.length <= 320 ? normalizeEmail(raw) : "";
  const phone = /^\+?[\d\s().-]+$/.test(key) ? normalizePhone(key) : "";
  const admin = key && ([process.env.ADMIN_EMAIL, process.env.ADMIN_USERNAME || "admin"].map(normalizeEmail).includes(key)
    || (phone && phone === normalizePhone(process.env.ADMIN_PHONE)));
  if (admin) return guardKey("password","env-admin");
  const lookup=loginLookup(key);
  const users = lookup ? await User.find({...lookup,isActive:true}).select("_id").limit(2).lean() : [];
  return guardKey("password",users.length === 1 ? "id:"+users[0]._id : "input:"+(phone || key));
}
const counted={
  skipSuccessfulRequests:true,
  requestWasSuccessful: (_req,res) => res.statusCode < 400 || res.statusCode >= 500 ||
    // A limiter refused the request before checking the password. Keep the network cap.
    res.statusCode === 429,
};
// Count the pair first. A saturated source cannot consume the shared recovery lane.
const pair=limit("login-pair",10,{...counted,
  keyGenerator:req=>req.loginIdentity+":"+ipKeyGenerator(req.ip)});
const paced=limit("login-paced",1,{...counted,windowMs:300000,keyGenerator:req=>req.loginIdentity});
const shared=limit("auth-fail",10,{...counted,keyGenerator:req=>req.loginIdentity,
  handler:(req,res,next)=>paced(req,res,next)});
export async function loginFailures(req,res,next) {
  try {
    req.loginIdentity=await loginKey(req);
    return pair(req,res,error=>error?next(error):shared(req,res,next));
  } catch(error) {return next(error);}
}
