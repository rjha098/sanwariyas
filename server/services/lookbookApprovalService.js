//File: server/services/lookbookApprovalServices.js 

import { materializeLookbookSource } from "./lookbookPdfService.js";

import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import fsp from "node:fs/promises";
import sharp from "sharp";

import Lookbook from "../models/Lookbook.js";

import {
  keyFromPublicUrl,
  uploadVerifiedFile,
  deleteR2Keys,
} from "./r2Service.js";

import { cropImage, validateCropRect } from "./lookbookCropService.js";

import { removePrintedPrice } from "../utils/pageLabel.js";

import { getLookbookConfig } from "../utils/lookbookConfig.js";

const failApproval = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  throw error;
};

const cleanText = (value, maxLength) =>
  typeof value === "string" ? value.trim().slice(0, maxLength) : "";

const cleanDetails = (details = {}) => {
  const sizes = Array.isArray(details.sizes)
    ? [
        ...new Set(
          details.sizes.map((size) => cleanText(size, 20)).filter(Boolean),
        ),
      ].slice(0, 30)
    : [];

  return {
    productCode: cleanText(details.productCode, 40),

    fabric: removePrintedPrice(cleanText(details.fabric, 150)),

    sizes,

    colour: cleanText(details.colour, 100),

    description: removePrintedPrice(cleanText(details.description, 2000)),
  };
};

const rollbackUploads = async (keys) => {
  const uniqueKeys = [...new Set(keys)];

  if (!uniqueKeys.length) {
    return;
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await deleteR2Keys(uniqueKeys);
      return;
    } catch (error) {
      console.error(
        `[lookbook-approval] Rollback attempt ${attempt} failed:`,
        error.message,
      );

      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  }

  console.error(
    "[lookbook-approval] R2 cleanup requires manual attention:",
    uniqueKeys,
  );
};

const cleanupWorkDir = async (workDir) => {
  if (!workDir) {
    return;
  }

  try {
    await fsp.rm(workDir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 200,
    });
  } catch (error) {
    console.error(
      "[lookbook-approval] Temporary cleanup failed:",
      error.message,
    );
  }
};

const cleanupApprovedPreviews = async (item, catalogueId) => {
  const prefix = `lookbooks/previews/${catalogueId}/`;
  const keys = [
    ...new Set(
      Object.values(item.sourceAssets || {}).filter(
        (key) => typeof key === "string" && key.startsWith(prefix),
      ),
    ),
  ];
  if (!keys.length) return;
  try {
    for (const key of keys) {
      if (
        !(await Lookbook.exists({
          _id: { $ne: item._id },
          $or: ["full", "display", "thumb"].map((f) => ({
            [`sourceAssets.${f}`]: key,
          })),
        }))
      ) {
        await deleteR2Keys([key], { privateObject: true });
      }
    }
    await Lookbook.updateOne(
      {
        _id: item._id,
        catalogueId,
        cropStatus: "approved",
        "sourceAssets.full": item.sourceAssets.full,
      },
      { $set: { sourceAssets: { full: "", display: "", thumb: "" } } },
    );
  } catch (error) {
    console.error(
      "[lookbook-approval] Preview cleanup pending:",
      error.message,
    );
  }
};

const formatApprovedItem = (item) => ({
  _id: item._id,

  image: item.image,

  full: item.full,

  display: item.display,

  thumb: item.thumb,

  width: item.width,

  height: item.height,

  cropRect: item.cropRect,

  cropStatus: item.cropStatus,

  cropApprovedAt: item.cropApprovedAt,

  pageType: item.pageType || "product",
  extractedDetails: item.extractedDetails,

  isPublished: item.isPublished,
});

export const approveLookbookCrop = async ({
  catalogueId,
  itemId,
  cropRect,
  extractedDetails,
  confirmed,
  pageType = "product",
  recrop = false,
  expectedFull,
}) => {
  if (confirmed !== true) {
    failApproval("Crop confirmation is required.");
  }

  const rect = validateCropRect(cropRect);

  const details = cleanDetails(
    pageType === "product" ? extractedDetails || {} : {},
  );
  if (!["product", "cover", "thank-you"].includes(pageType))
    failApproval("Invalid page type.");
  if (pageType === "product" && !details.productCode) {
    failApproval("Product code is required.");
  }

  const item = await Lookbook.findOne({
    _id: itemId,

    catalogueId,

    cropRequired: true,
  }).lean();

  if (!item) {
    failApproval("Catalogue image not found.", 404);
  }

  const replacing = item.cropStatus === "approved";
  if (
    replacing
      ? recrop !== true ||
        item.sourceType !== "page" ||
        expectedFull !== item.full
      : item.cropStatus !== "pending"
  ) {
    failApproval("Image changed or re-crop was not confirmed.", 409);
  }
  const cleanupOld = async () => {
    if (!replacing) return;
    const prefix = `lookbooks/pages/${catalogueId}/${itemId}/`;
    const fields = ["image", "full", "display", "thumb"];
    for (const url of new Set(fields.map((f) => item[f]))) {
      try {
        const key = keyFromPublicUrl(url);
        if (!key?.startsWith(prefix) || url === urls.full) continue;
        if (
          !(await Lookbook.exists({ $or: fields.map((f) => ({ [f]: url })) }))
        ) {
          await deleteR2Keys([key]);
        }
      } catch (error) {
        console.error("[lookbook] Old image cleanup pending:", error.message);
      }
    }
  };
  const cfg = getLookbookConfig();

  const attemptedKeys = [];

  const urls = {};

  let workDir = "";

  let saved = false;

  let databaseWriteStarted = false;

  let databaseWriteCompleted = false;

  let finalWidth = 0;

  let finalHeight = 0;

  try {
    workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lookbook-approval-"));

    const sourcePath = path.join(workDir, "source.webp");

    const croppedPath = path.join(workDir, "cropped.webp");

    await materializeLookbookSource(item, workDir);

    await cropImage(sourcePath, croppedPath, rect);

    const variants = [["full", cfg.fullMaxPx]];

    const version = crypto.randomUUID();

    for (const [variant, maxPx] of variants) {
      const outputPath = path.join(workDir, `${variant}.webp`);

      const result = await sharp(croppedPath, {
        limitInputPixels: cfg.maxInputPixels,
      })
        .resize({
          width: maxPx,

          height: maxPx,

          fit: "inside",

          withoutEnlargement: true,
        })
        .webp({
          quality: cfg.webpQuality,

          effort: 4,
        })
        .toFile(outputPath);

      if (variant === "full") {
        finalWidth = result.width;

        finalHeight = result.height;
      }

      const key =
        `lookbooks/pages/${catalogueId}/` +
        `${itemId}/${version}-${variant}.webp`;

      attemptedKeys.push(key);

      const uploaded = await uploadVerifiedFile(key, outputPath, "image/webp");

      if (
        !uploaded ||
        uploaded.key !== key ||
        typeof uploaded.url !== "string" ||
        !uploaded.url.trim()
      ) {
        throw new Error("R2 image upload verification failed.");
      }

      urls.full = urls.display = urls.thumb = uploaded.url;
    }

    if (
      !urls.full ||
      !urls.display ||
      !urls.thumb ||
      !finalWidth ||
      !finalHeight
    ) {
      throw new Error("Catalogue image variants are incomplete.");
    }

    databaseWriteStarted = true;

    const updated = await Lookbook.findOneAndUpdate(
      {
        _id: itemId,

        catalogueId,

        cropRequired: true,

        cropStatus: item.cropStatus,
        updatedAt: item.updatedAt,
      },
      {
        $set: {
          image: urls.display,

          full: urls.full,

          display: urls.display,

          thumb: urls.thumb,

          width: finalWidth,

          height: finalHeight,

          pageType,
          styleNumber: details.productCode,

          detailText: details.description,

          extractedDetails: details,

          cropRect: rect,

          cropStatus: "approved",

          cropApprovedAt: new Date(),

          isPublished: replacing ? item.isPublished : false,
        },
      },
      {
        new: true,

        runValidators: true,
      },
    ).lean();

    databaseWriteCompleted = true;

    if (!updated) {
      failApproval("Image changed during approval. Reload and try again.", 409);
    }

    saved = true;

    await cleanupApprovedPreviews(item, catalogueId);
    await cleanupOld();
    return formatApprovedItem(updated);
  } catch (error) {
    if (!saved && databaseWriteStarted && !databaseWriteCompleted) {
      let persistedItem = null;

      let databaseCheckSucceeded = false;

      try {
        persistedItem = await Lookbook.findOne({
          _id: itemId,

          catalogueId,
        })
          .read("primary")
          .lean();

        databaseCheckSucceeded = true;
      } catch (verificationError) {
        console.error(
          "[lookbook-approval] Database verification failed:",
          verificationError.message,
        );
      }

      if (
        databaseCheckSucceeded &&
        persistedItem &&
        persistedItem.cropStatus === "approved" &&
        persistedItem.full === urls.full &&
        persistedItem.display === urls.display &&
        persistedItem.thumb === urls.thumb
      ) {
        saved = true;

        await cleanupApprovedPreviews(item, catalogueId);
        await cleanupOld();
        return formatApprovedItem(persistedItem);
      }

      console.error(
        "[lookbook-approval] Database write outcome uncertain. R2 objects retained for safety:",
        {
          catalogueId,

          itemId,

          keys: attemptedKeys,
        },
      );

      failApproval(
        "Approval could not be confirmed. Refresh the catalogue before trying again.",
        503,
      );
    }

    if (!saved && attemptedKeys.length) {
      await rollbackUploads(attemptedKeys);
    }

    throw error;
  } finally {
    await cleanupWorkDir(workDir);
  }
};
