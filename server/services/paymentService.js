// import { isOrderNumber } from "../utils/validators.js";
// // FILE: server/services/paymentService.js
// // PURPOSE: All direct communication with Cashfree lives HERE, and only here.
// // The secret key never leaves this file / the server.
// //
// // .env (server): CASHFREE_APP_ID, CASHFREE_SECRET_KEY, CASHFREE_ENV=SANDBOX|PRODUCTION
// //   CLIENT_URL          -> where the customer returns (http://localhost:3000)
// //   PAYMENT_WEBHOOK_URL -> (optional) public https URL of /api/payments/webhook

// import { Cashfree, CFEnvironment } from "cashfree-pg";
// import crypto from "crypto";
// import {
//   canonicalCountry,
//   toCashfreePhone,
// } from "../utils/internationalRules.js";

// // ── Mode handling ───────────────────────────────────────────────────────────
// // FUNCTIONS (not top-level constants) so they always read the env AFTER
// // server/config/env.js has loaded .env.
// export const isProductionMode = () =>
//   (process.env.CASHFREE_ENV || "SANDBOX").trim().toUpperCase() === "PRODUCTION";

// export const getPaymentMode = () =>
//   isProductionMode() ? "production" : "sandbox";

// // Cashfree secret keys carry their environment in the prefix:
// //   cfsk_ma_test_...  -> sandbox      cfsk_ma_prod_...  -> production
// export const checkKeyMatchesMode = (
//   secretKey = process.env.CASHFREE_SECRET_KEY || "",
//   production = isProductionMode(),
// ) => {
//   const s = String(secretKey);
//   const looksTest = /_test_/i.test(s);
//   const looksProd = /_prod_/i.test(s);
//   if (production && looksTest)
//     return {
//       ok: false,
//       reason:
//         "CASHFREE_ENV=PRODUCTION but the secret key is a TEST/sandbox key.",
//     };
//   if (!production && looksProd)
//     return {
//       ok: false,
//       reason: "CASHFREE_ENV=SANDBOX but the secret key is a PRODUCTION key.",
//     };
//   if (!looksTest && !looksProd)
//     return {
//       ok: true,
//       reason:
//         "Key prefix not recognised; mode/key match could not be verified.",
//     };
//   return { ok: true, reason: "" };
// };

// // Called once at boot (index.js) so a wrong combination is loud immediately.
// export const logPaymentConfigAtBoot = () => {
//   if (!process.env.CASHFREE_APP_ID || !process.env.CASHFREE_SECRET_KEY) {
//     console.warn("[payments] Cashfree keys are not set — payments will fail.");
//     return;
//   }
//   const check = checkKeyMatchesMode();
//   console.log(`[payments] Cashfree mode: ${getPaymentMode().toUpperCase()}`);
//   if (!check.ok)
//     console.error(
//       `[payments] CONFIG ERROR: ${check.reason} Payments are blocked until fixed.`,
//     );
//   else if (check.reason) console.warn(`[payments] ${check.reason}`);
//   if (process.env.NODE_ENV === "production" && !isProductionMode())
//     console.warn(
//       "[payments] NODE_ENV=production but Cashfree is in SANDBOX mode.",
//     );
//   if (process.env.NODE_ENV !== "production" && isProductionMode())
//     console.warn(
//       "[payments] Cashfree PRODUCTION mode while NODE_ENV is not production — real money can move!",
//     );
// };

// let cashfreeClient = null;
// let cashfreeClientSignature = null;

// // Mode/key safety check runs on EVERY call; client is rebuilt if mode/keys change.
// const getClient = () => {
//   const production = isProductionMode();
//   const appId = process.env.CASHFREE_APP_ID;
//   const secretKey = process.env.CASHFREE_SECRET_KEY;

//   if (!appId || !secretKey) {
//     const err = new Error(
//       "Cashfree is not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY in server/.env",
//     );
//     err.statusCode = 500;
//     throw err;
//   }

//   const check = checkKeyMatchesMode(secretKey, production);
//   if (!check.ok) {
//     const err = new Error(`Payment configuration error: ${check.reason}`);
//     err.statusCode = 500;
//     throw err;
//   }

//   const signature = `${production}|${appId}|${secretKey}`;
//   if (cashfreeClient && cashfreeClientSignature === signature)
//     return cashfreeClient;

//   cashfreeClient = new Cashfree(
//     production ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX,
//     appId,
//     secretKey,
//   );
//   cashfreeClientSignature = signature;
//   return cashfreeClient;
// };

// const clientUrl = () =>
//   (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

// // ── Amount helpers (paise-exact, no floating point drift) ───────────────────
// export const toPaise = (value) => {
//   if (!["string", "number"].includes(typeof value) ||
//       !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null;
//   const [whole, decimal = ""] = String(value).split(".");
//   const paise = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
//   return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
// };

// // True only when BOTH amounts are real numbers and equal to the paisa.
// export const amountsMatch = (a, b) => {
//   const pa = toPaise(a);
//   const pb = toPaise(b);
//   return pa !== null && pb !== null && pa === pb;
// };

// // Cashfree rejects a repeated order_id (409), so a retry after an EXPIRED/TERMINATED
// // Cashfree order passes a new `cfOrderId` (e.g. "ORD-12-R2").
// // Cashfree accepts a 10-digit Indian number or "+<country code><number>" for others.
// // An international order never falls back to a guessed or dummy number.
// const customerPhoneFor = (order) => {
//   for (const candidate of [
//     order.buyerPhone,
//     order.shippingAddress?.alternatePhone,
//   ]) {
//     const phone = toCashfreePhone(candidate);
//     if (phone) return phone;
//   }
//   const country = canonicalCountry(
//     order.tax?.customerCountry || order.shippingAddress?.country || "India",
//   );
//   if (!country || country.key !== "india") {
//     const err = new Error(
//       "A valid phone number with country code is required for international payments.",
//     );
//     err.statusCode = 400;
//     throw err;
//   }
//   const digits = String(order.buyerPhone || order.shippingAddress?.alternatePhone || "").replace(/\D/g,"");
//   if (/^[6-9]\d{9}$/.test(digits)) return digits;
//   throw Object.assign(new Error("Add a valid phone number before payment."), {statusCode:400});
// };

// // Only an issued attempt or the exact reserved retry can settle an order.
// export function attemptNumber(order, id = order.cfOrderId) {
//   const base = order.orderNumber;
//   if (typeof id !== "string" || !isOrderNumber(base)) return 0;
//   if (id === base) return 1;
//   if (!id.startsWith(base + "-R")) return 0;
//   const suffix = id.slice(base.length + 2);
//   return /^[1-9]\d*$/.test(suffix) && Number.isSafeInteger(Number(suffix))
//     ? Number(suffix) : 0;
// }

// export function issuedAttempt(order, id) {
//   const n = attemptNumber(order, id);
//   const saved = attemptNumber(order);
//   const count = order.paymentAttempt ?? 0;
//   if (!n || (order.cfOrderId && !saved) || !Number.isSafeInteger(count) || count < 0 ||
//       count > saved + 1 || (saved && count && count < saved)) return false;
//   if (id === order.orderNumber + "-R1" && order.cfOrderId !== id) return false;
//   return n <= Math.max(saved, count);
// }

// export function matchesOrder(cf, order) {
//   return typeof cf?.order_currency === "string" &&
//     cf.order_currency.toUpperCase() === "INR" && amountsMatch(cf.order_amount, order.totalAmount);
// }

// export function matchesBuyer(data, order, required = false) {
//   const buyer = data?.customer_details;
//   if (buyer === undefined) return !required;
//   return !!order.userId && buyer?.customer_id === String(order.userId);
// }

// export function verifiedSuccess(payment, order, id) {
//   const raw = payment?.cf_payment_id;
//   const key = typeof raw === "string" ? raw : Number.isSafeInteger(raw) && raw > 0 ? String(raw) : "";
//   if (!/^[a-zA-Z0-9_-]{1,100}$/.test(key) || /^0+$/.test(key) ||
//       payment.payment_status !== "SUCCESS" ||
//       (payment.order_id !== undefined && payment.order_id !== id) ||
//       (payment.order_amount !== undefined && !amountsMatch(payment.order_amount, order.totalAmount)) ||
//       (payment.order_currency !== undefined && payment.order_currency !== "INR") ||
//       !matchesBuyer(payment, order)) return null;
//   const cur = payment.payment_currency;
//   const value = payment.payment_amount;
//   if (cur === undefined && value === undefined) return { cfPaymentId: key };
//   if (typeof cur !== "string" || !/^[a-zA-Z]{3}$/.test(cur) || toPaise(value) == null)
//     return null;
//   const currency = cur.toUpperCase();
//   if (currency === "INR" && !amountsMatch(value, order.totalAmount)) return null;
//   const international = payment.international_payment;
//   return { cfPaymentId: key, currencyDetails: {
//     cfPaymentCurrency: currency, cfPaymentAmount: Number(value),
//     cfInternational: currency !== "INR" || international === true || international?.international === true,
//   } };
// }

// // A PAID order alone has no payment identity. Read the payments for that
// // exact attempt. Pending or contradictory evidence never authorises a retry.
// export async function paymentEvidence(order, cf) {
//   const id = cf.order_id;
//   const { data } = await getClient().PGOrderFetchPayments(id, undefined, undefined, { timeout: 10000, maxRedirects: 0 });
//   if (!Array.isArray(data)) return null;
//   const found = new Map();
//   let uncertain = false;
//   for (const p of data) {
//     if (p?.order_id !== id) return null;
//     if (p.payment_status === "SUCCESS") {
//       const hit = verifiedSuccess(p, order, id);
//       if (!hit || p.payment_amount == null) return null;
//       if (found.has(hit.cfPaymentId) &&
//           JSON.stringify(found.get(hit.cfPaymentId)) !== JSON.stringify(hit)) return null;
//       found.set(hit.cfPaymentId, hit);
//     } else if (!["FAILED", "USER_DROPPED", "CANCELLED", "VOID"].includes(p.payment_status))
//       uncertain = true;
//   }
//   if (cf.order_status !== "PAID") return found.size || uncertain ? null : { clear: true };
//   if (!found.size) return null;
//   const [first, ...extraIds] = found.keys();
//   return { ...found.get(first), extraIds };
// }

// export const createPaymentSession = async (order, { cfOrderId } = {}) => {
//   const cashfree = getClient();
//   const customerPhone = customerPhoneFor(order);

//   const request = {
//     order_id: cfOrderId || order.orderNumber,
//     order_amount: order.totalAmount,
//     order_currency: "INR",
//     customer_details: {
//       customer_id: String(order.userId),
//       customer_name: order.buyerName,
//       customer_email: order.buyerEmail,
//       customer_phone: customerPhone,
//     },
//     order_meta: {
//       return_url: `${clientUrl()}/my-orders/${order._id}?payment=return`,
//       ...(process.env.PAYMENT_WEBHOOK_URL
//         ? { notify_url: process.env.PAYMENT_WEBHOOK_URL }
//         : {}),
//     },
//     // Unpaid Cashfree orders stop accepting payment after 24h. Our server
//     // auto-cancels unpaid website orders only after 48h.
//     order_expiry_time: new Date(order.review ? Math.min(+order.review.dueAt, +order.setReservedUntil || Infinity,
//       +order.review.pieceUntil || Infinity) - 30000 : Date.now() + 24 * 60 * 60 * 1000).toISOString(),
//   };

//   if (!toPaise(request.order_amount)) throw Error("Invalid payable amount.");
//   const response = await cashfree.PGCreateOrder(request, undefined, undefined, { timeout: 10000, maxRedirects: 0 });
//   const data = response?.data;
//   if (data?.order_id !== request.order_id || data.order_status !== "ACTIVE" ||
//       !matchesOrder(data, order) || !matchesBuyer(data, order, true))
//     throw Error("Unconfirmed payment session.");
//   return {
//     paymentSessionId: response.data.payment_session_id,
//     cfOrderId: response.data.order_id,
//   };
// };

// // Server-to-server status check (safety net when the webhook is delayed).
// // Read only. Every refund must match an issued attempt and a successful
// // payment recorded on this order. A flag or dashboard note is not evidence.
// export async function readRefunds(order) {
//   const unavailable = () => { throw Error("Refund verification unavailable."); };
//   const count = Math.max(order.paymentAttempt || 0, attemptNumber(order));
//   if (order.paymentStatus !== "paid" || !order.cfPaymentId || !Number.isSafeInteger(count) ||
//       count < 1 || count > 10 || !issuedAttempt(order,order.cfOrderId)) unavailable();
//   const paid = new Set([order.cfPaymentId,...(order.duplicatePaymentIds || [])]);
//   const seen = new Map(), totals = new Map();
//   const client = getClient();
//   const ids = new Set([order.cfOrderId,order.orderNumber]);
//   for (let n=2; n<=count; n++) ids.add(order.orderNumber+"-R"+n);
//   for (const id of ids) {
//     if (!issuedAttempt(order,id)) unavailable();
//     const {data} = await client.PGOrderFetchRefunds(id,undefined,undefined,{timeout:8000});
//     if (!Array.isArray(data)) unavailable();
//     if (!data.length) continue;
//     const {data:payments} = await client.PGOrderFetchPayments(id,undefined,undefined,{timeout:8000});
//     if (!Array.isArray(payments)) unavailable();
//     for (const r of data) {
//       const key = r?.cf_refund_id, pid = r?.cf_payment_id;
//       const amount = toPaise(r?.refund_amount);
//       if (!r || r.order_id !== id || !paid.has(pid) ||
//           typeof key !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(key) ||
//           !amount || !["SUCCESS","PENDING","ONHOLD","CANCELLED","FAILED"].includes(r.refund_status))
//         unavailable();
//       const hits = payments.filter(p => p?.order_id===id && verifiedSuccess(p,order,id)?.cfPaymentId===pid);
//       if (hits.length!==1) unavailable();
//       const payment = hits[0];
//       const limit = r.refund_currency === "INR" ? toPaise(order.totalAmount)
//         : r.refund_currency===payment.payment_currency ? toPaise(payment.payment_amount) : null;
//       if (!limit || amount>limit) unavailable();
//       const fingerprint = JSON.stringify([id,pid,amount,r.refund_currency,r.refund_status]);
//       if (seen.has(key)) {
//         if (seen.get(key).fingerprint !== fingerprint) unavailable();
//         continue;
//       }
//       const sum = totals.get(pid) || {currency:r.refund_currency, value:0, id};
//       if (sum.currency!==r.refund_currency || sum.id!==id) unavailable();
//       if (!["FAILED","CANCELLED"].includes(r.refund_status)) sum.value+=amount;
//       if (sum.value>limit) unavailable();
//       totals.set(pid,sum);
//       seen.set(key,{fingerprint, line:{status:r.refund_status, amount:amount/100, currency:r.refund_currency}});
//     }
//   }
//   return [...seen.values()].map(entry => entry.line);
// }

// export const fetchCashfreeOrder = async (cfOrderId) => {
//   const cashfree = getClient();
//   const response = await cashfree.PGFetchOrder(cfOrderId, undefined, undefined, { timeout: 10000, maxRedirects: 0 });
//   return response.data;
// };

// // HMAC-SHA256 webhook signature: base64( HMAC_SHA256(timestamp + rawBody, secretKey) )
// export const verifyWebhookSignature = (signature, rawBody, timestamp) => {
//   const secretKey = process.env.CASHFREE_SECRET_KEY;
//   if (typeof signature !== "string" || typeof timestamp !== "string" ||
//       !/^\d+$/.test(timestamp) || !secretKey || !rawBody ||
//       !(typeof rawBody === "string" || Buffer.isBuffer(rawBody)) ||
//       (Buffer.isBuffer(rawBody) && !Buffer.from(rawBody.toString("utf8")).equals(rawBody)))
//     return false;

//   const expected = crypto
//     .createHmac("sha256", secretKey)
//     .update(timestamp)
//     .update(rawBody)
//     .digest("base64");

//   const expectedBuf = Buffer.from(expected);
//   const receivedBuf = Buffer.from(signature);

//   if (expectedBuf.length !== receivedBuf.length) return false;
//   return crypto.timingSafeEqual(expectedBuf, receivedBuf);
// };

// // Evidence only. Neither key proves which reservation a failure belongs to.
// // Without an attempt ID, bodyKey can only detect byte-identical payloads.
// export function identifyCashfreeFailure(signature, rawBody, timestamp) {
//   if (typeof signature !== "string" || typeof timestamp !== "string" ||
//       !/^[0-9]+$/.test(timestamp)) return null;

//   const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
//   if (typeof body !== "string" || !body ||
//       (Buffer.isBuffer(rawBody) && !Buffer.from(body).equals(rawBody)) ||
//       !verifyWebhookSignature(signature, body, timestamp)) return null;

//   let event;
//   try {
//     event = JSON.parse(body, (key, value, context) => {
//       if (key !== "cf_payment_id" || typeof value !== "number") return value;
//       // Never build a key from a rounded or fractional payment identifier.
//       if (!Number.isSafeInteger(value) || value < 1 ||
//           (context?.source != null && context.source !== String(value)))
//         throw new TypeError("Invalid payment ID");
//       return String(value);
//     });
//   } catch {
//     return null;
//   }

//   const kind = event?.type;
//   if (kind !== "PAYMENT_FAILED_WEBHOOK" &&
//       kind !== "PAYMENT_USER_DROPPED_WEBHOOK") return null;

//   const order = event.data?.order;
//   const payment = event.data?.payment;
//   const validId = value => typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
//   const status = order?.order_status;
//   if (!validId(order?.order_id) ||
//       (status != null && (typeof status !== "string" ||
//         status.trim().toUpperCase() === "PAID")) ||
//       (payment != null && (typeof payment !== "object" || Array.isArray(payment))))
//     return null;

//   const state = payment?.payment_status;
//   if (state != null && (typeof state !== "string" ||
//       "PAYMENT_" + state.toUpperCase() + "_WEBHOOK" !== kind)) return null;

//   const id = payment?.cf_payment_id;
//   if (id != null && (!validId(id) || /^0+$/.test(id))) return null;

//   const digest = text => crypto.createHash("sha256").update(text).digest("hex");
//   const cfOrderId = order.order_id;
//   return Object.freeze({
//     cfOrderId,
//     bodyKey: digest("cashfree:failure:body:v1\n" + body),
//     attemptKey: id == null ? null :
//       digest(JSON.stringify(["cashfree:failure:attempt:v1", cfOrderId, id])),
//   });
// }

import { isOrderNumber } from "../utils/validators.js";
// FILE: server/services/paymentService.js
// PURPOSE: All direct communication with Cashfree lives HERE, and only here.
// The secret key never leaves this file / the server.
//
// .env (server): CASHFREE_APP_ID, CASHFREE_SECRET_KEY, CASHFREE_ENV=SANDBOX|PRODUCTION
//   CLIENT_URL          -> where the customer returns (http://localhost:3000)
//   PAYMENT_WEBHOOK_URL -> (optional) public https URL of /api/payments/webhook

import { Cashfree, CFEnvironment } from "cashfree-pg";
import crypto from "crypto";
import {
  canonicalCountry,
  toCashfreePhone,
} from "../utils/internationalRules.js";
import {
  getPaymentPolicyBootWarnings,
  resolvePaymentMethods,
} from "../utils/paymentMethodPolicy.js";

// ── Mode handling ───────────────────────────────────────────────────────────
// FUNCTIONS (not top-level constants) so they always read the env AFTER
// server/config/env.js has loaded .env.
export const isProductionMode = () =>
  (process.env.CASHFREE_ENV || "SANDBOX").trim().toUpperCase() === "PRODUCTION";

export function confirmsMethods(cf, policy) {
  if (!policy?.ok) return false;
  const value=cf?.order_meta?.payment_methods;
  if (!policy.international) return !value;
  if (typeof value!=="string") return false;
  const list=value.split(",").map(v=>v.trim()).sort();
  return list.join(",")===[...policy.methods].sort().join(",");
}

export const getPaymentMode = () =>
  isProductionMode() ? "production" : "sandbox";

// Cashfree secret keys carry their environment in the prefix:
//   cfsk_ma_test_...  -> sandbox      cfsk_ma_prod_...  -> production
export const checkKeyMatchesMode = (
  secretKey = process.env.CASHFREE_SECRET_KEY || "",
  production = isProductionMode(),
) => {
  const s = String(secretKey);
  const looksTest = /_test_/i.test(s);
  const looksProd = /_prod_/i.test(s);
  if (production && looksTest)
    return {
      ok: false,
      reason:
        "CASHFREE_ENV=PRODUCTION but the secret key is a TEST/sandbox key.",
    };
  if (!production && looksProd)
    return {
      ok: false,
      reason: "CASHFREE_ENV=SANDBOX but the secret key is a PRODUCTION key.",
    };
  if (!looksTest && !looksProd)
    return {
      ok: true,
      reason:
        "Key prefix not recognised; mode/key match could not be verified.",
    };
  return { ok: true, reason: "" };
};

// Called once at boot (index.js) so a wrong combination is loud immediately.
export const logPaymentConfigAtBoot = () => {
  if (!process.env.CASHFREE_APP_ID || !process.env.CASHFREE_SECRET_KEY) {
    console.warn("[payments] Cashfree keys are not set — payments will fail.");
    return;
  }
  const check = checkKeyMatchesMode();
  console.log(`[payments] Cashfree mode: ${getPaymentMode().toUpperCase()}`);
  if (!check.ok)
    console.error(
      `[payments] CONFIG ERROR: ${check.reason} Payments are blocked until fixed.`,
    );
  else if (check.reason) console.warn(`[payments] ${check.reason}`);
  if (process.env.NODE_ENV === "production" && !isProductionMode())
    console.warn(
      "[payments] NODE_ENV=production but Cashfree is in SANDBOX mode.",
    );
  if (process.env.NODE_ENV !== "production" && isProductionMode())
    console.warn(
      "[payments] Cashfree PRODUCTION mode while NODE_ENV is not production — real money can move!",
    );
  for (const warning of getPaymentPolicyBootWarnings()) {
    console.warn(`[payments] ${warning}`);
  }
};

let cashfreeClient = null;
let cashfreeClientSignature = null;

// Mode/key safety check runs on EVERY call; client is rebuilt if mode/keys change.
const getClient = () => {
  const production = isProductionMode();
  const appId = process.env.CASHFREE_APP_ID;
  const secretKey = process.env.CASHFREE_SECRET_KEY;

  if (!appId || !secretKey) {
    const err = new Error(
      "Cashfree is not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY in server/.env",
    );
    err.statusCode = 500;
    throw err;
  }

  const check = checkKeyMatchesMode(secretKey, production);
  if (!check.ok) {
    const err = new Error(`Payment configuration error: ${check.reason}`);
    err.statusCode = 500;
    throw err;
  }

  const signature = `${production}|${appId}|${secretKey}`;
  if (cashfreeClient && cashfreeClientSignature === signature)
    return cashfreeClient;

  cashfreeClient = new Cashfree(
    production ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX,
    appId,
    secretKey,
  );
  cashfreeClientSignature = signature;
  return cashfreeClient;
};

const clientUrl = () =>
  (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

// ── Amount helpers (paise-exact, no floating point drift) ───────────────────
export const toPaise = (value) => {
  if (
    !["string", "number"].includes(typeof value) ||
    !/^\d+(?:\.\d{1,2})?$/.test(String(value))
  )
    return null;
  const [whole, decimal = ""] = String(value).split(".");
  const paise = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
};

// True only when BOTH amounts are real numbers and equal to the paisa.
export const amountsMatch = (a, b) => {
  const pa = toPaise(a);
  const pb = toPaise(b);
  return pa !== null && pb !== null && pa === pb;
};

// Cashfree rejects a repeated order_id (409), so a retry after an EXPIRED/TERMINATED
// Cashfree order passes a new `cfOrderId` (e.g. "ORD-12-R2").
// Cashfree accepts a 10-digit Indian number or "+<country code><number>" for others.
// An international order never falls back to a guessed or dummy number.
const customerPhoneFor = (order) => {
  for (const candidate of [
    order.buyerPhone,
    order.shippingAddress?.alternatePhone,
  ]) {
    const phone = toCashfreePhone(candidate);
    if (phone) return phone;
  }
  const country = canonicalCountry(
    order.tax?.customerCountry || order.shippingAddress?.country || "India",
  );
  if (!country || country.key !== "india") {
    const err = new Error(
      "A valid phone number with country code is required for international payments.",
    );
    err.statusCode = 400;
    throw err;
  }
  const digits = String(
    order.buyerPhone || order.shippingAddress?.alternatePhone || "",
  ).replace(/\D/g, "");
  if (/^[6-9]\d{9}$/.test(digits)) return digits;
  throw Object.assign(new Error("Add a valid phone number before payment."), {
    statusCode: 400,
  });
};

// Validate local prerequisites before allocating a new attempt. No network request.
export function checkSessionInputs(order) {
  customerPhoneFor(order);
  getClient();
}

// Only an issued attempt or the exact reserved retry can settle an order.
export function attemptNumber(order, id = order.cfOrderId) {
  const base = order.orderNumber;
  if (typeof id !== "string" || !isOrderNumber(base)) return 0;
  if (id === base) return 1;
  if (!id.startsWith(base + "-R")) return 0;
  const suffix = id.slice(base.length + 2);
  return /^[1-9]\d*$/.test(suffix) && Number.isSafeInteger(Number(suffix))
    ? Number(suffix)
    : 0;
}

export function issuedAttempt(order, id) {
  const n = attemptNumber(order, id);
  const saved = attemptNumber(order);
  const count = order.paymentAttempt ?? 0;
  if (
    !n ||
    (order.cfOrderId && !saved) ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > saved + 1 ||
    (saved && count && count < saved)
  )
    return false;
  if (id === order.orderNumber + "-R1" && order.cfOrderId !== id) return false;
  return n <= Math.max(saved, count);
}

export function matchesOrder(cf, order) {
  return (
    typeof cf?.order_currency === "string" &&
    cf.order_currency.toUpperCase() === "INR" &&
    amountsMatch(cf.order_amount, order.totalAmount)
  );
}

export function matchesBuyer(data, order, required = false) {
  const buyer = data?.customer_details;
  if (buyer === undefined) return !required;
  return !!order.userId && buyer?.customer_id === String(order.userId);
}

export function verifiedSuccess(payment, order, id) {
  const raw = payment?.cf_payment_id;
  const key =
    typeof raw === "string"
      ? raw
      : Number.isSafeInteger(raw) && raw > 0
        ? String(raw)
        : "";
  if (
    !/^[a-zA-Z0-9_-]{1,100}$/.test(key) ||
    /^0+$/.test(key) ||
    payment.payment_status !== "SUCCESS" ||
    (payment.order_id !== undefined && payment.order_id !== id) ||
    (payment.order_amount !== undefined &&
      !amountsMatch(payment.order_amount, order.totalAmount)) ||
    (payment.order_currency !== undefined &&
      payment.order_currency !== "INR") ||
    !matchesBuyer(payment, order)
  )
    return null;
  const cur = payment.payment_currency;
  const value = payment.payment_amount;
  if (cur === undefined && value === undefined) return { cfPaymentId: key };
  if (
    typeof cur !== "string" ||
    !/^[a-zA-Z]{3}$/.test(cur) ||
    toPaise(value) == null
  )
    return null;
  const currency = cur.toUpperCase();
  if (currency === "INR" && !amountsMatch(value, order.totalAmount))
    return null;
  const international = payment.international_payment;
  return {
    cfPaymentId: key,
    currencyDetails: {
      cfPaymentCurrency: currency,
      cfPaymentAmount: Number(value),
      cfInternational:
        currency !== "INR" ||
        international === true ||
        international?.international === true,
    },
  };
}

// A PAID order alone has no payment identity. Read the payments for that
// exact attempt. Pending or contradictory evidence never authorises a retry.
export async function paymentEvidence(order, cf) {
  const id = cf.order_id;
  const { data } = await getClient().PGOrderFetchPayments(id, undefined, undefined, { timeout: 10000, maxRedirects: 0 });
  if (!Array.isArray(data)) return null;
  const found = new Map();
  let uncertain = false;
  for (const p of data) {
    if (p?.order_id !== id) return null;
    if (p.payment_status === "SUCCESS") {
      const hit = verifiedSuccess(p, order, id);
      if (!hit || p.payment_amount == null) return null;
      if (
        found.has(hit.cfPaymentId) &&
        JSON.stringify(found.get(hit.cfPaymentId)) !== JSON.stringify(hit)
      )
        return null;
      found.set(hit.cfPaymentId, hit);
    } else if (
      !["FAILED", "USER_DROPPED", "CANCELLED", "VOID"].includes(
        p.payment_status,
      )
    )
      uncertain = true;
  }
  if (cf.order_status !== "PAID")
    return found.size || uncertain ? null : { clear: true };
  if (!found.size) return null;
  const [first, ...extraIds] = found.keys();
  return { ...found.get(first), extraIds };
}

// Keep the gateway deadline inside every active reservation and quote.
export function paymentDeadline(order,shippingExpiry) {
  const limits=[+order.review?.dueAt];
  if(order.setStockReserved || order.setReservedUntil || order.items?.some(i=>i.setId && i.colour))
    limits.push(+order.setReservedUntil);
  if(order.review?.pieceUntil!=null) limits.push(+order.review.pieceUntil);
  if(shippingExpiry!=null) limits.push(+shippingExpiry);
  return Math.min(...limits)-30000;
}
export function enoughTime(order,shippingExpiry,providerExpiry) {
  const deadline=paymentDeadline(order,shippingExpiry);
  const provider=providerExpiry==null?deadline:Date.parse(providerExpiry);
  return Number.isFinite(deadline) && Number.isFinite(provider) &&
    Math.min(deadline,provider)>Date.now()+5*60000+10000;
}
export const createPaymentSession = async (
  order,
  { cfOrderId, clientHints, shippingExpiry } = {},
) => {
  const orderCountry =
    order.shippingAddress?.country || order.tax?.customerCountry || "India";
  const policy = resolvePaymentMethods({
    country: orderCountry,
    currency: order.tax?.currency || "INR",
    clientHints,
  });
  if (!policy.ok) {
    const err = new Error(policy.error);
    err.statusCode = policy.statusCode;
    err.code = policy.code;
    throw err;
  }

  const cashfree = getClient();
  const customerPhone = customerPhoneFor(order);

  const request = {
    order_id: cfOrderId || order.orderNumber,
    order_amount: order.totalAmount,
    order_currency: "INR",
    customer_details: {
      customer_id: String(order.userId),
      customer_name: order.buyerName,
      customer_email: order.buyerEmail,
      customer_phone: customerPhone,
    },
    order_meta: {
      return_url: `${clientUrl()}/my-orders/${order._id}?payment=return`,
      ...(process.env.PAYMENT_WEBHOOK_URL
        ? { notify_url: process.env.PAYMENT_WEBHOOK_URL }
        : {}),
      ...(policy.paymentMethodsParam
        ? { payment_methods: policy.paymentMethodsParam }
        : {}),
    },
    // Unpaid Cashfree orders stop accepting payment after 24h. Our server
    // auto-cancels unpaid website orders only after 48h.
    order_expiry_time: new Date(
      order.review
        ? paymentDeadline(order,shippingExpiry)
        : Date.now() + 24 * 60 * 60 * 1000,
    ).toISOString(),
  };

  if (!toPaise(request.order_amount)) throw Error("Invalid payable amount.");
  if(order.review && !enoughTime(order,shippingExpiry))
    throw Object.assign(new Error("Refresh My Orders. The safe payment window ended."),{statusCode:409});
  const response = await cashfree.PGCreateOrder(request, undefined, undefined, { timeout: 10000, maxRedirects: 0 });
  const data = response?.data;
  if (
    data?.order_id !== request.order_id ||
    data.order_status !== "ACTIVE" ||
    !matchesOrder(data, order) ||
    !matchesBuyer(data, order, true)
  )
    throw Error("Unconfirmed payment session.");
  if (!confirmsMethods(data,policy)) {
    throw Object.assign(new Error("Payment methods could not be verified. Check My Orders."),{
      statusCode:409,code:"PAYMENT_RESTRICTIONS_UNVERIFIED"});
  }
  return {
    paymentSessionId: response.data.payment_session_id,
    cfOrderId: response.data.order_id,
    ...(data.order_expiry_time?{expiresAt:data.order_expiry_time}:{}),
    requiresRedirect: policy.requiresRedirectForApplePay,
  };
};

// Server-to-server status check (safety net when the webhook is delayed).
// Read only. Every refund must match an issued attempt and a successful
// payment recorded on this order. A flag or dashboard note is not evidence.
export async function readRefunds(order, resolutionRefs = null) {
  const unavailable = () => {
    throw Error("Refund verification unavailable.");
  };
  const count = Math.max(order.paymentAttempt || 0, attemptNumber(order));
  if (
    order.paymentStatus !== "paid" ||
    !order.cfPaymentId ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 10 ||
    !issuedAttempt(order, order.cfOrderId)
  )
    unavailable();
  const paid = new Set([
    order.cfPaymentId,
    ...(order.duplicatePaymentIds || []),
  ]);
  const seen = new Map(),
    totals = new Map();
  const client = getClient();
  const ids = new Set([order.cfOrderId, order.orderNumber]);
  for (let n = 2; n <= count; n++) ids.add(order.orderNumber + "-R" + n);
  for (const id of ids) {
    if (!issuedAttempt(order, id)) unavailable();
    const { data } = await client.PGOrderFetchRefunds(
      id,
      undefined,
      undefined,
      { timeout: 8000, maxRedirects: 0 },
    );
    if (!Array.isArray(data)) unavailable();
    if (!data.length) continue;
    const { data: payments } = await client.PGOrderFetchPayments(
      id,
      undefined,
      undefined,
      { timeout: 8000, maxRedirects: 0 },
    );
    if (!Array.isArray(payments)) unavailable();
    for (const r of data) {
      const key = r?.cf_refund_id,
        pid = r?.cf_payment_id;
      const amount = toPaise(r?.refund_amount);
      if (
        !r ||
        r.order_id !== id ||
        !paid.has(pid) ||
        typeof key !== "string" ||
        !/^[A-Za-z0-9_-]{1,120}$/.test(key) ||
        !amount ||
        !["SUCCESS", "PENDING", "ONHOLD", "CANCELLED", "FAILED"].includes(
          r.refund_status,
        )
      )
        unavailable();
      const hits = payments.filter(
        (p) =>
          p?.order_id === id &&
          verifiedSuccess(p, order, id)?.cfPaymentId === pid,
      );
      if (hits.length !== 1) unavailable();
      const payment = hits[0];
      const limit =
        r.refund_currency === "INR"
          ? toPaise(order.totalAmount)
          : r.refund_currency === payment.payment_currency
            ? toPaise(payment.payment_amount)
            : null;
      if (!limit || amount > limit) unavailable();
      const fingerprint = JSON.stringify([
        id,
        pid,
        amount,
        r.refund_currency,
        r.refund_status,
      ]);
      if (seen.has(key)) {
        if (seen.get(key).fingerprint !== fingerprint) unavailable();
        continue;
      }
      const sum = totals.get(pid) || {
        currency: r.refund_currency,
        value: 0,
        id,
      };
      if (sum.currency !== r.refund_currency || sum.id !== id) unavailable();
      if (!["FAILED", "CANCELLED"].includes(r.refund_status))
        sum.value += amount;
      if (sum.value > limit) unavailable();
      totals.set(pid, sum);
      seen.set(key, {
        fingerprint, pid, limit, amount,
        line: {
          status: r.refund_status,
          amount: amount / 100,
          currency: r.refund_currency,
        },
      });
    }
  }
  if (resolutionRefs) {
    // Cancelled orders owe the original and all duplicates. A retained sale
    // owes only its extra charges. No automatic resolution for other disputes.
    const required = new Set(order.duplicatePaymentIds || []);
    if (order.status==="cancelled" || (["shipped","delivered"].includes(order.status) &&
        order.cancellation?.state==="approved" &&
        ["shipped","delivered"].includes(order.cancellation.stage))) required.add(order.cfPaymentId);
    if (!required.size || seen.size!==resolutionRefs.length ||
        resolutionRefs.some(ref=>!seen.has(ref))) unavailable();
    const complete = new Set();
    for (const entry of seen.values()) {
      if (!required.has(entry.pid) || entry.line.status!=="SUCCESS" ||
          totals.get(entry.pid)?.value!==entry.limit) unavailable();
      complete.add(entry.pid);
    }
    if (complete.size!==required.size) unavailable();
    return resolutionRefs.map(ref=>({reference:ref,...seen.get(ref).line}));
  }
  return [...seen.values()].map((entry) => entry.line);
}

export const fetchCashfreeOrder = async (cfOrderId) => {
  const cashfree = getClient();
  const response = await cashfree.PGFetchOrder(cfOrderId, undefined, undefined, { timeout: 10000, maxRedirects: 0 });
  return response.data;
};

// HMAC-SHA256 webhook signature: base64( HMAC_SHA256(timestamp + rawBody, secretKey) )
export const verifyWebhookSignature = (signature, rawBody, timestamp) => {
  const secretKey = process.env.CASHFREE_SECRET_KEY;
  if (
    typeof signature !== "string" ||
    typeof timestamp !== "string" ||
    !/^\d+$/.test(timestamp) ||
    !secretKey ||
    !rawBody ||
    !(typeof rawBody === "string" || Buffer.isBuffer(rawBody)) ||
    (Buffer.isBuffer(rawBody) &&
      !Buffer.from(rawBody.toString("utf8")).equals(rawBody))
  )
    return false;

  const expected = crypto
    .createHmac("sha256", secretKey)
    .update(timestamp)
    .update(rawBody)
    .digest("base64");

  const expectedBuf = Buffer.from(expected);
  const receivedBuf = Buffer.from(signature);

  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
};

// Evidence only. Neither key proves which reservation a failure belongs to.
// Without an attempt ID, bodyKey can only detect byte-identical payloads.
export function identifyCashfreeFailure(signature, rawBody, timestamp) {
  if (
    typeof signature !== "string" ||
    typeof timestamp !== "string" ||
    !/^[0-9]+$/.test(timestamp)
  )
    return null;

  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
  if (
    typeof body !== "string" ||
    !body ||
    (Buffer.isBuffer(rawBody) && !Buffer.from(body).equals(rawBody)) ||
    !verifyWebhookSignature(signature, body, timestamp)
  )
    return null;

  let event;
  try {
    event = JSON.parse(body, (key, value, context) => {
      if (key !== "cf_payment_id" || typeof value !== "number") return value;
      // Never build a key from a rounded or fractional payment identifier.
      if (
        !Number.isSafeInteger(value) ||
        value < 1 ||
        (context?.source != null && context.source !== String(value))
      )
        throw new TypeError("Invalid payment ID");
      return String(value);
    });
  } catch {
    return null;
  }

  const kind = event?.type;
  if (
    kind !== "PAYMENT_FAILED_WEBHOOK" &&
    kind !== "PAYMENT_USER_DROPPED_WEBHOOK"
  )
    return null;

  const order = event.data?.order;
  const payment = event.data?.payment;
  const validId = (value) =>
    typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
  const status = order?.order_status;
  if (
    !validId(order?.order_id) ||
    (status != null &&
      (typeof status !== "string" || status.trim().toUpperCase() === "PAID")) ||
    (payment != null && (typeof payment !== "object" || Array.isArray(payment)))
  )
    return null;

  const state = payment?.payment_status;
  if (
    state != null &&
    (typeof state !== "string" ||
      "PAYMENT_" + state.toUpperCase() + "_WEBHOOK" !== kind)
  )
    return null;

  const id = payment?.cf_payment_id;
  if (id != null && (!validId(id) || /^0+$/.test(id))) return null;

  const digest = (text) =>
    crypto.createHash("sha256").update(text).digest("hex");
  const cfOrderId = order.order_id;
  return Object.freeze({
    cfOrderId,
    bodyKey: digest("cashfree:failure:body:v1\n" + body),
    attemptKey:
      id == null
        ? null
        : digest(
            JSON.stringify(["cashfree:failure:attempt:v1", cfOrderId, id]),
          ),
  });
}
