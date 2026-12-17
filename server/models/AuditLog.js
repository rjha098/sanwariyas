// FILE: server/models/AuditLog.js
// Append-only record of admin activity. Documents can be created and read, but every update and
// delete path is blocked here, and no route exposes either.

import mongoose from "mongoose";

const auditLogSchema = new mongoose.Schema(
  {
    actor: { type: String, required: true, index: true },
    actorRole: { type: String, default: "admin" },
    action: { type: String, required: true, index: true },
    entityType: { type: String, required: true, index: true },
    entityId: { type: String, default: "" },
    entityLabel: { type: String, default: "" },
    before: { type: mongoose.Schema.Types.Mixed, default: undefined },
    after: { type: mongoose.Schema.Types.Mixed, default: undefined },
    meta: { type: mongoose.Schema.Types.Mixed, default: undefined },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
auditLogSchema.index({ createdAt: -1 });

const blocked = function blocked() {
  throw new Error("Audit log entries cannot be modified or deleted.");
};
[
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findOneAndReplace",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
].forEach((op) => auditLogSchema.pre(op, blocked));
auditLogSchema.pre("save", function guardSave() {
  if (!this.isNew)
    throw new Error("Audit log entries cannot be modified or deleted.");
});
auditLogSchema.pre("deleteOne", { document: true, query: false }, blocked);

export default mongoose.model("AuditLog", auditLogSchema);
