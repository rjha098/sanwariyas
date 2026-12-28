// FILE: server/services/auditService.js
import { auditIdentity } from "../utils/authUtils.js";
import AuditLog from "../models/AuditLog.js";

const SENSITIVE =
  /pass(word)?|otp|secret|token|authorization|api[-_]?key|private|credential|signature|cookie|session[-_]?id|(?:recovery|release|paidReturn|attempt|body)Key|endpoint|p256dh|^auth$/i;
const MAX_DEPTH = 5;
const MAX_STRING = 500;
const MAX_KEYS = 60;

// Deep-copies a value for storage with anything that looks like a credential removed.
export const sanitizeForAudit = (value, depth = 0) => {
  if (value === null || value === undefined) return value;
  if (typeof value === "string")
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value))
    return value.slice(0, 40).map((v) => sanitizeForAudit(v, depth + 1));
  if (typeof value === "object") {
    const plain =
      typeof value.toObject === "function" ? value.toObject() : value;
    const out = {};
    for (const key of Object.keys(plain).slice(0, MAX_KEYS)) {
      out[key] = SENSITIVE.test(key)
        ? "[redacted]"
        : sanitizeForAudit(plain[key], depth + 1);
    }
    return out;
  }
  return String(value);
};

export const actorFrom = (req) => ({
  actor: auditIdentity(req?.authUser) || "system",
  actorRole: String(req?.authUser?.role || "admin"),
});

// Never throws: a failed audit write must not break the admin action that already succeeded.
export const logAudit = async ({
  req,
  actor,
  actorRole,
  action,
  entityType,
  entityId,
  entityLabel,
  before,
  after,
  meta,
}) => {
  try {
    const who = req
      ? actorFrom(req)
      : {
          actor: String(actor || "system"),
          actorRole: String(actorRole || "system"),
        };
    await AuditLog.create({
      ...who,
      action,
      entityType,
      entityId: entityId ? String(entityId) : "",
      entityLabel: entityLabel ? String(entityLabel).slice(0, 200) : "",
      before: sanitizeForAudit(before),
      after: sanitizeForAudit(after),
      meta: sanitizeForAudit(meta),
    });
  } catch (error) {
    console.error("[audit] could not write audit log");
  }
};

export const listAuditLogs = async ({
  page = 1,
  limit = 25,
  entityType,
  action,
  actor,
  search,
  from,
  to,
} = {}) => {
  const query = {};
  if (entityType) query.entityType = String(entityType);
  if (action)
    query.action = new RegExp(
      `^${String(action).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
    );
  if (actor) query.actor = String(actor).toLowerCase();
  if (search && String(search).trim()) {
    const rx = new RegExp(
      String(search)
        .trim()
        .slice(0, 60)
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    query.$or = [{ entityLabel: rx }, { entityId: rx }, { action: rx }];
  }
  const range = {};
  if (from && !Number.isNaN(Date.parse(from))) range.$gte = new Date(from);
  if (to && !Number.isNaN(Date.parse(to))) range.$lte = new Date(to);
  if (Object.keys(range).length) query.createdAt = range;
  const lim = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
  const pg = Math.max(1, parseInt(page, 10) || 1);
  const [logs, total] = await Promise.all([
    AuditLog.find(query)
      .sort({ createdAt: -1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .lean(),
    AuditLog.countDocuments(query),
  ]);
  return {
    logs,
    pagination: {
      total,
      page: pg,
      limit: lim,
      pages: Math.max(1, Math.ceil(total / lim)),
    },
  };
};
