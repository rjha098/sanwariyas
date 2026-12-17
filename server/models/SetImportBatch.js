// FILE: server/models/SetImportBatch.js
// One committed Excel set/colour-stock import. Kept so an import can be rolled back safely.

import mongoose from "mongoose";

const changeSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    sku: { type: String, default: "" },
    setId: { type: String, required: true },
    colour: { type: String, required: true },
    before: { type: Number, default: null },
    after: { type: Number, required: true },
  },
  { _id: false },
);

const productBeforeSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    sku: { type: String, default: "" },
    createdSets: { type: [String], default: [] },
    createdColours: { type: [{ setId: String, colour: String, _id: false }], default: [] },
    sizesBefore: {
      type: [{ setId: String, piecesPerSet: Number, sizes: [{ size: String, qty: Number, _id: false }], _id: false }],
      default: [],
    },
    colourImagesBefore: { type: [{ colour: String, images: [String], _id: false }], default: [] },
    hadColourImages: { type: Boolean, default: false },
    stockBefore: { type: Number, default: null },
  },
  { _id: false },
);

const setImportBatchSchema = new mongoose.Schema(
  {
    actor: { type: String, default: "admin" },
    fileName: { type: String, default: "" },
    fileHash: { type: String, default: "", index: true },
    overwriteExisting: { type: Boolean, default: false },
    summary: { type: Object, default: {} },
    changes: { type: [changeSchema], default: [] },
    products: { type: [productBeforeSchema], default: [] },
    rolledBackAt: { type: Date, default: null },
    rolledBackBy: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export default mongoose.model("SetImportBatch", setImportBatchSchema);