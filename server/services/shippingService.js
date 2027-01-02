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

const switches = (doc) => ({
  enabled: doc?.enabled === true,
  internationalEnabled: doc?.internationalEnabled === true,
});

export const getSettings = async () => switches(await ShippingSettings.findById("default").lean());

const toNumber = (v, { min = 0, max = 1e7 } = {}) => {
  if (typeof v !== "number" &&
      (typeof v !== "string" || !/^\d+(?:\.\d+)?$/.test(v.trim()))) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
};

export const updateSettings = async (patch, actor) => {
  const set = {};
  for (const key of ["enabled", "internationalEnabled"]) {
    if (patch[key] === undefined) continue;
    if (typeof patch[key] !== "boolean") throw fail(key + " must be true or false.");
    set[key] = patch[key];
  }
  if (!Object.keys(set).length) throw fail("Choose a shipping switch.");
  set.updatedBy = String(actor || "admin");
  const before = await getSettings();
  const after = await ShippingSettings.findByIdAndUpdate(
    "default",
    { $set: set },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();
  return { before, after: switches(after) };
};

// New destination rows are inactive and have no suggested prices or delivery times.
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

export const chargeableWeightKg = (totalWeightKg, incrementKg) => {
  if (totalWeightKg === 0) return 0;
  const grams = scaled(totalWeightKg, 1000, "weight");
  const increment = scaled(incrementKg, 1000, "weight increment");
  return Number(((grams + increment - 1n) / increment) * increment) / 1000;
};

export const cartWeightKg = (items) => {
  let grams = 0;
  for (const { pieces, unitWeightGrams } of items) {
    if (!Number.isSafeInteger(unitWeightGrams) || unitWeightGrams <= 0 ||
        !Number.isSafeInteger(pieces) || pieces <= 0) return 0;
    grams += pieces * unitWeightGrams;
  }
  return Number.isSafeInteger(grams) ? grams / 1000 : 0;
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

// Integer grams and paise keep both automatic and manual shipping exact.
function scaled(value, scale, label) {
  if (typeof value === "string" && (value.length > 32 ||
      (value.trim().split(".")[1]?.length || 0) > Math.log10(scale)))
    throw fail("Invalid " + label + " precision.");
  const n = toNumber(value);
  const units = Math.round(n * scale);
  if (!n || !Number.isSafeInteger(units) || units / scale !== n)
    throw fail("Invalid " + label + ". Enter a positive value with supported precision.");
  return BigInt(units);
}

function weightCharge(actualKg, rate, destination) {
  const grams = scaled(actualKg, 1000, "actual weight in kg");
  const paise = scaled(rate, 100, "rate per kg");
  if (grams > 100000000n) throw fail("Check the actual weight.");
  // Only automatic destination rates use increments. A manual quote uses every gram.
  const billed = destination
    ? scaled(chargeableWeightKg(actualKg, destination.incrementKg), 1000, "billed weight")
    : grams;
  const amount = (billed * paise + 500n) / 1000n;
  if (amount < 1n || amount > 1000000000n) throw fail("Check the shipping charge.");
  return {
    actualKg: Number(grams) / 1000, chargeableKg: Number(billed) / 1000,
    perKgCharge: Number(paise) / 100, currency: destination?.currency || "INR",
    ...(destination ? { incrementKg: destination.incrementKg } : {}),
    amount: Number(amount) / 100,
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
  const domestic = isIndiaCountry(order.shippingAddress?.country);
  const s = order.shipping;
  // Domestic orders predating the weight/rate contract have no calculation snapshot.
  if (domestic && (s?.method !== "quote" || !s.calculation)) return;
  const invalid = () => fail("A fresh approved shipping quote is required before payment.", 409);
  if (s?.method !== "quote" || !s.quoteId || !s.calculation || (!domestic && !s.checkoutId)) throw invalid();
  const q = await ShippingQuote.findOne({
    _id: s.quoteId, orderId: order._id, userId: order.userId, status: "used",
    validUntil: { $gt: new Date() }, approvedAt: { $type: "date" },
    signature: cartSignature(order.items, order.shippingAddress),
    amountInr: s.charge, amount: s.quoteAmount, currency: s.quoteCurrency,
    __v: s.quoteRevision,
  }).read("primary").lean();
  if (!q || (!domestic && !boundTo(q, s.checkoutId, s.shippingAddressId)) || !(q.amountInr > 0) ||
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
        " · Expires " + q.validUntil.toUTCString() + ". Approve the quote and submit your order for confirmation.",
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
  if (domestic && !settings.enabled) {
    if (quoteId) throw fail("Shipping changed. Refresh checkout.", 409);
    return NO_SHIPPING;
  }
  if (!domestic && !settings.internationalEnabled)
    throw fail("International orders cannot be placed online yet. Please contact us to place an export order.");

  const totalWeightKg = cartWeightKg(items);
  const base = { enabled: true, totalWeightKg, chargeableKg: totalWeightKg, currency: "INR" };
  // An approved quote stays bound to this cart if a rate changes later.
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
      ...(!domestic ? { checkoutId, shippingAddressId: quote.shippingAddressId } : {}),
      ...(quote.calculation ? {
        quoteRevision: quote.__v,
        calculation: quote.calculation, perKgCharge: quote.calculation.perKgCharge,
        chargeableKg: quote.calculation.chargeableKg, totalWeightKg: quote.totalWeightKg,
      } : {}),
      rateName: "Approved shipping quote",
    };
  }
  const rate = await findRate(address);
  // Legacy per-piece rows (including seeded per-kg demo data) never opt in implicitly.
  const weightRate = domestic && rate?.active && !rate.isDemo && rate.mode === "rate" &&
    rate.perPieceCharge === 0 && rate.currency === "INR" && rate.incrementKg > 0 && rate.perKgCharge > 0;
  if (weightRate || !domestic) {
    if (!totalWeightKg) {
      base.estimateUnavailable = true;
    } else if (rate?.active && !rate.isDemo && rate.incrementKg > 0 && rate.perKgCharge > 0 &&
        (weightRate || rate.mode === "quote") && /^[A-Z]{3}$/.test(rate.currency || "")) {
      const calc = weightCharge(totalWeightKg, rate.perKgCharge, rate);
      base.estimate = calc;
      base.chargeableKg = calc.chargeableKg;
    }
    if (weightRate && base.estimate) return { ...base, method:"rate", rateKey:"india:"+rate.key,
      rateName:rate.name, perKgCharge:rate.perKgCharge, charge:base.estimate.amount,
      estimatedDays:rate.estimatedDays || "", requiresQuote:false };
  }

  if (domestic && rate?.active && !rate.isDemo && rate.mode === "rate" && Number.isFinite(rate.perPieceCharge) && rate.perPieceCharge > 0) {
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
  if (quote.calculation && (!quote.approvedAt || quote.calculation.amount !== quote.amount ||
      quote.calculation.currency !== quote.currency))
    throw fail("The approved quote changed. Request a new one.", 409);
  if (!isIndiaCountry(address.country) &&
      (!boundTo(quote, checkoutId, shippingAddressId) || !quote.calculation))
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
      ...(ship.calculation ? { __v: ship.quoteRevision, approvedAt: { $type: "date" } } : {}),
      ...(ship.checkoutId ? { checkoutId: ship.checkoutId,
        shippingAddressId: ship.shippingAddressId } : {}),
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
  const shipping = await resolveShipping({ items, address, userId, checkoutId, shippingAddressId });
  if (!shipping.requiresQuote) throw fail("A quote is no longer needed. Refresh checkout.", 409);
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
    totalWeightKg: shipping.totalWeightKg,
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
  if (body.revision !== (quote.__v ?? 0)) throw fail("The quote changed. Refresh and retry.", 409);
  const allowed = ["revision", "actualKg", "perKgCharge", "validDays", "estimatedDays", "adminNote"];
  if (Object.keys(body).some(key => !allowed.includes(key)))
    throw fail("Enter weight and rate only. The server calculates the charge.");
  const calculation = weightCharge(body.actualKg, body.perKgCharge);
  const { amount, currency } = calculation;
  const amountInr = amount;
  const days = toNumber(body.validDays, { min: 1, max: 90 });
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
      estimatedDays, adminNote, calculation, totalWeightKg: calculation.actualKg, noticePending: true,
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
