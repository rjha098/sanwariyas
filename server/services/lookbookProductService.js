//File: server/services/lookbookProductService.js 

import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import fsp from "node:fs/promises";
import mongoose from "mongoose";
import sharp from "sharp";

import Product from "../models/Product.js";
import Lookbook from "../models/Lookbook.js";

import {
  downloadR2File,
  uploadVerifiedFile,
  deleteR2Keys,
  keyFromPublicUrl,
  publicUrlForKey,
  r2ObjectExists,
} from "./r2Service.js";

import { removePrintedPrice } from "../utils/pageLabel.js";
import { getLookbookConfig } from "../utils/lookbookConfig.js";

const fail = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  throw error;
};

const validId = (value) =>
  typeof value === "string" &&
  /^[a-fA-F0-9]{24}$/.test(value) &&
  mongoose.Types.ObjectId.isValid(value);

const clean = (value, max = 2000) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const searchLookbookProducts = async ({
  query = "",
  limit = 20,
} = {}) => {
  const search = clean(query, 100);

  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 20)));

  if (!search) return [];

  const pattern = new RegExp(escapeRegex(search), "i");

  return Product.find({
    $or: [{ sku: pattern }, { name: pattern }],
  })
    .select("_id name sku image category")
    .sort({ name: 1, _id: 1 })
    .limit(safeLimit)
    .lean();
};

const getApprovedItem = async (catalogueId, itemId) => {
  if (!validId(catalogueId) || !validId(itemId)) {
    fail("Invalid catalogue or image ID.");
  }

  const item = await Lookbook.findOne({
    _id: itemId,
    catalogueId,
    cropRequired: true,
    cropStatus: "approved",
    sourceType: { $ne: "embedded" },
    pageType: { $in: ["product", null] },
  }).lean();

  if (!item) {
    fail("Approved Lookbook image not found.", 404);
  }

  const sourceKey = keyFromPublicUrl(item.full);

  const prefix = `lookbooks/pages/${catalogueId}/${itemId}/`;

  if (
    !sourceKey ||
    !sourceKey.startsWith(prefix) ||
    !sourceKey.endsWith("-full.webp") ||
    !/^[a-zA-Z0-9/_-]+\.webp$/.test(sourceKey)
  ) {
    fail("Approved R2 source is unavailable.", 409);
  }

  return { item, sourceKey };
};

const destinationPrefix = (productId, itemId, sourceKey) => {
  const hash = crypto
    .createHash("sha256")
    .update(sourceKey)
    .digest("hex")
    .slice(0, 24);

  return `products/cropped/${productId}/${itemId}-${hash}-`;
};

const findLinkedImage = (product, prefix) => {
  const images = [
    product.image,
    ...(product.images || []),
    ...(product.colourImages || []).flatMap((entry) => entry.images || []),
  ].filter(Boolean);

  return (
    images.find((url) => {
      const key = keyFromPublicUrl(url);

      return key && key.startsWith(prefix) && key.endsWith(".webp");
    }) || ""
  );
};

const rollback = async (key) => {
  if (!key) return;

  try {
    const url = publicUrlForKey(key);

    const referenced = await Product.exists({
      $or: [{ image: url }, { images: url }, { "colourImages.images": url }],
    });

    if (!referenced) {
      await deleteR2Keys([key]);
    }
  } catch (error) {
    console.error("[lookbook-product] Cleanup requires review");
  }
};

export const getLookbookProductPreview = async ({
  catalogueId,
  itemId,
  productId,
}) => {
  if (!validId(productId)) {
    fail("Invalid product ID.");
  }

  const { item, sourceKey } = await getApprovedItem(catalogueId, itemId);

  const product = await Product.findById(productId)
    .select(
      "_id name sku image images colourImages description price updatedAt",
    )
    .lean();

  if (!product) {
    fail("Product not found.", 404);
  }

  const prefix = destinationPrefix(productId, itemId, sourceKey);

  const linkedImage = findLinkedImage(product, prefix);

  return {
    product,
    lookbook: {
      _id: item._id,
      image: item.display || item.image,
      productCode: item.extractedDetails?.productCode || item.styleNumber || "",
      description: removePrintedPrice(
        clean(item.extractedDetails?.description || item.detailText),
      ),
      fabric: clean(item.extractedDetails?.fabric, 150),
      colour: clean(item.extractedDetails?.colour, 100),
      sizes: item.extractedDetails?.sizes || [],
    },
    alreadyLinked: Boolean(linkedImage),
    linkedImage: linkedImage || null,
  };
};

export const linkLookbookImageToProduct = async ({
  catalogueId,
  itemId,
  productId,
  confirmed = false,
  updateDescription = false,
  description = "",
  expectedUpdatedAt,
}) => {
  if (confirmed !== true) {
    fail("Admin confirmation is required.");
  }

  if (!validId(productId)) {
    fail("Invalid product ID.");
  }

  if (typeof updateDescription !== "boolean") {
    fail("Invalid description update option.");
  }

  const { item, sourceKey } = await getApprovedItem(catalogueId, itemId);

  const product = await Product.findById(productId)
    .select("_id name sku image images colourImages description updatedAt")
    .lean();

  if (!product) {
    fail("Product not found.", 404);
  }

  const prefix = destinationPrefix(productId, itemId, sourceKey);

  const existing = findLinkedImage(product, prefix);

  if (existing) {
    const exists = await r2ObjectExists(keyFromPublicUrl(existing));

    if (!exists) {
      fail("Linked image is missing from R2.", 409);
    }

    return {
      success: true,
      alreadyLinked: true,
      image: existing,
      message: "Image is already linked.",
    };
  }

  let finalDescription = "";

  if (updateDescription) {
    if (
      typeof expectedUpdatedAt !== "string" ||
      !product.updatedAt ||
      product.updatedAt.toISOString() !== expectedUpdatedAt
    ) {
      fail("Product changed. Refresh preview first.", 409);
    }

    finalDescription = removePrintedPrice(clean(description)).trim();

    if (!finalDescription) {
      fail("Reviewed description is required.");
    }
  }

  const cfg = getLookbookConfig();

  let workDir = "";
  let uploadedKey = "";
  let committed = false;

  try {
    workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lookbook-product-"));

    const sourcePath = path.join(workDir, "source.webp");

    await downloadR2File(sourceKey, sourcePath, { privateObject: false });

    const metadata = await sharp(sourcePath, {
      limitInputPixels: cfg.maxInputPixels,
    }).metadata();

    if (
      metadata.format !== "webp" ||
      !metadata.width ||
      !metadata.height ||
      metadata.width < 16 ||
      metadata.height < 16
    ) {
      fail("Invalid source image.", 422);
    }

    const key = `${prefix}${crypto.randomUUID()}.webp`;

    uploadedKey = key;

    const uploaded = await uploadVerifiedFile(key, sourcePath, "image/webp");

    if (!uploaded.url || uploaded.key !== key) {
      fail("R2 verification failed.", 502);
    }

    const sourceStillValid = await Lookbook.exists({
      _id: item._id,
      catalogueId,
      cropStatus: "approved",
      cropRequired: true,
      sourceType: { $ne: "embedded" },
      pageType: { $in: ["product", null] },
      full: item.full,
    });

    if (!sourceStillValid) {
      fail("Source image changed. Retry.", 409);
    }

    const duplicatePattern = new RegExp(
      `^${escapeRegex(publicUrlForKey(prefix))}`,
    );

    const filter = {
      _id: productId,
      updatedAt: product.updatedAt,
      $nor: [
        { image: duplicatePattern },
        { images: duplicatePattern },
        {
          "colourImages.images": duplicatePattern,
        },
      ],
    };

    const update = {
      $addToSet: {
        images: {
          $each: [...new Set([product.image, uploaded.url].filter(Boolean))],
        },
      },
    };

    if (updateDescription) {
      update.$set = {
        description: finalDescription,
      };
    }

    const updated = await Product.findOneAndUpdate(filter, update, {
      new: true,
      runValidators: true,
    })
      .select("_id name sku image images description")
      .lean();

    if (!updated) {
      fail("Product changed during transfer. Refresh and retry.", 409);
    }

    committed = true;

    return {
      success: true,
      alreadyLinked: false,
      image: uploaded.url,
      objectKey: key,
      product: updated,
      descriptionUpdated: updateDescription,
      message: "Image added to product gallery.",
    };
  } catch (error) {
    if (!committed && uploadedKey) {
      await rollback(uploadedKey);
    }

    throw error;
  } finally {
    if (workDir) {
      await fsp
        .rm(workDir, {
          recursive: true,
          force: true,
        })
        .catch((error) => {
          console.error("[lookbook-product] Temporary cleanup:", error.message);
        });
    }
  }
};
