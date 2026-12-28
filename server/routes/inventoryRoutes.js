// FILE: server/routes/inventoryRoutes.js

import express from "express";
import {
  listInventory,
  updateStock,
  stockHistory,
  stockCsvUpload,
  bulkStockUpdate,
  stockTemplate,
} from "../controllers/inventoryController.js";
import { requireAdmin } from "../utils/authUtils.js";
import {
  listSets,
  setsHistory,
  updateColourStock,
  createColour,
  deleteColour,
  updateColourImages,
  updateSettings,
  downloadImportTemplate,
  downloadInventoryExport,
  previewSetImport,
  commitSetImport,
  rollbackSetImport,
  listSetImports,
  xlsxUpload,
} from "../controllers/setInventoryController.js";
import { uploadProductImages, processProductImages } from "../middlewares/productImageUpload.js";

const router = express.Router();

// Set composition + colour-wise inventory (registered before the /:id routes)
router.get("/sets", requireAdmin, listSets);
router.get("/sets/template", requireAdmin, downloadImportTemplate);
router.get("/export", requireAdmin, downloadInventoryExport);
router.get("/sets/imports", requireAdmin, listSetImports);
router.post("/sets/import/preview", requireAdmin, (req, res, next) =>
  xlsxUpload(req, res, (error) =>
    error ? res.status(400).json({ success: false, message: error.code==="LIMIT_FILE_SIZE"?"Excel workbook must be at most 5 MB.":error.message }) : next(),
  ),
  previewSetImport,
);
router.post("/sets/import/commit", requireAdmin, commitSetImport);
router.post("/sets/imports/:batchId/rollback", requireAdmin, rollbackSetImport);
router.get("/sets/:id/history", requireAdmin, setsHistory);
router.patch("/sets/:id/stock", requireAdmin, updateColourStock);
router.post("/sets/:id/colours", requireAdmin, createColour);
router.delete("/sets/:id/colours", requireAdmin, deleteColour);
router.patch("/sets/:id/settings", requireAdmin, updateSettings);
router.post("/sets/:id/colour-images", requireAdmin, uploadProductImages, processProductImages, updateColourImages);

router.get("/", requireAdmin, listInventory);
router.get("/template", requireAdmin, stockTemplate);
router.post("/bulk", requireAdmin, (req, res, next) =>
  stockCsvUpload(req, res, (error) =>
    error ? res.status(400).json({ success: false, message: error.code==="LIMIT_FILE_SIZE"?"CSV must be at most 5 MB.":error.message }) : next(),
  ),
  bulkStockUpdate,
);
router.get("/:id/history", requireAdmin, stockHistory);
router.patch("/:id", requireAdmin, updateStock);

export default router;