// FILE: server/controllers/setInventoryController.js

import multer from "multer";
import * as sets from "../services/setInventoryService.js";
import { isStockMasterZoho } from "../services/zohoService.js";
import { logAudit } from "../services/auditService.js";
import { guardInventoryImport } from "../services/importGuard.js";
import { buildInventoryWorkbook } from "../services/inventoryExportService.js";

const ZOHO_LOCK_MESSAGE =
  'Stock is managed in Zoho Inventory. Change it in Zoho, then click "Sync from Zoho".';

const actorOf = (req) => req.authUser?.email || req.authUser?.id || "admin";

const respondError = (res, error) =>
  res
    .status(error.statusCode || 500)
    .json({ success: false, message: error.message });

const guarded =
  (handler, { stockChange = false } = {}) =>
  async (req, res) => {
    try {
      if (stockChange && isStockMasterZoho()) {
        return res
          .status(409)
          .json({ success: false, message: ZOHO_LOCK_MESSAGE });
      }
      await handler(req, res);
    } catch (error) {
      respondError(res, error);
    }
  };

export const xlsxUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
}).single("file");

export const listSets = guarded(async (req, res) => {
  const data = await sets.listColourInventory(req.query);
  res.json({ success: true, ...data });
});

export const setsHistory = guarded(async (req, res) => {
  const rows = await sets.listSetMovements({
    productId: req.params.id,
    limit: req.query.limit,
  });
  res.json({ success: true, movements: rows });
});

export const updateColourStock = guarded(
  async (req, res) => {
    const { setId, colour, mode, value, note } = req.body || {};
    const result = await sets.changeColourStock({
      productId: req.params.id,
      setId,
      colour,
      mode,
      value,
      note,
      actor: actorOf(req),
    });
    await logAudit({
      req,
      action: "stock.colour_changed",
      entityType: "product",
      entityId: req.params.id,
      entityLabel: `${colour} / set ${setId}`,
      before: { availableSets: result.before },
      after: { availableSets: result.after },
      meta: { mode, note },
    });
    res.json({ success: true, ...result });
  },
  { stockChange: true },
);

export const createColour = guarded(
  async (req, res) => {
    const { setId, colour, availableSets } = req.body || {};
    const result = await sets.addColour({
      productId: req.params.id,
      setId,
      colour,
      availableSets,
      actor: actorOf(req),
    });
    await logAudit({
      req,
      action: "inventory.colour_added",
      entityType: "product",
      entityId: req.params.id,
      entityLabel: `${result.colour} / set ${setId}`,
      after: result,
    });
    res.status(201).json({ success: true, ...result });
  },
  { stockChange: true },
);

export const deleteColour = guarded(
  async (req, res) => {
    const { setId, colour, confirm } = req.body || {};
    const result = await sets.removeColour({
      productId: req.params.id,
      setId,
      colour,
      confirm: confirm === true,
      actor: actorOf(req),
    });
    await logAudit({
      req,
      action: "inventory.colour_deleted",
      entityType: "product",
      entityId: req.params.id,
      entityLabel: `${result.removed} / set ${setId}`,
    });
    res.json({ success: true, ...result });
  },
  { stockChange: true },
);

export const updateColourImages = guarded(async (req, res) => {
  let keep = [];
  try {
    keep = JSON.parse(req.body?.keep || "[]");
  } catch {
    return res
      .status(400)
      .json({ success: false, message: "Invalid image list." });
  }
  const uploaded = Object.values(req.files || {})
    .flat()
    .map((f) => f.publicUrl)
    .filter(Boolean);
  const result = await sets.setColourImages({
    productId: req.params.id,
    colour: req.body?.colour,
    images: [...(Array.isArray(keep) ? keep : []), ...uploaded],
  });
  await logAudit({
    req,
    action: "product.colour_images_changed",
    entityType: "product",
    entityId: req.params.id,
    entityLabel: result.colour,
    after: { images: result.images.length },
  });
  res.json({ success: true, ...result });
});

export const updateSettings = guarded(async (req, res) => {
  const result = await sets.updateLowStockSets({
    productId: req.params.id,
    value: req.body?.lowStockSets,
  });
  await logAudit({
    req,
    action: "config.low_stock_level_changed",
    entityType: "product",
    entityId: req.params.id,
    after: result,
  });
  res.json({ success: true, ...result });
});

export const downloadImportTemplate = guarded(async (req, res) => {
  const wb = await sets.buildTemplateWorkbook();
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="sanwariyas-set-colour-stock-template.xlsx"',
  );
  await wb.xlsx.write(res);
  res.end();
});

export const downloadInventoryExport = guarded(async (req, res) => {
  const wb = await buildInventoryWorkbook();
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="sanwariyas-inventory-${stamp}.xlsx"`,
  );
  res.setHeader("Cache-Control", "no-store");
  await logAudit({
    req,
    action: "inventory.exported",
    entityType: "inventory_import",
    entityLabel: "Inventory Excel export",
  });
  await wb.xlsx.write(res);
  res.end();
});

export const previewSetImport = guarded(async (req, res) => {
  if (!req.file) {
    return res
      .status(400)
      .json({ success: false, message: "Please choose an .xlsx file." });
  }
  const data = await sets.previewImport({
    buffer: req.file.buffer,
    fileName: req.file.originalname,
    actor: actorOf(req),
  });
  res.json({ success: true, ...data });
});

export const commitSetImport = guarded(
  async (req, res) => {
    const { previewId, overwriteExisting } = req.body || {};
    if (!previewId) {
      return res
        .status(400)
        .json({ success: false, message: "previewId is required." });
    }
    const data = await guardInventoryImport(() => sets.commitImport({
      previewId,
      actor: actorOf(req),
      overwriteExisting: overwriteExisting === true,
    }));
    await logAudit({
      req,
      action: "inventory.set_import_committed",
      entityType: "inventory_import",
      entityId: data.batchId || "",
      after: data.summary,
      meta: { overwriteExisting: overwriteExisting === true },
    });
    res.json({ success: true, ...data });
  },
  { stockChange: true },
);

export const rollbackSetImport = guarded(
  async (req, res) => {
    const data = await guardInventoryImport(() => sets.rollbackImport({
      batchId: req.params.batchId,
      actor: actorOf(req),
    }));
    await logAudit({
      req,
      action: "inventory.set_import_rolled_back",
      entityType: "inventory_import",
      entityId: req.params.batchId,
    });
    res.json({ success: true, ...data });
  },
  { stockChange: true },
);

export const listSetImports = guarded(async (req, res) => {
  const batches = await sets.listImportBatches({ limit: req.query.limit });
  res.json({ success: true, batches });
});
