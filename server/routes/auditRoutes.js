// FILE: server/routes/auditRoutes.js
import express from "express";
import { requireAdmin } from "../utils/authUtils.js";
import { listAuditLogs } from "../services/auditService.js";

const router = express.Router();

// Read-only on purpose: there is no create, update or delete endpoint for audit records.
router.get("/", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, ...(await listAuditLogs(req.query)) });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not load the audit log." });
  }
});

export default router;