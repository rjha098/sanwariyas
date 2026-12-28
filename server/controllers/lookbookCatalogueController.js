import { retirePages, retirePreviews } from "../services/mediaStorage.js";
// FILE: server/controllers/lookbookCatalogueController.js
import { materializeLookbookSource } from "../services/lookbookPdfService.js";

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import crypto from "crypto";

import {
  uploadVerifiedFile,
  deleteR2Keys,
  keyFromPublicUrl,
  downloadR2File,
} from "../services/r2Service.js";
import { fileTypeFromFile } from "file-type";
import Lookbook from "../models/Lookbook.js";
import LookbookCatalogue from "../models/LookbookCatalogue.js";
import { getLookbookConfig } from "../utils/lookbookConfig.js";
import {
  assertToolsAvailable,
  enqueueCatalogue,
  inspectPdf,
  isCatalogueBusy,
  isObjectId,
} from "../services/lookbookPdfService.js";
import os from "node:os";
import { removePrintedPrice } from "../utils/pageLabel.js";

import { cropImage } from "../services/lookbookCropService.js";

import { detectCatalogueCrop } from "../services/lookbookAutoCropService.js";
import { approveLookbookCrop } from "../services/lookbookApprovalService.js";

const str = (v, max) =>
  String(v ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, max);

const fail = (res, status, message) =>
  res.status(status).json({ success: false, message });

const handleError = (res, error, fallback = "Something went wrong.") => {
  if (error?.name === "CastError" || error?.name === "ValidationError") {
    return fail(res, 400, error.message);
  }
  console.error(`[lookbook-catalogue] ${error?.name}: ${error?.message}`);
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return fail(res, status, status === 500 ? fallback : error.message);
};

const retryStorageCleanup = async (operation) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
};

const removeTemp = async (file) => {
  try {
    if (file?.path) await fsp.rm(file.path, { force: true });
  } catch {
    /* best effort */
  }
};

const sha256File = (filePath) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(filePath)
      .on("error", reject)
      .on("data", (c) => hash.update(c))
      .on("end", () => resolve(hash.digest("hex")));
  });

const normalizeStyle = (v) =>
  String(v || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .slice(0, 40);

const reconcileStuck = async () => {
  const stuck = await LookbookCatalogue.find({ status: "processing" })
    .select("_id")
    .lean();
  const orphans = stuck.filter((c) => !isCatalogueBusy(c._id));
  if (!orphans.length) return;
  await LookbookCatalogue.updateMany(
    { _id: { $in: orphans.map((c) => c._id) }, status: "processing" },
    {
      $set: {
        status: "failed",
        stage: "Needs retry",
        error:
          "Processing was interrupted (the server restarted). Retry to continue where it stopped.",
      },
    },
  );
};

const itemCounts = async (ids) => {
  if (!ids.length) return new Map();
  const rows = await Lookbook.aggregate([
    { $match: { catalogueId: { $in: ids } } },
    {
      $group: {
        _id: "$catalogueId",
        total: { $sum: 1 },
        published: { $sum: { $cond: ["$isPublished", 1, 0] } },
        pages: { $sum: { $cond: [{ $eq: ["$sourceType", "page"] }, 1, 0] } },
        publishedPages: {
          $sum: {
            $cond: [
              {
                $and: [
                  "$isPublished",

                  {
                    $ne: ["$sourceType", "embedded"],
                  },

                  {
                    $or: [
                      {
                        $ne: [{ $ifNull: ["$cropRequired", false] }, true],
                      },
                      {
                        $eq: ["$cropStatus", "approved"],
                      },
                    ],
                  },
                ],
              },
              1,
              0,
            ],
          },
        },
        embedded: {
          $sum: { $cond: [{ $eq: ["$sourceType", "embedded"] }, 1, 0] },
        },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
};

const shapeCatalogue = (c, counts, cover) => {
  const n = counts.get(String(c._id)) || {};
  return {
    _id: c._id,
    title: c.title,
    collectionName: c.collectionName,
    season: c.season,
    description: c.description,
    status: c.status,
    error: c.error,
    stage: c.stage,
    totalPages: c.totalPages,
    donePages: (c.donePages || []).length,
    failedPages: c.failedPages || [],
    report: c.report,
    warnings: c.warnings || [],
    originalName: c.originalName,
    pdfBytes: c.pdfBytes,
    publishedAt: c.publishedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    counts: {
      total: (n.total || 0) - (n.embedded || 0),
      published: n.publishedPages || 0,
      pages: n.pages || 0,
      embedded: n.embedded || 0,
    },
    cover: cover || "",
  };
};

const covers = async (ids, publishedOnly = false) => {
  if (!ids.length) return new Map();

  const filter = {
    catalogueId: { $in: ids },

    thumb: {
      $exists: true,
      $nin: ["", null],
    },

    sourceType: { $ne: "embedded" },

    $or: [{ cropRequired: { $ne: true } }, { cropStatus: "approved" }],
  };

  if (publishedOnly) {
    filter.isPublished = true;
  }

  const rows = await Lookbook.aggregate([
    {
      $match: filter,
    },
    {
      $sort: {
        sortOrder: 1,
        _id: 1,
      },
    },
    {
      $group: {
        _id: "$catalogueId",
        thumb: { $first: "$thumb" },
        display: { $first: "$display" },
      },
    },
  ]);

  return new Map(rows.map((r) => [String(r._id), r.display || r.thumb]));
};

const publicDescription = (value) =>
  removePrintedPrice(
    String(value || "")
      .replace(/(?:^|\\n)\\s*colou?r\\s*:[^\\n]*/gi, "")
      .trim(),
  );
const publicItem = (d, catalogueTitle = "", cataloguePdfName = "") => ({
  _id: d._id,
  title: removePrintedPrice(d.title),
  styleNumber: d.styleNumber,
  detailText: publicDescription(
    d.extractedDetails?.description || d.detailText || "",
  ),
  extractedDetails: {
    productCode: d.extractedDetails?.productCode || d.styleNumber || "",
    fabric: removePrintedPrice(d.extractedDetails?.fabric || ""),
    sizes: Array.isArray(d.extractedDetails?.sizes)
      ? d.extractedDetails.sizes
      : [],
    description: publicDescription(
      d.extractedDetails?.description || d.detailText || "",
    ),
  },
  category: removePrintedPrice(d.category),
  badge: removePrintedPrice(d.badge),
  isFeatured: d.isFeatured,
  image: d.image,
  thumb: d.thumb || d.image,
  display: d.display || d.image,
  full: d.full || d.image,
  width: d.width || null,
  height: d.height || null,
  catalogueId: d.catalogueId || null,
  catalogueTitle: d.catalogueId ? removePrintedPrice(catalogueTitle) : "",
  cataloguePdfName: d.catalogueId ? removePrintedPrice(cataloguePdfName) : "",
  sourceType: d.sourceType || "legacy",
  pageNumber: d.pageNumber || null,
  pageType: d.pageType || "product",
  unselectable: ["cover", "thank-you"].includes(d.pageType),
});

export const getLookbookPublicConfig = (req, res) => {
  const cfg = getLookbookConfig();
  res.json({
    success: true,
    whatsappNumber: cfg.whatsappNumber || null,
    maxSelection: 40,
  });
};

export const getPublishedCatalogues = async (req, res) => {
  try {
    const list = await LookbookCatalogue.find({ status: "published" })
      .sort({ publishedAt: -1, _id: -1 })
      .lean();
    const ids = list.map((c) => c._id);
    const [counts, coverMap] = await Promise.all([
      itemCounts(ids),
      covers(ids, true),
    ]);
    res.json({
      success: true,
      catalogues: list.map((c) => {
        const shaped = shapeCatalogue(c, counts, coverMap.get(String(c._id)));
        return {
          _id: shaped._id,
          title: removePrintedPrice(shaped.title),
          collectionName: removePrintedPrice(shaped.collectionName),
          season: removePrintedPrice(shaped.season),
          description: removePrintedPrice(shaped.description),
          cover: shaped.cover,
          count: shaped.counts.published,
        };
      }),
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const getPublicLookbook = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 24, 1), 60);
    const skip = (page - 1) * limit;

    const legacy = { catalogueId: null, isPublished: { $ne: false },
      sourceType: { $ne: "embedded" },
      $or: [{ cropRequired: { $ne: true } }, { cropStatus: "approved" }] };
    let filter = legacy;
    let sort = { isFeatured: -1, createdAt: -1, _id: -1 };
    const titleById = new Map();
    const pdfNameById = new Map();

    const wantsCatalogues =
      req.query.scope === "all" || req.query.catalogue !== undefined;
    if (wantsCatalogues) {
      const catFilter = { status: "published" };
      if (req.query.catalogue !== undefined) {
        if (!isObjectId(String(req.query.catalogue))) {
          return fail(res, 400, "Invalid catalogue id.");
        }
        catFilter._id = req.query.catalogue;
      }
      const published = await LookbookCatalogue.find(catFilter)
        .select("_id title originalName")
        .lean();
      published.forEach((c) => {
        titleById.set(String(c._id), c.title);
        pdfNameById.set(String(c._id), c.originalName || c.title);
      });
      const ids = published.map((c) => c._id);

      const catalogueClause = {
        catalogueId: { $in: ids },

        isPublished: true,

        sourceType: { $ne: "embedded" },

        $or: [{ cropRequired: { $ne: true } }, { cropStatus: "approved" }],
      };

      filter =
        req.query.catalogue !== undefined
          ? catalogueClause
          : { $or: [legacy, catalogueClause] };
      sort =
        req.query.catalogue !== undefined
          ? { sortOrder: 1, _id: 1 }
          : {
              isFeatured: -1,
              catalogueId: -1,
              sortOrder: 1,
              createdAt: -1,
              _id: -1,
            };
    }

    const [docs, total] = await Promise.all([
      Lookbook.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Lookbook.countDocuments(filter),
    ]);

    res.json({
      success: true,
      items: docs.map((d) => publicItem(
        d, titleById.get(String(d.catalogueId)), pdfNameById.get(String(d.catalogueId)),
      )),
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const listCatalogues = async (req, res) => {
  try {
    await reconcileStuck();
    const list = await LookbookCatalogue.find().sort({ createdAt: -1 }).lean();
    const ids = list.map((c) => c._id);
    const [counts, coverMap] = await Promise.all([
      itemCounts(ids),
      covers(ids),
    ]);
    const cfg = getLookbookConfig();
    res.json({
      success: true,
      catalogues: list.map((c) =>
        shapeCatalogue(c, counts, coverMap.get(String(c._id))),
      ),
      limits: {
        maxPdfMb: Math.round(cfg.maxPdfBytes / 1024 / 1024),
        maxPages: cfg.maxPages,
        maxCatalogues: cfg.maxCatalogues,
      },
      whatsappConfigured: !!cfg.whatsappNumber,
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const getCatalogue = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return fail(res, 400, "Invalid catalogue id.");
    await reconcileStuck();
    const c = await LookbookCatalogue.findById(id).lean();
    if (!c) return fail(res, 404, "Catalogue not found.");

    const filter = { catalogueId: c._id, sourceType: { $ne: "embedded" } };
    const [items, counts, coverMap] = await Promise.all([
      Lookbook.find(filter).sort({ sortOrder: 1, _id: 1 }).limit(1500).lean(),
      itemCounts([c._id]),
      covers([c._id]),
    ]);
    res.json({
      success: true,
      catalogue: shapeCatalogue(c, counts, coverMap.get(String(c._id))),
      items: items.map((d) => ({
        ...publicItem(d, c.title),

        isPublished: d.isPublished,
        sortOrder: d.sortOrder,
        cropRequired: Boolean(d.cropRequired),
        cropStatus: d.cropStatus || "pending",
        cropRect: d.cropRect,
        hasPrivatePreview: Boolean(
          d.sourceAssets?.full ||
          (c.storageProvider === "r2" &&
            c.pdfObjectKey &&
            d.sourceType === "page" &&
            d.cropRequired),
        ),

        extractedDetails: d.extractedDetails || {
          productCode: d.styleNumber || "",
          fabric: "",
          sizes: [],
          colour: "",
          description: d.detailText || "",
        },

        cropApprovedAt: d.cropApprovedAt || null,
      })),
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const createCatalogue = async (req, res) => {
  const file = req.file;
  let storedPdf = "";
  let uploadedPdfKey = "";
  let catalogueSaved = false;
  let saveStarted = false;
  let catalogueId = null;
  try {
    if (!file) return fail(res, 400, "Please choose a PDF file to upload.");

    const { maxCatalogues } = getLookbookConfig();
    const activeCount = await LookbookCatalogue.countDocuments({
      status: { $ne: "archived" },
    });
    if (activeCount >= maxCatalogues) {
      await removeTemp(file);
      return fail(
        res,
        409,
        `You already have ${activeCount} catalogues (maximum ${maxCatalogues}). Archive or delete one before uploading another.`,
      );
    }

    const type = await fileTypeFromFile(file.path);
    const header = Buffer.alloc(5);
    const fh = await fsp.open(file.path, "r");
    try {
      await fh.read(header, 0, 5, 0);
    } finally {
      await fh.close();
    }
    if (type?.mime !== "application/pdf" || header.toString() !== "%PDF-") {
      await removeTemp(file);
      return fail(res, 400, "The uploaded file is not a valid PDF.");
    }

    await assertToolsAvailable();
    const cfg = getLookbookConfig();
    const { pages } = await inspectPdf(file.path);
    if (pages > cfg.maxPages) {
      await removeTemp(file);
      return fail(
        res,
        400,
        `This PDF has ${pages} pages. The maximum allowed is ${cfg.maxPages}.`,
      );
    }

    const pdfHash = await sha256File(file.path);
    const dup = await LookbookCatalogue.findOne({
      pdfHash,
      status: { $ne: "archived" },
    })
      .select("title status")
      .lean();
    if (dup) {
      await removeTemp(file);
      return fail(
        res,
        409,
        `This PDF was already uploaded as "${dup.title}" (${dup.status}). Open that catalogue${dup.status === "failed" ? " and use Retry" : ""} instead of uploading it again.`,
      );
    }

    const originalName = str(path.basename(file.originalname || ""), 200);
    const title =
      str(req.body.title, 150) ||
      str(originalName.replace(/\.pdf$/i, ""), 150) ||
      "Untitled catalogue";

    const catalogue = new LookbookCatalogue({
      title,
      collectionName: str(req.body.collectionName, 80),
      season: str(req.body.season, 60),
      description: str(req.body.description, 1000),
      status: "processing",
      stage: "Queued",
      pdfHash,
      pdfFile: "pending",
      originalName,
      pdfBytes: file.size,
      totalPages: pages,
      startedAt: new Date(),
    });

    const pdfObjectKey = `lookbooks/originals/${catalogue._id}/${crypto.randomUUID()}.pdf`;

    catalogueId = catalogue._id;
    uploadedPdfKey = pdfObjectKey;
    const uploadedPdf = await uploadVerifiedFile(
      pdfObjectKey,
      file.path,
      "application/pdf",
      { privateObject: true },
    );

    if (uploadedPdf?.key !== pdfObjectKey)
      throw new Error("PDF upload verification failed.");

    catalogue.storageProvider = "r2";
    catalogue.pdfObjectKey = uploadedPdf.key;
    catalogue.pdfFile = "";

    saveStarted = true;
    await catalogue.save();
    catalogueSaved = true;

    await removeTemp(file);

    enqueueCatalogue(catalogue._id);

    res.status(202).json({
      success: true,
      message:
        "PDF accepted and queued for processing. It will be reviewable once the status shows Ready.",
      catalogue: {
        _id: catalogue._id,
        title: catalogue.title,
        status: catalogue.status,
        totalPages: pages,
      },
    });
  } catch (error) {
    await removeTemp(file);

    if (storedPdf) {
      await fsp
        .rm(storedPdf, {
          force: true,
        })
        .catch(() => {});
    }

    if (uploadedPdfKey && !catalogueSaved && saveStarted) {
      const persisted = await LookbookCatalogue.findById(catalogueId)
        .read("primary")
        .lean()
        .catch(() => null);
      if (persisted?.pdfObjectKey === uploadedPdfKey) {
        if (persisted.status === "processing") enqueueCatalogue(catalogueId);
        return res.status(202).json({
          success: true,
          message: "PDF accepted and queued for processing.",
          catalogue: {
            _id: persisted._id,
            title: persisted.title,
            status: persisted.status,
            totalPages: persisted.totalPages,
          },
        });
      }
      console.error(
        "[lookbook-catalogue] Uncertain save; retained PDF:",
        uploadedPdfKey,
      );
      return fail(
        res,
        503,
        "Upload could not be confirmed. Refresh the catalogue list before retrying.",
      );
    }

    if (uploadedPdfKey && !catalogueSaved) {
      await retryStorageCleanup(() =>
        deleteR2Keys([uploadedPdfKey], { privateObject: true }),
      ).catch((cleanupError) => {
        console.error(
          "[lookbook-catalogue] R2 cleanup failed:",
          cleanupError.message,
        );
      });
    }

    handleError(res, error, "Could not process the uploaded PDF.");
  }
};

export const retryCatalogue = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return fail(res, 400, "Invalid catalogue id.");
    if (isCatalogueBusy(id)) {
      return fail(res, 409, "This catalogue is already being processed.");
    }
    if (await LookbookCatalogue.exists({_id:id,status:"failed",storageProvider:{$ne:"r2"}}))
      return fail(res,409,"Migrate the legacy catalogue to private R2 before retrying.");
    const claimed = await LookbookCatalogue.findOneAndUpdate(
      { _id: id, status: "failed", storageProvider:"r2" },
      {
        $set: { status: "processing", stage: "Queued", error: "" },
      },
      { new: true },
    );
    if (!claimed) {
      return fail(res, 409, "Only failed catalogues can be retried.");
    }
    enqueueCatalogue(id);
    res.status(202).json({
      success: true,
      message: "Retry started. Only missing pages will be processed.",
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const updateCatalogue = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return fail(res, 400, "Invalid catalogue id.");
    const c = await LookbookCatalogue.findById(id);
    if (!c) return fail(res, 404, "Catalogue not found.");
    const b = req.body || {};

    if (b.title !== undefined) {
      const t = str(b.title, 150);
      if (!t) return fail(res, 400, "Title cannot be empty.");
      c.title = t;
    }
    if (b.collectionName !== undefined)
      c.collectionName = str(b.collectionName, 80);
    if (b.season !== undefined) c.season = str(b.season, 60);
    if (b.description !== undefined) c.description = str(b.description, 1000);

    if (b.status !== undefined) {
      if (!["draft", "published", "archived"].includes(b.status)) {
        return fail(res, 400, "Invalid status.");
      }
      if (["processing", "failed"].includes(c.status)) {
        return fail(
          res,
          409,
          "Finish processing (or retry) before changing the publication status.",
        );
      }

      if (b.status === "published") {
        const n = await Lookbook.countDocuments({
          catalogueId: c._id,

          isPublished: true,

          sourceType: { $ne: "embedded" },

          $or: [{ cropRequired: { $ne: true } }, { cropStatus: "approved" }],
        });

        if (!n) {
          return fail(
            res,
            400,
            "Publish at least one image before publishing the catalogue.",
          );
        }
        if (c.status !== "published") c.publishedAt = new Date();
      }
      c.status = b.status;
    }

    await c.save();

    const category = c.collectionName || c.title;
    await Lookbook.updateMany(
      { catalogueId: c._id },
      { $set: { category: category.slice(0, 80) } },
    );
    res.json({ success: true, message: "Catalogue updated." });
  } catch (error) {
    handleError(res, error);
  }
};

export const deleteCatalogue = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isObjectId(id)) {
      return fail(res, 400, "Invalid catalogue id.");
    }

    if (isCatalogueBusy(id)) {
      return fail(
        res,
        409,
        "This catalogue is being processed. Wait until it finishes.",
      );
    }

    const c = await LookbookCatalogue.findById(id)
      .select("_id storageProvider pdfObjectKey status")
      .lean();

    if (!c) {
      return fail(res, 404, "Catalogue not found.");
    }

    if (c.status === "processing") {
      return fail(res, 409, "Wait until catalogue processing finishes.");
    }
    if (
      c.storageProvider === "r2" &&
      c.pdfObjectKey &&
      !c.pdfObjectKey.startsWith(`lookbooks/originals/${c._id}/`)
    ) {
      return fail(res, 409, "Invalid catalogue PDF storage key.");
    }

    const items = await Lookbook.find({
      catalogueId: c._id,
    })
      .select("image display full thumb sourceAssets")
      .lean();

    const prefix = `lookbooks/pages/${c._id}/`;

    const publicKeys = [
      ...new Set(
        items
          .flatMap((item) => [item.image, item.display, item.full, item.thumb])
          .map(keyFromPublicUrl)
          .filter((key) => key && key.startsWith(prefix)),
      ),
    ];

    await Lookbook.deleteMany({
      catalogueId: c._id,
    });

    await LookbookCatalogue.deleteOne({
      _id: c._id,
    });

    // Historical local directories may contain shared files. Inventory them offline.
    const cleanupTasks = [];

    if (publicKeys.length) {
      cleanupTasks.push(retryStorageCleanup(() => retirePages(publicKeys)));
    }

    if (c.storageProvider === "r2" && c.pdfObjectKey) {
      cleanupTasks.push(
        retryStorageCleanup(() =>
          deleteR2Keys([c.pdfObjectKey], { privateObject: true }),
        ),
      );
    }
    const privatePrefix = `lookbooks/previews/${c._id}/`;

    const privateKeys = items
      .flatMap((item) => [
        item.sourceAssets?.full,
        item.sourceAssets?.display,
        item.sourceAssets?.thumb,
      ])
      .filter((key) => key && key.startsWith(privatePrefix));

    if (privateKeys.length) {
      cleanupTasks.push(
        retryStorageCleanup(() =>
          retirePreviews(c._id,privateKeys),
        ),
      );
    }
    const results = await Promise.allSettled(cleanupTasks);

    const failures = results.filter((result) => result.status === "rejected");

    for (const failure of failures) {
      console.error(
        "[lookbook-catalogue] Cleanup failed:",
        failure.reason?.message,
      );
    }

    return res.json({
      success: true,
      cleanupPending: failures.length > 0,
      message: failures.length
        ? "Catalogue deleted. Some storage files require cleanup."
        : "Catalogue and its images deleted.",
    });
  } catch (error) {
    handleError(res, error);
  }
};

const serveCropPreview = async (req, res, applyCrop = false) => {
  let workDir = "";

  try {
    const { id, itemId } = req.params;

    if (!isObjectId(id) || !isObjectId(itemId)) {
      return fail(res, 400, "Invalid id.");
    }

    const item = await Lookbook.findOne({
      _id: itemId,
      catalogueId: id,
    }).lean();

    if (!item) {
      return fail(res, 404, "Image not found.");
    }

    workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lookbook-crop-"));

    const sourcePath = path.join(workDir, "source.webp");

    await materializeLookbookSource(item, workDir);

    let outputPath = sourcePath;

    if (applyCrop) {
      outputPath = path.join(workDir, "cropped.webp");

      await cropImage(sourcePath, outputPath, req.body?.cropRect);
    }

    res.setHeader("Cache-Control", "private, no-store");

    res.setHeader("X-Content-Type-Options", "nosniff");

    res.type("image/webp");

    await new Promise((resolve, reject) => {
      res.sendFile(outputPath, (error) => {
        if (error) return reject(error);
        resolve();
      });
    });
  } catch (error) {
    if (!res.headersSent) {
      handleError(res, error, "Could not generate image preview.");
    } else {
      res.destroy();
    }
  } finally {
    if (workDir) {
      await fsp
        .rm(workDir, {
          recursive: true,
          force: true,
        })
        .catch((error) => {
          console.error("[lookbook-crop] Cleanup failed:", error.message);
        });
    }
  }
};

export const getCatalogueItemPreview = (req, res) =>
  serveCropPreview(req, res, false);

export const previewCatalogueItemCrop = (req, res) =>
  serveCropPreview(req, res, true);

export const autoDetectCatalogueCrop = async (req, res) => {
  let workDir = "";

  try {
    const { id, itemId } = req.params;

    if (!isObjectId(id) || !isObjectId(itemId)) {
      return fail(res, 400, "Invalid id.");
    }

    const item = await Lookbook.findOne({
      _id: itemId,
      catalogueId: id,
    }).lean();

    if (!item) {
      return fail(res, 404, "Image not found.");
    }

    workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lookbook-auto-"));

    const sourcePath = path.join(workDir, "source.webp");

    await materializeLookbookSource(item, workDir);

    const result = await detectCatalogueCrop(sourcePath, workDir);

    res.setHeader("Cache-Control", "private, no-store");

    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleError(res, error, "Automatic crop detection failed.");
  } finally {
    if (workDir) {
      await fsp
        .rm(workDir, {
          recursive: true,
          force: true,
        })
        .catch((error) => {
          console.error("[lookbook-auto-crop] Cleanup failed:", error.message);
        });
    }
  }
};
export const approveCatalogueItemCrop = async (req, res) => {
  try {
    const { id, itemId } = req.params;

    if (!isObjectId(id) || !isObjectId(itemId)) {
      return fail(res, 400, "Invalid id.");
    }

    if (isCatalogueBusy(id)) {
      return fail(res, 409, "Wait until catalogue processing finishes.");
    }

    const catalogue = await LookbookCatalogue.findById(id)
      .select("_id storageProvider")
      .lean();

    if (!catalogue) {
      return fail(res, 404, "Catalogue not found.");
    }

    if (catalogue.storageProvider !== "r2") {
      return fail(res, 409, "This catalogue does not use R2 storage.");
    }

    const item = await approveLookbookCrop({
      catalogueId: id,
      itemId,

      cropRect: req.body?.cropRect,

      extractedDetails: req.body?.extractedDetails,

      confirmed: req.body?.confirmed,
      pageType: req.body?.pageType,
      recrop: req.body?.recrop,
      expectedFull: req.body?.expectedFull,
    });

    return res.json({
      success: true,
      message: "Image approved and saved successfully.",
      item,
    });
  } catch (error) {
    if (
      Number.isInteger(error.status) &&
      error.status >= 400 &&
      error.status < 500
    ) {
      return fail(res, error.status, error.message);
    }

    return handleError(res, error);
  }
};
export const updateCatalogueItem = async (req, res) => {
  try {
    const { id, itemId } = req.params;

    if (!isObjectId(id) || !isObjectId(itemId)) {
      return fail(res, 400, "Invalid id.");
    }

    const item = await Lookbook.findOne({
      _id: itemId,
      catalogueId: id,
    });

    if (!item) {
      return fail(res, 404, "Image not found in this catalogue.");
    }

    const b = req.body || {};

    if (b.title !== undefined) {
      const t = str(b.title, 150);

      if (!t) {
        return fail(res, 400, "Title cannot be empty.");
      }

      item.title = t;
    }

    if (b.styleNumber !== undefined) {
      item.styleNumber = normalizeStyle(b.styleNumber);

      if (item.cropRequired && item.cropStatus === "approved") {
        item.set("extractedDetails.productCode", item.styleNumber);
      }
    }

    if (b.isPublished !== undefined) {
      if (typeof b.isPublished !== "boolean") {
        return fail(res, 400, "isPublished must be true or false.");
      }

      if (
        b.isPublished === true &&
        item.cropRequired &&
        item.cropStatus !== "approved"
      ) {
        return fail(res, 409, "Complete crop approval before publishing.");
      }

      item.isPublished = b.isPublished;
    }

    await item.save();

    return res.json({
      success: true,
      message: "Image updated.",
    });
  } catch (error) {
    return handleError(res, error);
  }
};

export const setItemsPublished = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isObjectId(id)) {
      return fail(res, 400, "Invalid catalogue id.");
    }

    const b = req.body || {};

    if (typeof b.isPublished !== "boolean") {
      return fail(res, 400, "isPublished must be true or false.");
    }

    const filter = {
      catalogueId: id,
    };

    if (Array.isArray(b.ids)) {
      if (!b.ids.length || b.ids.length > 2000 || !b.ids.every(isObjectId)) {
        return fail(res, 400, "Provide 1–2000 valid image ids.");
      }

      filter._id = {
        $in: b.ids,
      };
    } else if (["page", "embedded"].includes(b.sourceType)) {
      filter.sourceType = b.sourceType;
    } else if (b.sourceType !== "all") {
      return fail(res, 400, "Provide ids or a sourceType (page|embedded|all).");
    }

    if (b.isPublished === true) {
      filter.$or = [
        { cropRequired: { $ne: true } },
        { cropStatus: "approved" },
      ];
    }

    const r = await Lookbook.updateMany(filter, {
      $set: {
        isPublished: b.isPublished,
      },
    });

    return res.json({
      success: true,
      modified: r.modifiedCount,
      message: `${r.modifiedCount} image(s) ${
        b.isPublished ? "published" : "hidden"
      }.`,
    });
  } catch (error) {
    return handleError(res, error);
  }
};
export const reorderCatalogueItems = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return fail(res, 400, "Invalid catalogue id.");
    const ids = req.body?.ids;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 2000 ||
      !ids.every(isObjectId) ||
      new Set(ids).size !== ids.length
    ) {
      return fail(res, 400, "Provide a unique list of valid image ids.");
    }
    const owned = await Lookbook.countDocuments({
      catalogueId: id,
      _id: { $in: ids },
    });
    if (owned !== ids.length) {
      return fail(res, 400, "Some images do not belong to this catalogue.");
    }
    await Lookbook.bulkWrite(
      ids.map((itemId, index) => ({
        updateOne: {
          filter: { _id: itemId, catalogueId: id },
          update: { $set: { sortOrder: (index + 1) * 10 } },
        },
      })),
    );
    res.json({ success: true, message: "Order saved." });
  } catch (error) {
    handleError(res, error);
  }
};

export const guardCatalogueItems = async (req, res, next) => {
  try {
    const raw = req.params.id ? [req.params.id] : req.body?.ids;
    const ids = (Array.isArray(raw) ? raw : []).filter(isObjectId);
    if (
      ids.length &&
      (await Lookbook.exists({ _id: { $in: ids }, catalogueId: { $ne: null } }))
    ) {
      return fail(
        res,
        400,
        "This image belongs to a PDF catalogue. Manage it from the Catalogues section.",
      );
    }
    return next();
  } catch (error) {
    return handleError(res, error);
  }
};
