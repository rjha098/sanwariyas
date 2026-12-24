// FILE: server/services/shippingService.js
// Configurable shipping: per-state / per-country rates, chargeable weight, and manual quotes
// for destinations without a live rate. All amounts are decided here, never by the browser.

import crypto from "crypto";
import ShippingSettings from "../models/ShippingSettings.js";
import ShippingRate from "../models/ShippingRate.js";
import ShippingQuote from "../models/ShippingQuote.js";
import Notification from "../models/Notification.js";
import Order from "../models/Order.js";
import { COUNTRY_DIAL_CODES } from "../utils/countryDialCodes.js";
import { canonicalCountry } from "../utils/internationalRules.js";
import { getStateCode, isIndiaCountry } from "../utils/gst.js";

const fail = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

export const QUOTE_MESSAGE = "Contact for Shipping Quote";

const INDIA_REGIONS = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
];

const norm = (v) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();

// India state names are keyed by their GST state code so spelling variants (Orissa/Odisha,
// NCT of Delhi/Delhi) always reach the same rate row.
const indiaKey = (state) => {
  const code = getStateCode(state);
  if (!code) return "";
  const region = INDIA_REGIONS.find((r) => getStateCode(r) === code);
  return region ? norm(region) : "";
};

const countryKey = (country) => canonicalCountry(country)?.key || norm(country);

// ───────────────────────────── settings + seed ─────────────────────────────

export const getSettings = async () =>
  (await ShippingSettings.findById("default").lean()) || {
    _id: "default",
    enabled: false,
    defaultPieceWeightGrams: 300,
    slabKg: 0.5,
    quoteValidityDays: 7,
  };

const toNumber = (v, { min = 0, max = 1e7 } = {}) => {
  if (typeof v !== "number" &&
      (typeof v !== "string" || !/^\d+(?:\.\d+)?$/.test(v.trim()))) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
};

export const updateSettings = async (patch, actor) => {
  const set = {};
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean")
      throw fail("enabled must be true or false.");
    set.enabled = patch.enabled;
  }
  if (patch.defaultPieceWeightGrams !== undefined) {
    const n = toNumber(patch.defaultPieceWeightGrams, { min: 1, max: 50000 });
    if (n === null)
      throw fail("Default piece weight must be between 1 and 50000 grams.");
    set.defaultPieceWeightGrams = n;
  }
  if (patch.slabKg !== undefined) {
    const n = toNumber(patch.slabKg, { min: 0.1, max: 50 });
    if (n === null) throw fail("Weight slab must be between 0.1 and 50 kg.");
    set.slabKg = n;
  }
  if (patch.quoteValidityDays !== undefined) {
    const n = toNumber(patch.quoteValidityDays, { min: 1, max: 90 });
    if (n === null || !Number.isInteger(n))
      throw fail("Quote validity must be 1 to 90 whole days.");
    set.quoteValidityDays = n;
  }
  set.updatedBy = String(actor || "admin");
  const before = await getSettings();
  const after = await ShippingSettings.findByIdAndUpdate(
    "default",
    { $set: set },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();
  return { before, after };
};

// Creates a row for every Indian state/UT and every known country. Values are DEMO figures,
// inactive and in manual-quote mode, so they can be edited but never charge a customer until
// an admin switches a row on. Safe to call repeatedly.
export const ensureSeeded = async () => {
  const ops = [];
  for (const name of INDIA_REGIONS) {
    ops.push({
      updateOne: {
        filter: { scope: "india", key: norm(name) },
        update: {
          $setOnInsert: {
            scope: "india",
            key: norm(name),
            name,
            mode: "quote",
            active: false,
            isDemo: true,
            baseCharge: 100,
            baseWeightKg: 1,
            perKgCharge: 40,
            estimatedDays: "3-7 days",
          },
        },
        upsert: true,
      },
    });
  }
  for (const [key, entry] of Object.entries(COUNTRY_DIAL_CODES)) {
    if (key === "india") continue;
    ops.push({
      updateOne: {
        filter: { scope: "international", key },
        update: {
          $setOnInsert: {
            scope: "international",
            key,
            name: entry.name,
            mode: "quote",
            active: false,
            isDemo: true,
            estimatedDays: "7-14 days",
          },
        },
        upsert: true,
      },
    });
  }
  if (ops.length) await ShippingRate.bulkWrite(ops, { ordered: false });
};

export const listRates = async ({
  scope,
  search = "",
  page = 1,
  limit = 50,
} = {}) => {
  await ensureSeeded();
  const query = {};
  if (["india", "international"].includes(scope)) query.scope = scope;
  if (search && String(search).trim()) {
    query.name = new RegExp(
      String(search)
        .trim()
        .slice(0, 60)
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
  }
  const lim = Math.min(300, Math.max(1, parseInt(limit, 10) || 50));
  const pg = Math.max(1, parseInt(page, 10) || 1);
  const [rows, total] = await Promise.all([
    ShippingRate.find(query)
      .sort({ scope: 1, name: 1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .lean(),
    ShippingRate.countDocuments(query),
  ]);
  return {
    rates: rows,
    pagination: {
      total,
      page: pg,
      limit: lim,
      pages: Math.max(1, Math.ceil(total / lim)),
    },
  };
};

export const updateRate = async (id, patch, actor) => {
  const existing = await ShippingRate.findById(id).lean();
  if (!existing) throw fail("Shipping rate not found.", 404);
  const set = {};
  if (patch.mode !== undefined) {
    if (!["rate", "quote"].includes(patch.mode))
      throw fail('Mode must be "rate" or "quote".');
    set.mode = patch.mode;
  }

  if (existing.scope === "international") {
    if (patch.perPieceCharge !== undefined || patch.mode === "rate")
      throw fail("International shipping requires a weight-based quote.");
    set.mode = "quote";
    const currency = String(patch.currency ?? existing.currency ?? "").trim().toUpperCase();
    if (patch.active !== false || patch.perKgCharge !== undefined) {
      if (!/^[A-Z]{3}$/.test(currency)) throw fail("Enter the three-letter rate currency.");
      set.currency = currency;
      set.perKgCharge = Number(scaled(patch.perKgCharge, 100, "per-kg rate")) / 100;
      set.incrementKg = Number(scaled(patch.incrementKg, 1000, "weight increment in kg")) / 1000;
      set.volumetricDivisor = patch.volumetricDivisor === "" || patch.volumetricDivisor == null
        ? null : Number(scaled(patch.volumetricDivisor, 1, "volumetric divisor"));
      set.isDemo = false;
    }
  } else if (patch.byWeight === true) {
    if (patch.mode !== "rate" || patch.perPieceCharge != null)
      throw fail("Select one shipping rate type.");
    set.perPieceCharge = 0;
    set.currency = "INR";
    set.perKgCharge = Number(scaled(patch.perKgCharge, 100, "per-kg rate")) / 100;
    set.incrementKg = Number(scaled(patch.incrementKg, 1000, "weight increment in kg")) / 1000;
    set.isDemo = false;
  } else if (patch.perPieceCharge !== undefined) {
    const n = toNumber(patch.perPieceCharge, {
      min: 0,
      max: 1e6,
    });

    if (n === null) {
      throw fail("Invalid per-piece rate.");
    }

    set.perPieceCharge = Math.round(n * 100) / 100;
  }

  if (patch.estimatedDays !== undefined)
    set.estimatedDays = String(patch.estimatedDays).trim().slice(0, 60);
  if (patch.active !== undefined) {
    if (typeof patch.active !== "boolean")
      throw fail("active must be true or false.");
    set.active = patch.active;
  }
  const merged = { ...existing, ...set };

  if (merged.active && merged.mode === "rate" && !(merged.perPieceCharge > 0) && patch.byWeight !== true) {
    throw fail("Enter a positive per-piece rate.");
  }

  // Editing figures confirms a human has looked at them: the row is no longer "demo".

  if (set.perPieceCharge > 0) {
    set.isDemo = false;
  }

  set.updatedBy = String(actor || "admin");
  const after = await ShippingRate.findOneAndUpdate(
    { _id: id, active: existing.active, mode: existing.mode,
      perPieceCharge: existing.perPieceCharge ?? null, updatedAt: existing.updatedAt ?? null },
    { $set: set },
    { new: true },
  ).lean();
  if (!after) throw fail("The rate changed. Refresh and retry.", 409);
  return { before: existing, after };
};

// ───────────────────────────── calculation ─────────────────────────────

const round2 = (n) => Math.round(n * 100) / 100;

export const chargeableWeightKg = (totalWeightKg, slabKg = 0.5) =>
  totalWeightKg <= 0
    ? 0
    : round2(Math.ceil(totalWeightKg / slabKg - 1e-9) * slabKg);

export const cartWeightKg = (items, settings) => {
  const grams = items.reduce(
    (sum, i) =>
      sum +
      i.pieces *
        (i.unitWeightGrams > 0
          ? i.unitWeightGrams
          : settings.defaultPieceWeightGrams),
    0,
  );
  return grams / 1000;
};

export const cartSignature = (items, address) => {
  const lines = items.map((i) => JSON.stringify([
    String(i.product), i.setId || "", i.colour || "", i.pieces, i.sets,
    i.pricePerPiece, i.piecesPerSet, i.unitWeightGrams,
    (i.setSizes || []).map((s) => [s.size, s.qty]),
  ])).sort();
  const text = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const dest = [
    countryKey(address.country),
    isIndiaCountry(address.country) ? indiaKey(address.state) : text(address.state),
    text(address.city), text(address.pincode), text(address.addressLine1), text(address.addressLine2),
  ];
  return crypto.createHash("sha256").update(JSON.stringify([lines, dest])).digest("hex");
};

// International rates are explicitly configured per destination. Ignore old demo
// values and per-piece rates. Use integers through slab ceiling and money rounding.
function scaled(value, scale, label) {
  const n = toNumber(value);
  const units = Math.round(n * scale);
  if (!n || !Number.isSafeInteger(units) || units / scale !== n)
    throw fail("Invalid " + label + ". Enter a positive value with supported precision.");
  return BigInt(units);
}

function parcelRate(rate, body) {
  if (!rate?.active || rate.isDemo || rate.mode !== (rate.scope === "india" ? "rate" : "quote") || !rate.incrementKg ||
      !/^[A-Z]{3}$/.test(rate.currency || ""))
    throw fail("Configure a live international rate for this destination first.", 409);
  const grams = scaled(body.actualKg, 1000, "parcel weight (kg, up to three decimals)");
  const increment = scaled(rate.incrementKg, 1000, "weight increment");
  const cost = scaled(rate.perKgCharge, 100, "per-kg rate");
  const dims = [body.lengthCm, body.widthCm, body.heightCm];
  let volume = 0n, divisor = 1n;
  if (dims.some(d => d !== "" && d != null)) {
    // mm³ / (cm³/kg) = grams.
    volume = dims.reduce((v, d) => v * scaled(d, 10, "dimension (cm, one decimal)"), 1n);
    divisor = scaled(rate.volumetricDivisor, 1, "volumetric divisor (cm³/kg)");
  }
  const higher = grams * divisor > volume ? grams * divisor : volume;
  const step = increment * divisor;
  const chargeable = ((higher + step - 1n) / step) * increment;
  const cents = (chargeable * cost + 500n) / 1000n;
  if (!cents || cents > 10000000000n || chargeable > BigInt(Number.MAX_SAFE_INTEGER))
    throw fail("Check the parcel dimensions and shipping charge.");
  return {
    actualKg: Number(grams) / 1000,
    ...(volume ? {
      lengthCm: Number(body.lengthCm), widthCm: Number(body.widthCm), heightCm: Number(body.heightCm),
      volumetricDivisor: rate.volumetricDivisor,
    } : {}),
    volumetricKg: Number(volume) / Number(divisor) / 1000,
    incrementKg: rate.incrementKg, chargeableKg: Number(chargeable) / 1000,
    perKgCharge: rate.perKgCharge, currency: rate.currency, amount: Number(cents) / 100,
  };
}

export const validCheckout = value => typeof value === "string" &&
  /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);

function boundTo(q, checkoutId, shippingAddressId) {
  return validCheckout(checkoutId) && q.checkoutId === checkoutId &&
    q.shippingAddressId && String(q.shippingAddressId) === String(shippingAddressId);
}

// Only gate session initiation. A payment already received must still be
// reconciled even after expiry or cancellation.
export async function requirePayableShipping(order) {
  if (isIndiaCountry(order.shippingAddress?.country)) return;
  const s = order.shipping;
  const invalid = () => fail("A fresh approved shipping quote is required before payment.", 409);
  if (s?.method !== "quote" || !s.quoteId || !s.calculation || !s.checkoutId) throw invalid();
  const q = await ShippingQuote.findOne({
    _id: s.quoteId, orderId: order._id, userId: order.userId, status: "used",
    validUntil: { $gt: new Date() }, approvedAt: { $type: "date" },
    signature: cartSignature(order.items, order.shippingAddress),
    amountInr: s.charge, amount: s.quoteAmount, currency: s.quoteCurrency,
    __v: s.quoteRevision,
  }).read("primary").lean();
  if (!q || !boundTo(q, s.checkoutId, s.shippingAddressId) || !(q.amountInr > 0) ||
      q.amountInr !== order.tax?.shippingAmount ||
      JSON.stringify(q.calculation) !== JSON.stringify(s.calculation)) throw invalid();
  return q.validUntil;
}

// The outbox flag is committed with the reviewed quote. A deterministic
// notification id lets concurrent delivery and retry share one save hook.
export async function deliverShippingNotices(userId, quoteId) {
  if (!userId) return;
  const rows = await ShippingQuote.find({
    userId, ...(quoteId ? { _id: quoteId } : {}), noticePending: true,
    status: "quoted", validUntil: { $gt: new Date() },
  }).limit(10).lean();
  for (const q of rows) {
    const key = crypto.createHash("sha256").update("shipping-ready:" + q._id + ":" + q.__v)
      .digest("hex").slice(0, 24);
    const notice = {
      _id: key, recipientId: q.userId, type: "system",
      title: "Your shipping quote is ready.",
      message: q.currency + " " + q.amount.toFixed(2) +
        (q.currency === "INR" ? "" : " (INR " + q.amountInr.toFixed(2) + " payable)") +
        " · Expires " + q.validUntil.toUTCString() + ". Review and approve to pay.",
      link: "/checkout?shippingQuote=" + q._id,
    };
    try { await Notification.create(notice); }
    catch (error) {
      if (!await Notification.exists(notice)) throw error;
    }
    await ShippingQuote.updateOne({ _id: q._id, userId, __v: q.__v, noticePending: true },
      { $unset: { noticePending: 1 } }, { timestamps: false });
  }
}


const findRate = async (address) => {
  if (isIndiaCountry(address.country)) {
    const key = indiaKey(address.state);
    return key ? ShippingRate.findOne({ scope: "india", key }).lean() : null;
  }
  return ShippingRate.findOne({
    scope: "international",
    key: countryKey(address.country),
  }).lean();
};

const NO_SHIPPING = {
  enabled: false,
  method: "none",
  charge: 0,
  currency: "INR",
  requiresQuote: false,
};

// Decides the shipping for a cart + destination.
// -> { enabled, method: none|rate|quote, charge, requiresQuote, message, ... }
export const resolveShipping = async ({ items, address, userId, quoteId, checkoutId, shippingAddressId }) => {
  const settings = await getSettings();
  const domestic = isIndiaCountry(address.country);
  if (domestic && !settings.enabled) return NO_SHIPPING;

  const totalWeightKg = cartWeightKg(items, settings);
  const chargeableKg = domestic ? chargeableWeightKg(totalWeightKg, settings.slabKg) : 0;
  const base = { enabled: true, totalWeightKg, chargeableKg, currency: "INR" };
  const rate = await findRate(address);
  // Legacy per-piece rows (including seeded per-kg demo data) never opt in implicitly.
  const weightRate = domestic && rate?.active && !rate.isDemo && rate.mode === "rate" &&
    rate.perPieceCharge === 0 && rate.currency === "INR" && rate.incrementKg > 0 && rate.perKgCharge > 0;
  if (weightRate || !domestic) {
    const known = items.every(i=>Number.isSafeInteger(i.unitWeightGrams) && i.unitWeightGrams > 0);
    if (!known) {
      base.totalWeightKg = base.chargeableKg = 0;
      base.estimateUnavailable = true;
    } else if (rate?.active && !rate.isDemo && rate.incrementKg && rate.perKgCharge && rate.currency) {
      const calc = parcelRate(rate, {actualKg:totalWeightKg});
      base.estimate = calc;
      base.chargeableKg = calc.chargeableKg;
    }
    if (weightRate) return { ...base, method:"rate", rateKey:"india:"+rate.key,
      rateName:rate.name, perKgCharge:rate.perKgCharge, charge:base.estimate?.amount ?? 0,
      estimatedDays:rate.estimatedDays || "", requiresQuote:false };
  }

  if (domestic && rate?.active && rate.mode === "rate" && Number.isFinite(rate.perPieceCharge) && rate.perPieceCharge > 0) {
    const totalPieces = items.reduce(
      (sum, item) => sum + Number(item.pieces || 0),
      0,
    );

    const charge = round2(totalPieces * rate.perPieceCharge);

    return {
      ...base,
      method: "rate",
      charge,
      requiresQuote: false,
      estimatedDays: rate.estimatedDays || "",
      rateKey: `${rate.scope}:${rate.key}`,
      rateName: rate.name,

      perPieceCharge: rate.perPieceCharge,
    };
  }

  // No live rate: only an approved, unexpired quote for THIS cart and destination can unlock payment.
  if (quoteId) {
    const quote = await validateApprovedQuote({
      quoteId, checkoutId, shippingAddressId,
      userId,
      items,
      address,
    });
    return {
      ...base,
      method: "quote",
      charge: quote.amountInr,
      requiresQuote: false,
      estimatedDays: quote.estimatedDays || "",
      quoteId: quote._id,
      orderId: quote.orderId,
      signature: quote.signature,
      quoteCurrency: quote.currency,
      quoteAmount: quote.amount,
      ...(!domestic ? {
        checkoutId, shippingAddressId: quote.shippingAddressId, quoteRevision: quote.__v,
        calculation: quote.calculation, perKgCharge: quote.calculation.perKgCharge,
        chargeableKg: quote.calculation.chargeableKg, totalWeightKg: quote.totalWeightKg,
      } : {}),
      rateName: "Approved shipping quote",
    };
  }
  return {
    ...base,
    method: "none",
    charge: 0,
    requiresQuote: true,
    message: QUOTE_MESSAGE,
  };
};

// ───────────────────────────── manual quotes ─────────────────────────────

const unexpired = (q) => q.validUntil instanceof Date && q.validUntil.getTime() > Date.now();

async function currentQuote(q) {
  if (!["quoted", "approved"].includes(q.status) || unexpired(q)) return q;
  const expired = await ShippingQuote.findOneAndUpdate(
    { _id: q._id, userId: q.userId, status: q.status, __v: q.__v,
      $or: [{ validUntil: null }, { validUntil: { $lte: new Date() } }] },
    { $set: { status: "expired" } }, { new: true },
  ).lean();
  if (expired) return expired;
  throw fail("The quote changed. Refresh and retry.", 409);
}

const linkedOrder = (q) => q.orderId && Order.exists({
  _id: q.orderId, userId: q.userId, status: "pending", paidAt: null,
  paymentStatus: { $in: ["pending", "failed"] }, "shipping.quoteId": q._id,
  "shipping.charge": q.amountInr, "shipping.method": "quote",
});

const validateApprovedQuote = async ({ quoteId, userId, items, address, checkoutId, shippingAddressId }) => {
  if (!userId || !/^[a-f0-9]{24}$/i.test(String(quoteId)))
    throw fail("Shipping quote not found.", 404);
  const quote = await ShippingQuote.findOne({ _id: quoteId, userId }).lean();
  if (!quote) throw fail("Shipping quote not found.", 404);
  if (quote.signature !== cartSignature(items, address))
    throw fail("Your cart or address changed after this shipping quote. Please request a new quote.", 409);
  if (quote.status === "expired" || (["approved", "used"].includes(quote.status) && !unexpired(quote))) {
    await currentQuote(quote);
    throw fail("This shipping quote has expired. Please request a new quote.", 409);
  }
  if (quote.status === "used") {
    if (!await linkedOrder(quote)) throw fail("This shipping quote was already used.", 409);
  } else if (quote.status !== "approved" || quote.orderId) {
    throw fail("This shipping quote has not been approved yet.", 409);
  }
  if (!isIndiaCountry(address.country) &&
      (!boundTo(quote, checkoutId, shippingAddressId) || !quote.approvedAt ||
       quote.calculation?.amount !== quote.amount || quote.calculation.currency !== quote.currency))
    throw fail("Please request a fresh shipping quote for this checkout.", 409);
  if (!Number.isFinite(quote.amountInr) || quote.amountInr <= 0 ||
      !Number.isFinite(quote.amount) || quote.amount <= 0 ||
      (quote.currency === "INR" && quote.amount !== quote.amountInr))
    throw fail("Invalid shipping quote amount.", 409);
  return quote;
};

// Bind once before touching inventory. On ambiguous outcomes retain the link.
export const markQuoteUsed = async (ship, userId, orderId) => {
  const result = await ShippingQuote.updateOne(
    { _id: ship.quoteId, userId, signature: ship.signature, status: "approved", orderId: null,
      ...(ship.checkoutId ? { checkoutId: ship.checkoutId, __v: ship.quoteRevision,
        shippingAddressId: ship.shippingAddressId, approvedAt: { $type: "date" } } : {}),
      amountInr: ship.charge, amount: ship.quoteAmount, currency: ship.quoteCurrency,
      validUntil: { $gt: new Date() } },
    { $set: { status: "used", orderId } },
  );
  if (result.modifiedCount !== 1) throw fail("The shipping quote changed. Refresh checkout.", 409);
};

export const releaseUnusedQuote = async (quoteId, userId, orderId) => {
  if (await Order.exists({ _id: orderId })) return;
  await ShippingQuote.updateOne(
    { _id: quoteId, userId, status: "used", orderId },
    { $set: { status: "approved" }, $unset: { orderId: 1 } },
  );
};

const publicQuote = (q) => ({
  _id: String(q._id),
  status: q.status,
  revision: q.__v ?? 0,
  checkoutId: q.checkoutId,
  calculation: q.calculation,
  international: !isIndiaCountry(q.destination?.country),
  destination: q.destination,
  lines: q.lines,
  checkoutItems: q.checkoutItems,
  shippingAddressId: q.shippingAddressId,

  totalPieces: q.totalPieces,
  totalWeightKg: q.totalWeightKg,
  amount: q.amount,
  currency: q.currency,
  amountInr: q.amountInr,
  estimatedDays: q.estimatedDays,
  adminNote: q.adminNote,
  validUntil: q.validUntil,
  createdAt: q.createdAt,
});

export const requestQuote = async ({
  userId,
  items,
  address,
  shippingAddressId,
  checkoutId,
  note = "",
}) => {
  const settings = await getSettings();
  const signature = cartSignature(items, address);
  const international = !isIndiaCountry(address.country);
  if (international && (!validCheckout(checkoutId) || !/^[a-f0-9]{24}$/i.test(String(shippingAddressId))))
    throw fail("Start a fresh checkout and choose a saved shipping address.");
  const key = international ? { userId, checkoutId } : {
    userId, signature, $or: [
      { status: "requested" },
      { status: { $in: ["quoted", "approved"] }, validUntil: { $gt: new Date() } },
    ],
  };
  const reuse = async (open) => {
    if (international && (!boundTo(open, checkoutId, shippingAddressId) ||
        open.signature !== signature || !["requested", "quoted", "approved"].includes(open.status)
        || (open.status !== "requested" && !unexpired(open))))
      throw fail("Checkout changed or closed. Please request a new quote.", 409);
    return publicQuote(open);
  };
  const open = await ShippingQuote.findOne(key).sort({ createdAt: -1 }).lean();
  if (open) return reuse(open);
  const row = {
    userId, signature, shippingAddressId,
    ...(international ? { checkoutId } : {}),
    checkoutItems: items.map((i) => ({
      productId: String(i.product),
      name: i.name,
      price: i.pricePerPiece,
      pieces: i.pieces,
      sets: i.sets,
      setId: i.setId,
      colour: i.colour,
      piecesPerSet: i.piecesPerSet,
      sizes: i.setSizes || [],
    })),
    destination: {
      country: canonicalCountry(address.country)?.name || address.country,
      state: address.state || "",
      city: address.city || "",
      pincode: String(address.pincode || ""),
    },
    lines: items.map((i) => ({
      name: i.name,
      colour: i.colour || "",
      sets: i.sets,
      pieces: i.pieces,
    })),
    totalPieces: items.reduce((s, i) => s + i.pieces, 0),
    totalWeightKg: cartWeightKg(items, settings),
    customerNote: String(note || "").slice(0, 500),
  };
  try {
    const quote = await ShippingQuote.create(row);
    return { ...publicQuote(quote), created: true };
  } catch (error) {
    if (international && error.code === 11000) {
      const winner = await ShippingQuote.findOne(key).lean();
      if (winner) return reuse(winner);
    }
    throw error;
  }
};

export const getMyQuote = async ({ userId, quoteId }) => {
  const quote = await ShippingQuote.findOne({ _id: quoteId, userId }).lean();
  if (!quote) throw fail("Shipping quote not found.", 404);
  return publicQuote(await currentQuote(quote));
};

export const findMyQuoteForCart = async ({ userId, items, address, checkoutId, shippingAddressId }) => {
  if (!userId) return null;
  const intl = !isIndiaCountry(address.country);
  if (intl && !validCheckout(checkoutId)) return null;
  const quote = await ShippingQuote.findOne({
    userId, ...(intl ? { checkoutId } : { signature: cartSignature(items, address) }),
  }).sort({ createdAt: -1 }).lean();
  if (quote && intl && (quote.signature !== cartSignature(items, address) ||
      !boundTo(quote, checkoutId, shippingAddressId)))
    throw fail("The address or cart changed. Request a new shipping quote.", 409);
  if (!quote) return null;
  if (quote.status === "used" && (!await linkedOrder(quote) || !unexpired(quote))) return null;
  return publicQuote(await currentQuote(quote));
};

export const respondToQuote = async (id, body, actor) => {
  const quote = await ShippingQuote.findById(id);
  if (!quote) throw fail("Shipping quote not found.", 404);
  if (!["requested", "quoted"].includes(quote.status))
    throw fail(`A ${quote.status} quote can no longer be changed.`, 409);
  const intl = !isIndiaCountry(quote.destination.country);
  if (quote.status === "quoted" && !unexpired(quote)) throw fail("This quote expired.", 409);
  if (intl && !boundTo(quote, quote.checkoutId, quote.shippingAddressId))
    throw fail("A fresh international checkout is required.", 409);
  if ((intl || quote.status === "quoted") && body.revision !== quote.__v)
    throw fail("The quote changed. Refresh and retry.", 409);
  const calculation = intl ? parcelRate(await findRate(quote.destination), body) : undefined;
  if (intl && body.preview === true) return { preview: calculation };
  if (intl && JSON.stringify(calculation) !== JSON.stringify(body.reviewed))
    throw fail("Preview the current weight calculation before sending.", 409);
  const amount = calculation?.amount ?? toNumber(body.amount, { min: 0.01, max: 1e8 });
  if (amount === null) throw fail("Enter the shipping charge as a number above zero.");
  const currency = calculation?.currency ?? String(body.currency || "INR").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency))
    throw fail("Currency must be a 3-letter code such as INR or USD.");
  let amountInr = amount;
  if (currency !== "INR") {
    amountInr = toNumber(body.amountInr, { min: 0.01, max: 1e9 });
    if (amountInr === null) {
      throw fail(
        "This quote is not in INR. Enter the equivalent amount in INR that the customer will pay.",
      );
    }
  }
  const settings = await getSettings();
  const days =
    body.validDays === undefined
      ? settings.quoteValidityDays
      : toNumber(body.validDays, { min: 1, max: 90 });
  if (days === null || !Number.isInteger(days))
    throw fail("Quote validity must be 1 to 90 whole days.");
  const estimatedDays = String(body.estimatedDays || "").trim().slice(0, 60);
  const adminNote = String(body.adminNote || "").trim().slice(0, 500);
  if (quote.status === "quoted" && quote.amount === round2(amount) && quote.currency === currency &&
      quote.amountInr === round2(amountInr) && estimatedDays === quote.estimatedDays &&
      adminNote === quote.adminNote && quote.validUntil - quote.quotedAt === days * 86400000 &&
      JSON.stringify(quote.calculation) === JSON.stringify(calculation))
    throw fail("This quote was already sent.", 409);
  const now = new Date();
  const before = publicQuote(quote);
  const after = await ShippingQuote.findOneAndUpdate(
    { _id: id, status: quote.status, __v: quote.__v ?? 0, orderId: null },
    { $inc: { __v: 1 }, $set: {
      amount: round2(amount), currency, amountInr: round2(amountInr),
      estimatedDays, adminNote, calculation, noticePending: true,
      validUntil: new Date(+now + days * 86400000),
      status: "quoted", quotedBy: String(actor || "admin"), quotedAt: now,
    } }, { new: true },
  ).lean();
  if (!after) throw fail("The quote changed. Refresh and retry.", 409);
  await deliverShippingNotices(after.userId, after._id).catch(() => {});
  return { before, after: publicQuote(after) };
};

export const decideQuote = async ({ userId, quoteId, approve, revision }) => {
  const quote = await ShippingQuote.findOne({ _id: quoteId, userId }).lean();
  if (!quote) throw fail("Shipping quote not found.", 404);
  if (approve && !isIndiaCountry(quote.destination.country) && !quote.checkoutId)
    throw fail("Please request a fresh shipping quote.", 409);
  if (quote.status !== "quoted")
    throw fail("Only a quote that has been priced can be approved or declined.", 409);
  if (!unexpired(quote)) throw fail("This shipping quote has expired.", 409);
  if (!Number.isSafeInteger(revision) || revision !== quote.__v)
    throw fail("The price changed. Refresh the shipping quote.", 409);
  const decided = await ShippingQuote.findOneAndUpdate(
    { _id: quoteId, userId, status: "quoted", __v: revision,
      validUntil: { $gt: new Date() }, orderId: null },
    { $set: approve ? { status: "approved", approvedAt: new Date() } : { status: "rejected" } },
    { new: true },
  ).lean();
  if (!decided) throw fail("The quote changed. Refresh and retry.", 409);
  return publicQuote(decided);
};

export const listQuotesAdmin = async ({
  status,
  page = 1,
  limit = 20,
} = {}) => {
  const query = status && status !== "all" ? { status } : {};
  const lim = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const pg = Math.max(1, parseInt(page, 10) || 1);
  const [rows, total] = await Promise.all([
    ShippingQuote.find(query)
      .sort({ createdAt: -1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .populate("userId", "name email phone")
      .lean(),
    ShippingQuote.countDocuments(query),
  ]);
  return {
    quotes: rows.map((q) => ({
      ...publicQuote(q),
      customerNote: q.customerNote,
      customer: q.userId
        ? { name: q.userId.name, email: q.userId.email, phone: q.userId.phone }
        : null,
    })),
    pagination: {
      total,
      page: pg,
      limit: lim,
      pages: Math.max(1, Math.ceil(total / lim)),
    },
  };
};
