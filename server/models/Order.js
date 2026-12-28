// FILE: server/models/Order.js
// PURPOSE: Wholesale Order — 1 Set = 5 Pieces, Min Order = 2 Sets (10 pieces) per line item

import mongoose from "mongoose";

const SET_SIZE = 5;
const MIN_SETS = 2;
const MIN_PIECES = MIN_SETS * SET_SIZE;

const orderItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
    name: { type: String, required: true },
    image: { type: String, default: "" },
    // Purchase-time invoice details. Leave absent for historical orders.
    sku: { type: String, immutable: true },
    listPricePerPiece: { type: Number, min: 0, immutable: true },
    pricePerPiece: { type: Number, required: true, min: 0 },
    pieces: { type: Number, required: true, min: 1 },
    sets: { type: Number, required: true, min: 0 },
    remainderPieces: { type: Number, required: true, min: 0 },
    moqMet: { type: Boolean, required: true },
    // Set-based lines (absent on legacy piece-based lines): colour, set and the
    // composition of ONE set exactly as it was when the order was placed.
    colour: { type: String, default: "" },
    setId: { type: String, default: "" },
    piecesPerSet: { type: Number },
    setSizes: {
      type: [{ size: String, qty: Number, _id: false }],
      default: undefined,
    },
    subtotal: { type: Number, required: true, min: 0 },
    // GST snapshot per line (absent on orders placed before GST was added).
    hsnCode: { type: String, default: "" },
    gstRate: { type: Number },
    taxDefaulted: { type: Boolean, default: false },
    taxableValue: { type: Number },
    shippingShare: { type: Number, default: 0 },
    unitWeightGrams: { type: Number, default: 0 },
    cgst: { type: Number },
    sgst: { type: Number },
    igst: { type: Number },
  },
  { _id: false },
);

// Immutable GST snapshot saved once when the order is created. Absent on legacy orders.
const taxSchema = new mongoose.Schema(
  {
    treatment: {
      type: String,
      enum: ["domestic", "export_lut"],
      required: true,
    },
    sellerGstin: { type: String, default: "" },
    placeOfSupply: { type: String, default: "" },
    placeOfSupplyCode: { type: String, default: "" },
    customerCountry: { type: String, default: "India" },
    customerCountryCode: { type: String, default: "" },
    currency: { type: String, default: "INR" },
    taxableAmount: { type: Number, required: true },
    shippingAmount: { type: Number, default: 0 },
    cgstAmount: { type: Number, default: 0 },
    sgstAmount: { type: Number, default: 0 },
    igstAmount: { type: Number, default: 0 },
    totalTax: { type: Number, default: 0 },
    roundOff: { type: Number, default: 0 },
    usedDefaultTaxConfig: { type: Boolean, default: false },
    lutArn: { type: String, default: "" },
    lutValidFrom: { type: String, default: "" },
    lutValidTo: { type: String, default: "" },
    lutDeclaration: { type: String, default: "" },
  },
  { _id: false },
);

// Internal evidence for signed Cashfree failures. Never evict a receipt
// just to make room. A full history requires reconciliation.
export const PAYMENT_FAILURE_RECEIPT_LIMIT = 64;

const reservationSchema = new mongoose.Schema(
  {
    cycleId: { type: mongoose.Schema.Types.ObjectId, required: true, cast: false },
    startedAt: {
      type: Date, required: true, cast: false,
      validate: value => Number.isFinite(value.getTime()),
    },
    // Private, optional evidence for a never-started checkout being returned.
    releaseKey: {
      type: String, cast: false, default: undefined, transform: () => undefined,
      validate: v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v),
    },
  },
  { _id: false, id: false, strict: "throw" },
);

const failureKey = /^[0-9a-f]{64}$/;
const failureReceiptSchema = new mongoose.Schema(
  {
    cycleId: { type: mongoose.Schema.Types.ObjectId, required: true, cast: false },
    bodyKey: { type: String, required: true, cast: false, match: failureKey },
    // File 25 returns null when the signed event has no payment ID.
    attemptKey: { type: String, cast: false, default: null, match: failureKey },
    recoveryKey: { type: String, cast: false, match: failureKey, default: undefined },
    state: {
      type: String, required: true, cast: false,
      enum: ["pending", "done", "review"],
    },
  },
  { _id: false, id: false, strict: "throw" },
);

function validFailureReceipts(rows) {
  if (!Array.isArray(rows) || rows.length > PAYMENT_FAILURE_RECEIPT_LIMIT)
    return false;
  const bodies = new Set();
  const attempts = new Set();
  for (const row of rows) {
    if (!row || bodies.has(row.bodyKey)) return false;
    bodies.add(row.bodyKey);
    if (row.attemptKey === null) continue;
    if (!failureKey.test(row.attemptKey) || attempts.has(row.attemptKey))
      return false;
    attempts.add(row.attemptKey);
  }
  return true;
}

const caseFields = {
  state: { type: String, required: true, enum: ["requested", "approved", "rejected"] },
  via: { type: String, required: true, enum: ["customer", "support"] },
  stage: { type: String, required: true },
  reason: { type: String, required: true, maxlength: 500 },
  requestedAt: { type: Date, required: true },
  requestedBy: { type: String, required: true },
  decidedAt: Date, decidedBy: String,
  decisionReason: { type: String, maxlength: 500 },
};

const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true },

    // No default. Reprinting a previous order must retain its original terms.
    invoiceTermsVersion: { type: Number, immutable: true, enum: [2] },

    // Owning customer. Required for "My Orders", order-ownership checks,
    // and user-targeted notifications to work at all.
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // Optional and private. Existing orders keep their original payment and stock history.
    review: {
      type: new mongoose.Schema({
        checkoutId: { type:String, required:true },
        signature: { type:String, required:true },
        replaces: mongoose.Schema.Types.ObjectId,
        revision: { type:Number, required:true, min:0 },
        estimate: Number, dueAt: {type:Date,required:true}, actualKg:Number, amount:Number,
        approvedBy:String, approvedAt:Date, note:String, pieceUntil:Date,
        sessionKey:String, sessionUntil:Date,
        history: {type:[new mongoose.Schema({
          revision:Number, amount:Number, charge:Number, actualKg:Number, note:String,
          approvedAt:Date, approvedBy:String,
        },{_id:false})],default:undefined},
      },{_id:false}), default:undefined, select:false,
    },
    buyerName: { type: String, required: true, trim: true },
    buyerEmail: { type: String, required: true, trim: true, lowercase: true },
    buyerPhone: { type: String, default: "", trim: true },
    buyerCompany: { type: String, default: "", trim: true },

    // FIX: Generate a random string as the default invoice number.
    // If we leave it blank, MongoDB throws a duplicate key error for "null".
    // This creates a unique invoice like "INV-202685-ABC12"

    invoiceNumber: {
      type: String,
      unique: true,
      default: () => {
        const dateString = new Date()
          .toISOString()
          .slice(0, 10)
          .replace(/-/g, "");
        const randomString = Math.random()
          .toString(36)
          .substring(2, 7)
          .toUpperCase();
        return `INV-${dateString}-${randomString}`;
      },
    },

    // Sequential GST tax-invoice number (e.g. SW/26-27/00001), assigned once when payment is confirmed.
    // Legacy orders keep only invoiceNumber above.
    taxInvoiceNumber: { type: String, unique: true, sparse: true },

    tax: { type: taxSchema, default: undefined },

    // Set-based lines are HELD (deducted) when the order is placed so two customers can never
    // buy the same last sets. The hold is released on payment failure, cancellation or expiry.
    setStockReserved: { type: Boolean, default: false },
    setReservedUntil: { type: Date },

    // Keep the latest hold identity separate from its expiry and journal ID.
    // Leave both paths absent on existing orders until explicitly populated.
    setReservation: {
      type: reservationSchema,
      default: undefined,
      select: false,
      transform: () => undefined,
      validate: value => value !== null,
    },
    // Writers must guard the prior history and limit in the atomic update.
    // Array validators alone do not protect $push or raw collection writes.
    paymentFailureReceipts: {
      type: [failureReceiptSchema],
      default: undefined,
      select: false,
      transform: () => undefined,
      set(value) {
        if (value !== undefined && !Array.isArray(value))
          throw new TypeError("Expected an array of payment failure receipts.");
        return value;
      },
      validate: {
        validator: validFailureReceipts,
        message: "Invalid, repeated or excessive payment failure receipts.",
      },
    },
    // Short set lines and legacy undebited piece lines. Never credit these on cancel.
    stockShortLines: { type: [String], default: [] },

    // Customer-provided GST details for the invoice. Empty gstin => the invoice prints "URP".
    customerGst: {
      gstin: { type: String, default: "" },
      legalName: { type: String, default: "", trim: true },
      registeredAddress: { type: String, default: "", trim: true },
    },

    // Shipping charged on this order (decided server-side) and how it was decided.
    shipping: {
      method: {
        type: String,
        enum: ["none", "rate", "quote"],
        default: "none",
      },
      charge: { type: Number, default: 0 },
      currency: { type: String, default: "INR" },
      estimatedDays: { type: String, default: "" },
      totalWeightKg: { type: Number, default: 0 },
      chargeableKg: { type: Number, default: 0 },
      rateKey: { type: String, default: "" },
      rateName: { type: String, default: "" },
      baseCharge: { type: Number, default: 0 },
      perKgCharge: { type: Number, default: 0 },
      quoteId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ShippingQuote",
        default: undefined,
      },
      checkoutId: String,
      shippingAddressId: mongoose.Schema.Types.ObjectId,
      quoteRevision: Number,
      calculation: { type: mongoose.Schema.Types.Mixed, default: undefined },
      quoteCurrency: { type: String, default: "" },
      quoteAmount: { type: Number, default: 0 },
    },

    shippingAddress: {
      addressLine1: { type: String, required: true, trim: true },
      addressLine2: { type: String, default: "", trim: true },
      city: { type: String, required: true, trim: true },
      state: { type: String, required: true, trim: true },
      pincode: { type: String, required: true, trim: true },
      // "India" as default keeps this backward-compatible with any order
      // placed before this field existed.
      country: { type: String, required: true, trim: true, default: "India" },
      alternatePhone: { type: String, default: "", trim: true },
    },

    items: { type: [orderItemSchema], required: true },

    totalPieces: { type: Number, required: true, min: 0 },
    totalSets: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },

    // Cashfree payment tracking. paymentStatus is the source of truth for
    // whether money has actually been received — it is only ever set to
    // "paid" from the webhook/verify flow, never directly by the client.
    paymentStatus: {
      type: String,
      enum: ["pending", "paid", "failed"],
      default: "pending",
    },
    // cfOrderId = id of the CURRENT Cashfree order (first attempt = orderNumber; retry = "<orderNumber>-R<n>").
    cfOrderId: { type: String, default: "" },
    paymentAttempt: { type: Number, default: 0 },
    paymentSessionId: { type: String, default: "" },
    cfPaymentId: { type: String, default: "" },
    // What the customer actually paid (can be their own currency); the order itself stays in INR.
    cfPaymentCurrency: { type: String, default: "" },
    cfPaymentAmount: { type: Number },
    cfInternational: { type: Boolean },
    paidAt: { type: Date, default: null },
    confirmedAt: { type: Date, select: false },
    confirmedBy: { type: String, select: false },
    // Stock is only decremented once, at the moment payment is confirmed.
    // This flag makes that step idempotent even if the webhook fires twice.
    stockDeducted: { type: Boolean, default: false },
    stockRestored: { type: Boolean, default: false },

    // Internal reference to the current or most recent recovery operation.
    // Keep the last ID after completion. Replace it conditionally on the next operation.
    stockRecoveryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StockRecovery",
      default: undefined,
      select: false,
      validate: {
        validator: (value) => value !== null,
        message: "Omit stockRecoveryId when there is no recovery reference.",
      },
    },

    paidReturnKey: {
      type: String, default: undefined, select: false, cast: false,
      validate: {
        validator: v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v),
        message: "Invalid paid stock return key.",
      },
    },
    pendingAdminNotices: {
      type: [String], select: false, default: undefined, transform: () => undefined,
    },
    // The request and its single decision share the order's atomic status write.
    cancellation: {
      type: new mongoose.Schema({
        ...caseFields,
        history: { type: [new mongoose.Schema(caseFields, { _id:false })], default:undefined },
      }, { _id:false }),
      default: undefined, select: false,
    },
    // Private durable intents are committed with the corresponding state transition.
    activeIntent: {type:String,select:false},
    paymentPolicy: {type:String,select:false},
    stockWork: { type:mongoose.Schema.Types.Mixed, select:false, default:undefined },
    restoreJob: { type:mongoose.Schema.Types.Mixed, select:false, default:undefined },
    statusOutbox: { type:[mongoose.Schema.Types.Mixed], select:false, default:undefined },
    issueHistory: { type:[mongoose.Schema.Types.Mixed], select:false, default:undefined },
    refundHistory: { type:[mongoose.Schema.Types.Mixed], select:false, default:undefined },
    refundRequired: { type: Boolean, default: false },
    paymentIssue: { type: String, default: "" },
    duplicatePaymentIds: { type: [String], default: [] },
    status: {
      type: String,
      enum: [
        "pending",
        "confirmed",
        "processing",
        "shipped",
        "delivered",
        "cancelled",
      ],
      default: "pending",
    },

    // Courier Fields Maintained
    awbNumber: { type: String, default: "" },
    courierPartner: { type: String, default: "DTDC" },
    adminNotes: { type: String, default: "" },

    // Zoho Inventory sync (see services/zohoSyncService.js).
    // After a PAID order deducts website stock, the same quantity is pushed to
    // Zoho as a negative "inventory adjustment" so both systems stay equal.
    zohoPushed: { type: Boolean, default: false }, // true = Zoho already updated
    zohoAdjustmentId: { type: String, default: "" }, // id of the adjustment in Zoho
    zohoPushError: { type: String, default: "" }, // last failure (retried on next sync)
    // true = Zoho call failed AMBIGUOUSLY (timeout/5xx): NOT auto-retried; admin must check Zoho.
    zohoNeedsReview: { type: Boolean, default: false },
    zohoPushLockedAt: { type: Date, default: null }, // prevents double push
  },
  { timestamps: true },
);

orderSchema.index({userId:1,activeIntent:1},{unique:true,partialFilterExpression:{
  activeIntent:{$type:"string"}, status:"pending", paidAt:null
}});
orderSchema.index({setReservedUntil:1},{partialFilterExpression:{setStockReserved:true}});
orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ status: 1 });
orderSchema.index({ cfOrderId: 1 });
orderSchema.index({ paymentStatus: 1, status: 1, createdAt: 1 });

orderSchema.index({ userId:1, "review.checkoutId":1 }, {
  unique:true, partialFilterExpression:{"review.checkoutId":{$type:"string"}},
});

export const ORDER_CONSTANTS = { SET_SIZE, MIN_SETS, MIN_PIECES };

export default mongoose.model("Order", orderSchema);
