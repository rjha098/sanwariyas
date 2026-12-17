// FILE: server/routes/lookbookRoutes.js

import express from "express";
import rateLimit from "express-rate-limit";

import {
  upload as uploadLookbook,
  verifyUploadedImages,
} from "../middlewares/upload.js";

import { handleCataloguePdfUpload } from "../middlewares/pdfUpload.js";

import {
  createLookbookItem,
  updateLookbookItem,
  deleteLookbookItem,
  bulkDeleteLookbookItems,
} from "../controllers/lookbookController.js";

import {
  getLookbookPublicConfig,
  getPublishedCatalogues,
  getPublicLookbook,
  listCatalogues,
  getCatalogue,
  createCatalogue,
  retryCatalogue,
  updateCatalogue,
  deleteCatalogue,
  updateCatalogueItem,
  getCatalogueItemPreview,
  previewCatalogueItemCrop,
  autoDetectCatalogueCrop,
  approveCatalogueItemCrop,
  setItemsPublished,
  reorderCatalogueItems,
  guardCatalogueItems,
} from "../controllers/lookbookCatalogueController.js";

import { extractCatalogueItemText } from "../controllers/lookbookTextController.js";

import {
  getActiveQuestions,
  getAllQuestions,
  createQuestion,
  updateQuestion,
  deleteQuestion,
} from "../controllers/lookbookQuestionController.js";

import {
  createLookbookInquiry,
  getLookbookInquiries,
  updateLookbookInquiry,
  deleteLookbookInquiry,
} from "../controllers/lookbookInquiryController.js";

import { makeRateLimitStore } from "../utils/mongoRateLimitStore.js";

import { requireAdmin } from "../utils/authUtils.js";

import { searchProductsForLookbook, previewLookbookProduct, linkLookbookProduct }
  from "../controllers/lookbookProductController.js";

const router = express.Router();
router.get("/products/search", requireAdmin, searchProductsForLookbook);
router.get("/catalogues/:id/items/:itemId/product-preview", requireAdmin, previewLookbookProduct);
router.post("/catalogues/:id/items/:itemId/link-product", requireAdmin,
  express.json({ limit: "32kb" }), linkLookbookProduct);

// ======================================================
// RATE LIMITERS
// ======================================================

const lookbookInquiryLimiter = rateLimit({
  store: makeRateLimitStore("lookbook-inquiry"),
  passOnStoreError: true,
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many inquiries. Please try again later.",
  },
});

const autoCropLimiter = rateLimit({
  store: makeRateLimitStore("lookbook-auto-crop"),
  windowMs: 60 * 1000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many OCR requests. Please wait before trying again.",
  },
});

// ======================================================
// LOOKBOOK INQUIRIES
// ======================================================

router.post(
  "/inquiries",
  lookbookInquiryLimiter,
  express.json(),
  createLookbookInquiry,
);

router.get("/inquiries", requireAdmin, getLookbookInquiries);

router.patch(
  "/inquiries/:id",
  requireAdmin,
  express.json(),
  updateLookbookInquiry,
);

router.delete("/inquiries/:id", requireAdmin, deleteLookbookInquiry);

// ======================================================
// MAGAZINE QUESTIONS
// ======================================================

router.get("/questions", getActiveQuestions);

router.get("/questions/all", requireAdmin, getAllQuestions);

router.post("/questions", requireAdmin, express.json(), createQuestion);

router.patch("/questions/:id", requireAdmin, express.json(), updateQuestion);

router.delete("/questions/:id", requireAdmin, deleteQuestion);

// ======================================================
// PUBLIC CATALOGUES
// ======================================================

router.get("/config", getLookbookPublicConfig);

router.get("/catalogues", getPublishedCatalogues);

// ======================================================
// ADMIN CATALOGUES
// ======================================================

router.get("/catalogues/admin/all", requireAdmin, listCatalogues);

router.get("/catalogues/admin/:id", requireAdmin, getCatalogue);

router.post(
  "/catalogues",
  requireAdmin,
  handleCataloguePdfUpload,
  createCatalogue,
);

router.post("/catalogues/:id/retry", requireAdmin, retryCatalogue);

router.patch("/catalogues/:id", requireAdmin, express.json(), updateCatalogue);

router.delete("/catalogues/:id", requireAdmin, deleteCatalogue);

router.put(
  "/catalogues/:id/order",
  requireAdmin,
  express.json({
    limit: "512kb",
  }),
  reorderCatalogueItems,
);

router.post(
  "/catalogues/:id/publish-items",
  requireAdmin,
  express.json({
    limit: "512kb",
  }),
  setItemsPublished,
);

// ======================================================
// PRIVATE IMAGE PREVIEW
// ======================================================

router.get(
  "/catalogues/:id/items/:itemId/preview",
  requireAdmin,
  getCatalogueItemPreview,
);

router.post(
  "/catalogues/:id/items/:itemId/crop-preview",
  requireAdmin,
  express.json({
    limit: "16kb",
  }),
  previewCatalogueItemCrop,
);

// ======================================================
// AUTOMATIC CROP
// ======================================================

router.post(
  "/catalogues/:id/items/:itemId/auto-crop",
  requireAdmin,
  autoCropLimiter,
  autoDetectCatalogueCrop,
);

// ======================================================
// MANUAL TEXT SELECTION OCR
// ======================================================

router.post(
  "/catalogues/:id/items/:itemId/extract-text",
  requireAdmin,
  autoCropLimiter,
  express.json({
    limit: "16kb",
  }),
  extractCatalogueItemText,
);

// ======================================================
// CROP APPROVAL
// ======================================================

router.post(
  "/catalogues/:id/items/:itemId/approve-crop",
  requireAdmin,
  express.json({
    limit: "32kb",
  }),
  approveCatalogueItemCrop,
);

router.patch(
  "/catalogues/:id/items/:itemId",
  requireAdmin,
  express.json(),
  updateCatalogueItem,
);

// ======================================================
// LEGACY LOOKBOOK IMAGE UPLOAD
// ======================================================

const handleLookbookUpload = (req, res, next) => {
  uploadLookbook.single("image")(req, res, (error) => {
    if (!error) {
      return next();
    }

    const message =
      error.code === "LIMIT_FILE_SIZE"
        ? "Photo size is too large! Maximum limit is 2MB."
        : error.message || "Image upload failed.";

    return res.status(400).json({
      success: false,
      message,
    });
  });
};

// ======================================================
// PUBLIC FEED
// ======================================================

router.get("/", getPublicLookbook);

// ======================================================
// LEGACY LOOKBOOK MANAGEMENT
// ======================================================

router.post(
  "/",
  requireAdmin,
  handleLookbookUpload,
  verifyUploadedImages,
  createLookbookItem,
);

router.post(
  "/bulk-delete",
  requireAdmin,
  guardCatalogueItems,
  bulkDeleteLookbookItems,
);

router.patch(
  "/:id",
  requireAdmin,
  guardCatalogueItems,
  handleLookbookUpload,
  verifyUploadedImages,
  updateLookbookItem,
);

router.delete("/:id", requireAdmin, guardCatalogueItems, deleteLookbookItem);

export default router;
