// server/models/product.js

import mongoose from "mongoose";

const sizeQtySchema = new mongoose.Schema(
  {
    size: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const colourStockSchema = new mongoose.Schema(
  {
    colour: { type: String, required: true, trim: true },
    availableSets: { type: Number, required: true, min: 0, default: 0 },
  },
  { _id: false },
);

// One orderable set. The size composition is shared by every colour of the set;
// only availableSets differs per colour. availableSets is the ONLY stored stock figure.
const setConfigSchema = new mongoose.Schema(
  {
    setId: { type: String, required: true, trim: true },
    label: { type: String, default: "", trim: true },
    piecesPerSet: { type: Number, required: true, min: 1 },
    sizes: { type: [sizeQtySchema], default: [] },
    colours: { type: [colourStockSchema], default: [] },
  },
  { _id: false },
);

const colourImagesSchema = new mongoose.Schema(
  {
    colour: { type: String, required: true, trim: true },
    images: { type: [String], default: [] },
  },
  { _id: false },
);

const validStockVersion = (n) =>
  Number.isSafeInteger(n) && n > 0;

const validStockCount = (n) =>
  Number.isSafeInteger(n) && n >= 0;

// One pending movement per product.
// The recovery journal holds the full line identity.
const stockReceiptSchema = new mongoose.Schema(
  {
    recoveryId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    movementId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    version: {
      type: Number,
      required: true,
      validate: validStockVersion,
    },
    type: {
      type: String,
      required: true,
      enum: [
        "order_reserve",
        "order_release",
        "order_sale",
        "order_cancel",
      ],
    },
    unit: {
      type: String,
      required: true,
      enum: ["pieces", "sets"],
    },
    before: {
      type: Number,
      required: true,
      validate: validStockCount,
    },
    after: {
      type: Number,
      required: true,
      validate: validStockCount,
    },
    appliedAt: {
      type: Date,
      required: true,
    },
  },
  {
    _id: false,
    id: false,
    strict: "throw",
  },
);

function validStockReceipt(receipt) {
  if (receipt === undefined) return true;

  if (
    !receipt ||
    !validStockVersion(receipt.version) ||
    receipt.version !== this.get("stockVersion") ||
    !validStockCount(receipt.before) ||
    !validStockCount(receipt.after)
  ) {
    return false;
  }

  const { type, unit, before, after } = receipt;

  if (type === "order_reserve") {
    return unit === "sets" && after < before;
  }

  if (type === "order_release") {
    return unit === "sets" && after > before;
  }

  if (type === "order_sale") {
    return after < before;
  }

  return type === "order_cancel" && after > before;
}

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Product name is required"],
      trim: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
    },
    // Stock-keeping unit — the key used by CSV bulk import and inventory.
    // Optional so products created by hand before SKUs existed keep working.
    sku: {
      type: String,
      trim: true,
      uppercase: true,
      default: undefined,
    },
    description: {
      type: String,
      required: [true, "Description is required"],
    },
    shortDescription: {
      type: String,
      default: "",
    },
    price: {
      type: Number,
      required: [true, "Price is required"],
      min: 0,
    },
    hsnCode: {
      type: String,
      trim: true,
      match: [/^\d{4,8}$/, "HSN code must be 4 to 8 digits"],
    },
    gstRate: {
      type: Number,
      enum: {
        values: [0, 5, 12, 18, 28],
        message: "GST rate must be one of 0, 5, 12, 18 or 28",
      },
    },
    originalPrice: {
      type: Number,
      default: null,
    },
    image: {
      type: String,
      required: [true, "Image URL is required"],
    },
    images: {
      type: [String],
      default: [],
    },
    category: {
      type: String,
      default: "General",
      trim: true,
    },
    tags: {
      type: [String],
      default: [],
    },
    fabric: {
      type: String,
      default: "",
    },
    occasion: {
      type: String,
      default: "",
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },
    metaTitle: {
      type: String,
      default: "",
    },

    metaDescription: {
      type: String,
      default: "",
    },
    //  Stock Ready Architecture — optional. null = stock not tracked (unlimited), matches existing behavior.
    stock: {
      type: Number,
      default: null,
    },

    // Missing on legacy products.
    // Keep this version after clearing a recovery receipt.
    stockVersion: {
      type: Number,
      default: undefined,
      select: false,
      validate: {
        validator: validStockVersion,
        message: "Stock version must be a positive safe integer.",
      },
    },

    // Exactly one pending recovery receipt per product.
    // Recovery reads must explicitly select both internal fields.
    stockReceipt: {
      type: stockReceiptSchema,
      default: undefined,
      select: false,
      validate: {
        validator: validStockReceipt,
        message: "Invalid stock receipt or mismatched stock version.",
      },
    },
    // Zoho Inventory item id. Filled automatically by the Zoho sync when a
    // website SKU matches a Zoho item SKU (SKU is the link between both systems).
    zohoItemId: {
      type: String,
      trim: true,
      default: undefined,
    },
    // Weight of ONE piece in grams, used for shipping. Blank = use the shipping default.
    weightGrams: { type: Number, default: null, min: 0 },
    // Shown as "Dispatch Within 24–48 Hours" on cards and product pages when true and in stock.
    dispatchEligible: { type: Boolean, default: true },
    // Low-stock alert level. Only used when stock is tracked (a number).
    lowStockThreshold: {
      type: Number,
      default: 5,
      min: 0,
    },
    // Set composition + colour-wise inventory. Empty = legacy piece-based product.
    setConfigs: { type: [setConfigSchema], default: [] },
    // Colour -> ordered image list (order follows the imported colour sequence).
    colourImages: { type: [colourImagesSchema], default: [] },
    // A colour is "Low Stock" when its available sets are at or below this value.
    lowStockSets: { type: Number, default: 10, min: 0 },
    //  Bulk Discount (Future Ready) — optional, empty by default, does not affect existing products.
    bulkDiscountTiers: {
      type: [
        {
          minPieces: { type: Number, required: true, min: 1 },
          discountPercent: { type: Number, required: true, min: 0, max: 100 },
        },
      ],
      default: [],
    },
  },
  { timestamps: true },
);

productSchema.index({ sku: 1 }, { unique: true, sparse: true });
productSchema.index({ isAvailable:1, isFeatured:-1, createdAt:-1, _id:-1 });
productSchema.index({ category: 1 });
productSchema.index({ isFeatured: 1 });

export default mongoose.model("Product", productSchema);
