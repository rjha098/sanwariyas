// FILE: server/controllers/inventoryController.js

import fs from "fs/promises";
import multer from "multer";
import * as inventory from "../services/inventoryService.js";
import { isStockMasterZoho } from "../services/zohoService.js";
import { logAudit } from "../services/auditService.js";
import { guardInventoryImport } from "../services/importGuard.js";

// When Zoho Inventory is the stock master, stock must be changed in Zoho —
// otherwise the next sync would silently overwrite a manual change.
const ZOHO_LOCK_MESSAGE =
  'Stock is managed in Zoho Inventory. Change it in Zoho, then click "Sync from Zoho".';

const respondError = (res, error) =>
  res
    .status(error.statusCode || 500)
    .json({ success: false, message: error.message });

const actorOf = (req) => req.authUser?.email || req.authUser?.id || "admin";

export const listInventory = async (req, res) => {
  try {
    const data = await inventory.getInventory(req.query);
    res.json({ success: true, zohoMaster: isStockMasterZoho(), ...data });
  } catch (error) {
    respondError(res, error);
  }
};

export const updateStock = async (req, res) => {
  try {
    if (isStockMasterZoho()) {
      return res
        .status(409)
        .json({ success: false, message: ZOHO_LOCK_MESSAGE });
    }
    const { mode, value, note } = req.body || {};
    const result = await inventory.changeStock({
      productId: req.params.id,
      mode,
      value,
      note,
      actor: actorOf(req),
    });
    await logAudit({
      req,
      action: "stock.changed",
      entityType: "product",
      entityId: req.params.id,
      before: { stock: result.before },
      after: { stock: result.after },
      meta: { mode, note },
    });
    res.json({ success: true, ...result });
  } catch (error) {
    respondError(res, error);
  }
};

export const stockHistory = async (req, res) => {
  try {
    const data = await inventory.getHistory({
      productId: req.params.id,
      ...req.query,
    });
    res.json({ success: true, ...data });
  } catch (error) {
    respondError(res, error);
  }
};

// small CSV only → keep in memory
export const stockCsvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
}).single("csv");

export const bulkStockUpdate = async (req, res) => {
  try {
    if (isStockMasterZoho()) {
      return res
        .status(409)
        .json({ success: false, message: ZOHO_LOCK_MESSAGE });
    }
    if (!req.file)
      return res
        .status(400)
        .json({ success: false, message: "Please upload a CSV file." });
    const result = await guardInventoryImport(() => inventory.bulkStockFromCsv(
      req.file.buffer,
      actorOf(req),
    ));
    await logAudit({
      req,
      action: "inventory.csv_stock_update",
      entityType: "inventory_import",
      after: { updated: result.updated, failed: result.failed },
    });
    res.json({ success: true, ...result });
  } catch (error) {
    respondError(res, error);
  }
};

export const stockTemplate = (req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="sanwariyas-stock-update-template.csv"',
  );
  res.send("sku,stock,delta\nSW-1001,120,\nSW-1002,,-5\n");
};
