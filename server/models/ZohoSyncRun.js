// FILE: server/models/ZohoSyncRun.js
// One document per Zoho sync run, so the admin panel can show "last sync:
// time, result, how many products changed" and so problems can be traced.
// Old runs are removed automatically after 30 days (TTL index).

import mongoose from "mongoose";

const zohoSyncRunSchema = new mongoose.Schema(
  {
    trigger: { type: String, default: "manual" }, // manual | scheduler | after-import
    actor: { type: String, default: "system" },
    status: { type: String, enum: ["running", "success", "failed"], default: "running" },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date, default: null },
    // { zohoItems, siteProducts, linked, stockUpdated, unchanged,
    //   skippedNoSku, notInZoho: [...], zohoOnly: [...], ordersRetried }
    summary: { type: Object, default: {} },
    error: { type: String, default: "" },
  },
  { timestamps: false },
);

zohoSyncRunSchema.index({ startedAt: -1 });
zohoSyncRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export default mongoose.model("ZohoSyncRun", zohoSyncRunSchema);