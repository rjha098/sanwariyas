// A suspended user's session ID rotates to an inert reference to the immutable
// request. No token is ever issued for this value. An audit intent without
// the matching inactive customer cannot authorize restoration or cleanup.
import { createHash, randomInt, randomUUID } from "node:crypto";
import User from "../models/User.js";
import AuditLog from "../models/AuditLog.js";
import OtpGuard from "../models/OtpGuard.js";
import Order from "../models/Order.js";
import OrderAccessToken from "../models/OrderAccessToken.js";
import PushSubscription from "../models/PushSubscription.js";
import Presence from "../models/Presence.js";
import Notification from "../models/Notification.js";
import Wishlist from "../models/Wishlist.js";
import ShippingQuote from "../models/ShippingQuote.js";
import OrderInquiry from "../models/OrderInquiry.js";
import Inquiry from "../models/Inquiry.js";
import { sendEmail } from "./authService.js";
import { codeEmailHtml, httpError } from "./accountService.js";
import {
  guardKey, assertNotLocked, claimSend, saveCode, generateCode,
  hmac, countAttempt, failAttempt, OTP_POLICY,
} from "../utils/otpGuard.js";

const WINDOW = 30 * 86400000;
const PENDING = /^closed:([a-f0-9]{24})$/;
const RECLAIM = /^retiring:([a-f0-9]{24}):(\d+):[a-f0-9-]+$/;
const LEASE = 15 * 60000;
const revoked = {
  verifyToken: null, verifyExpiry: null, loginOtpHash: null, loginOtpExpiry: null,
  adminOtpHash: null, adminOtpExpiry: null, resetOtpHash: null, resetOtpExpiry: null,
  resetTokenHash: null, resetTokenExpiry: null, resetOtpAttempts: 0,
};
const record = (user, action, actor, meta) => AuditLog.create({
  entityType: "account", entityId: String(user._id), action: "account." + action,
  actorRole: actor?.role || "system", actor: actor?.id || (actor ? "root-admin" : "system"), meta,
});
const inactive = (user) => ({
  _id: user._id, role: "customer", isActive: false, currentSessionId: user.currentSessionId,
});
const notEligible = () => httpError(409, "No eligible recovery request. Check the address and deadline.");
const emailOf = (email) => {
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
    throw httpError(400, "Enter a valid email address.");
  return email.trim().toLowerCase();
};
const requestFor = async (user, id) => {
  const entry = await AuditLog.findOne({ _id: id, entityId: String(user._id),
    entityType: "account", action: "account.deletion.requested", actorRole: "customer",
    actor: String(user._id) }).lean();
  const { requestedAt, dueAt } = entry?.meta || {};
  if (!(requestedAt instanceof Date && dueAt instanceof Date && dueAt - requestedAt === WINDOW))
    throw notEligible();
  return dueAt;
};

async function deliver(key, user, meta, recovery, wait) {
  if (!wait) {
    await assertNotLocked(key);
    wait = await claimSend(key);
  }
  const code = generateCode();
  const codeHash = hmac(key + ":" + code);
  const title = recovery ? "Verify your account recovery" : "Confirm account deletion";
  await saveCode(key, { codeHash, meta });
  const sent = await sendEmail({
    to: user.email, subject: "SANWARIYAS — " + title,
    html: codeEmailHtml(title, recovery
      ? "Enter this code only in Recover a deleted account on SANWARIYAS. It restores access within 30 days of your deletion request. Never share it. If you did not request recovery, ignore this email."
      : "Enter this code in Account Security only if you want to disable your account. To restore access within 30 days, open Forgot password and choose Recover a deleted account. Never share this code.", code),
  });
  if (!sent) {
    await OtpGuard.updateOne({ key, codeHash }, { $set: { codeHash: null, meta: null } });
    throw httpError(503, "Could not deliver the code. Please try again later.");
  }
  return { ...wait, message: "A code was sent to the registered email. It expires in 10 minutes." };
}

// A single atomic match consumes the exact challenge, including its context.
async function consume(key, code, context) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code))
    throw httpError(400, "Enter the six-digit code.");
  await assertNotLocked(key);
  const attempts = await countAttempt(key);
  const matched = await OtpGuard.findOneAndUpdate({
    key, codeHash: hmac(key + ":" + code), codeExpiry: { $gt: new Date() },
    lockedUntil: null, attempts: { $lte: OTP_POLICY.MAX_ATTEMPTS }, ...context,
  }, { $set: { codeHash: null, attempts: 0, meta: null, codeExpiry: null } });
  if (!matched) await failAttempt(key, attempts);
  return matched;
}

const customer = async (actor) => {
  if (actor?.role !== "customer" || !actor.id || !actor.sessionId)
    throw httpError(403, "Customer sign-in required.");
  const user = await User.findOne({ _id: actor.id, role: "customer", isActive: true,
    currentSessionId: actor.sessionId }).select("email currentSessionId").lean();
  if (!user) throw httpError(403, "Sign in again.");
  return user;
};
const binding = (actor, email) => hmac(JSON.stringify([actor.id, actor.sessionId, email]));
export async function requestDeletionCode(actor) {
  const user = await customer(actor);
  return deliver(guardKey("delete", actor.id), user, { owner: binding(actor, user.email) }, false);
}

async function revokeExtras(userId, email) {
  // Old sessions are already invalid. Repeat before reactivation in case a
  // previous removal was interrupted. Never match unrelated guest records.
  await PushSubscription.deleteMany({ userId });
  await Presence.deleteMany({ viewer: createHash("sha256").update("account:" + userId).digest("hex") });
  await OtpGuard.deleteMany({ key: { $in: [
    guardKey("setpw", String(userId)), guardKey("emailchange", String(userId)),
    guardKey("claim", String(userId) + ":" + emailOf(email)),
  ] } });
  const orders = Order.find({ userId }).select("_id").lean().cursor();
  for await (const order of orders) await OrderAccessToken.deleteMany({ order: order._id });
}

export async function closeAccount(actor, { code, confirm }) {
  const user = await customer(actor);
  if (confirm !== true) throw httpError(400, "Confirm account deletion first.");
  await consume(guardKey("delete", actor.id), code, { "meta.owner": binding(actor, user.email) });
  const requestedAt = new Date();
  const dueAt = new Date(+requestedAt + WINDOW);
  const entry = await record(user, "deletion.requested", actor, { requestedAt, dueAt });
  const result = await User.updateOne({ _id: user._id, isActive: true, role: "customer",
    currentSessionId: actor.sessionId, $expr: { $eq: ["$email", { $literal: user.email }] } }, { $set: {
    ...revoked, isActive: false, currentSessionId: "closed:" + entry._id, lastActiveAt: new Date(0),
  } });
  if (!result.modifiedCount) throw httpError(409, "Account changed. Sign in again.");
  try {
    await revokeExtras(user._id, user.email);
  } catch {
    // Access is revoked even if the redundant physical cleanup needs retrying.
    console.warn("[account] Ancillary revocation pending.");
  }
  return { dueAt, message: "Account disabled. Use Forgot password to restore access within 30 days." };
}

async function eligible(email) {
  const users = await User.find({ email }).collation({ locale: "en", strength: 2 })
    .limit(2).select("email isVerified isActive role currentSessionId").lean();
  const [user] = users;
  const id = PENDING.exec(user?.currentSessionId)?.[1];
  if (users.length !== 1 || user.email !== email || user.isVerified !== true ||
      user.role !== "customer" || user.isActive !== false || !id) throw notEligible();
  const dueAt = await requestFor(user, id);
  if (+dueAt <= Date.now() || +dueAt - WINDOW > Date.now()) throw notEligible();
  return { user, dueAt, id, owner: binding({ id: String(user._id), sessionId: user.currentSessionId }, email) };
}

async function sendRecovery(email, key, wait) {
  const { user, id, owner } = await eligible(email);
  // Starting the flow proves no identity. Only the successfully verified
  // customer can be recorded as authorizing restoration.
  await record(user, "recovery.challenge", null, { request: id });
  await deliver(key, user, { request: id, owner, selfService: true }, true, wait);
}

export async function startRecovery(_actor, body) {
  const email = emailOf(body.email);
  const key = guardKey("recover", email);
  // Apply the same cooldown and response for every address. No eligibility
  // or mail-provider timing is exposed to the unauthenticated request.
  await assertNotLocked(key);
  const wait = await claimSend(key);
  sendRecovery(email, key, wait).catch(error => {
    if (error.statusCode !== 409) console.warn("[account] Recovery delivery unavailable.");
  });
  return { ...wait, message: "If eligible, check your verified email for a code. It expires in 10 minutes or at the recovery deadline, whichever comes first." };
}

export async function proveRecovery({ email, code }) {
  email = emailOf(email);
  const proof = await consume(guardKey("recover", email), code, { "meta.selfService": true });
  const { user, dueAt, id, owner } = await eligible(email);
  if (proof.meta.request !== id || proof.meta.owner !== owner) throw notEligible();
  const actor = { role: "customer", id: String(user._id) };
  await revokeExtras(user._id, email);
  await record(user, "recovery.authorized", actor, { request: id });
  const result = await User.updateOne({ ...inactive(user), email, isVerified: true, $expr: { $and: [
    { $lt: ["$$NOW", dueAt] }, { $lt: ["$$NOW", proof.codeExpiry] },
  ] } }, { $set: { ...revoked, isActive: true, currentSessionId: randomUUID() } });
  if (!result.modifiedCount) throw notEligible();
  await record(user, "recovery.restored", actor, { request: id });
  return { message: "Account restored. Sign in again to continue." };
}

function testDatabaseOnly() {
  const c = User.db;
  const hosts = c.getClient()?.options?.hosts;
  if (process.env.NODE_ENV !== "test" || process.env.ACCOUNT_CLEANUP_TEST_ENABLED !== "1" ||
      c.readyState !== 1 || c.host !== "127.0.0.1" || !/^sanwariyas_closure_test_[a-f0-9]{24}$/.test(c.name) ||
      !hosts?.length || !hosts.every(h => h.host === "127.0.0.1"))
    throw new Error("Account cleanup requires an isolated loopback test database.");
}

// Production activation needs both the mode and this database's exact name.
function mode() {
  if(process.env.NODE_ENV==="test") testDatabaseOnly();
  const choice=process.env.ACCOUNT_ANONYMIZATION_MODE;
  if(!choice && process.env.NODE_ENV==="test") return "fixture";
  if(!["apply","dry-run"].includes(choice) || User.db.readyState!==1 ||
      !User.db.name || (choice==="apply" && process.env.ACCOUNT_ANONYMIZATION_DB!==User.db.name))
    throw Error("Account anonymization disabled.");
  return choice;
}
import { activeIssue } from "../utils/refundIssue.js";

// An exact sweep note is informational only on a settled, never-paid order.
function expiredUnpaid(row) {
  return row.status==="cancelled" && ["pending","failed"].includes(row.paymentStatus) &&
    !row.paidAt && !row.cfPaymentId && row.cfPaymentAmount==null && !row.cfPaymentCurrency &&
    !row.cfInternational && !row.duplicatePaymentIds?.length &&
    row.stockDeducted===false && row.stockRestored===false &&
    /^Auto-cancelled: (?:unpaid after [1-9][0-9]*h|review or payment deadline passed)\.$/.test(row.paymentIssue);
}
async function retained(userId) {
  if(await Order.exists({userId,$or:[
    {status:{$nin:["delivered","cancelled"]}},{refundRequired:true},
    {"cancellation.state":"requested"},{setStockReserved:true},{setReservedUntil:{$ne:null}},
    {paidReturnKey:{$exists:true}},{"setReservation.releaseKey":{$exists:true}},
    {stockWork:{$exists:true}},{restoreJob:{$exists:true}},{"stockShortLines.0":{$exists:true}},
  ]})) return true;
  const issues=Order.find({userId,paymentIssue:{$nin:[null,""]}}).select("+refundHistory").lean().cursor();
  for await (const row of issues) {
    if(!expiredUnpaid(row) && activeIssue(row)) return true;
  }
  return Boolean(await OrderInquiry.exists({customer:userId,status:{$in:["open","in_progress"]}}) ||
    await Inquiry.exists({userId,status:{$nin:["Closed","resolved"]}}));
}
async function retire(user,runMode) {
  const pending = PENDING.exec(user.currentSessionId);
  const lease = RECLAIM.exec(user.currentSessionId);
  if (!pending && (!lease || Number(lease[2]) + LEASE > Date.now())) return false;
  const id = (pending || lease)[1];
  const dueAt = await requestFor(user, id);
  if (+dueAt > Date.now()) return false;
  if(runMode!=="fixture" && await retained(user._id)) return false;
  if(runMode==="dry-run") return true;
  if(mode()!==runMode) throw notEligible();
  const mark = "retiring:" + id + ":" + Date.now() + ":" + randomUUID();
  const won = await User.updateOne({ ...inactive(user), $expr: { $gte: ["$$NOW", dueAt] } },
    { $set: { currentSessionId: mark } });
  if (!won.modifiedCount) return false;
  const userId = user._id;
  const claim = { ...inactive(user), currentSessionId: mark };
  await record(user,"anonymization.claimed",null,{request:id});
  await revokeExtras(userId, user.email);
  await Wishlist.deleteMany({ userId });
  await Notification.deleteMany({ recipientId: userId, isGlobalAdmin: { $ne: true } });
  await ShippingQuote.deleteMany({ userId, orderId: null, status: { $in: ["rejected", "expired"] } });
  await Inquiry.deleteMany({ userId, status: { $in: ["Closed", "resolved"] },
    "sampleImages.0": { $exists: false }, "replies.0": { $exists: false },
    "contactLogs.0": { $exists: false }, adminNotes: { $in: [null, ""] } });
  // Both collections can retain support records. Log presence only, never their contents.
  const retainedGeneralInquiries = Boolean(await Inquiry.exists({ userId }));
  const retainedOrderInquiries = Boolean(await OrderInquiry.exists({ customer: userId }));
  const review = {
    request: id, inquiriesOrFiles: retainedGeneralInquiries || retainedOrderInquiries,
    retainedGeneralInquiries, retainedOrderInquiries,
    retainedQuotes: Boolean(await ShippingQuote.exists({ userId })),
    retainedOrders: Boolean(await Order.exists({ userId })),
  };
  await record(user, "retention.review", null, review);
  // Never modify orders, payments, invoices, refunds, stock or file objects.
  const done = await User.updateOne(claim, {
    $set: { ...revoked, name: "Deleted User", company: "", country: "", countryCode: "",
      addresses: [], isVisible: false, isVerified: false, currentSessionId: null,
      email: "deleted-" + userId + "@account.invalid", phone: "000" + String(randomInt(1e12)).padStart(12, "0"),
      lastActiveAt: new Date(0), authProvider: "local" },
    $unset: { password: 1, googleId: 1 },
  });
  if (done.modifiedCount) await record(user, "anonymized", null, { request: id });
  return !!done.modifiedCount;
}
export async function sweepAccounts() {
  const runMode=mode();
  const cursor = User.find({ role: "customer", isActive: false, currentSessionId: /^(closed|retiring):/ })
    .select("currentSessionId email").lean().cursor();
  let retired = 0, failed = 0;
  for await (const user of cursor) {
    if(mode()!==runMode) throw notEligible();
    try { if (await retire(user,runMode)) retired++; }
    catch { failed++; }
  }
  if(runMode!=="fixture") console.info("[account] sweep",runMode,{eligibleOrCompleted:retired,failed});
  if (failed) throw new Error("Account cleanup pending review or retry.");
  return retired;
}
export function startAccountCleanup() {
  mode();
  let active = false;
  const run = async () => {
    if (active) return;
    active = true;
    try { await sweepAccounts(); }
    catch { console.warn("[account] Cleanup requires review."); }
    finally { active = false; }
  };
  const timer = setInterval(run, 3600000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
