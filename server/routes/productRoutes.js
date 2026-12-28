// server/route/productRoutes.js

import express from "express";
import {
  checkProductsAvailability,
  createProduct,
  deleteProduct,
  getAdminProductById,
  getAdminProducts,
  getProducts,
  getProductBySlug,
  getCategories,
  seedData,
  updateProduct,
} from "../controllers/productController.js";

import { requireAdmin, optionalAuth } from "../utils/authUtils.js";
import combinedImportRoutes from "./combinedImportRoutes.js";
import { upload, verifyUploadedImages } from "../middlewares/upload.js";
import { handleBulkUpload } from "../middlewares/bulkUpload.js";
import {
  startBulkImport,
  getBulkImportJob,
  downloadTemplate,
} from "../controllers/bulkImportController.js";
import { uploadProductImages, processProductImages } from "../middlewares/productImageUpload.js";

const router = express.Router();

//  Specific routes FIRST
router.get("/", getProducts);
router.get("/categories", getCategories);
router.post("/check-availability", optionalAuth, checkProductsAvailability);
router.use("/combined-import", combinedImportRoutes);


// Bulk CSV + ZIP import (admin) — must come before /:slug and /:id
router.get("/bulk-import/template", requireAdmin, downloadTemplate);
router.get("/bulk-import/jobs/:jobId", requireAdmin, getBulkImportJob);
router.post("/bulk-import", requireAdmin, handleBulkUpload, startBulkImport);

// Admin-protected (must come before /:slug)
router.get("/admin/list", requireAdmin, getAdminProducts);
router.get("/admin/:id", requireAdmin, getAdminProductById);
router.post("/seed", (req,res,next)=>process.env.NODE_ENV==="production"
  ? res.status(404).json({success:false,message:"Not found."}) : next(), requireAdmin, seedData);
router.post(
  "/",
  requireAdmin,
  uploadProductImages,
  processProductImages,
  createProduct,
);
router.patch(
  "/:id",
  requireAdmin,
   uploadProductImages,
  processProductImages,
  updateProduct,
);
router.delete("/:id", requireAdmin, deleteProduct);

//  Wildcard LAST
router.get("/:slug", getProductBySlug);

export default router;
