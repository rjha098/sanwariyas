 // FILE: server/controllers/lookbookTextController.js
import os from "node:os";
import path from "node:path";
import fsp from "node:fs/promises";

import Lookbook from "../models/Lookbook.js";
import LookbookCatalogue from "../models/LookbookCatalogue.js";

import { materializeLookbookSource } from "../services/lookbookPdfService.js";

import { isObjectId, isCatalogueBusy } from "../services/lookbookPdfService.js";

import { validateCropRect } from "../services/lookbookCropService.js";

import { extractSelectedCatalogueText } from "../services/lookbookAutoCropService.js";

const fail = (res, status, message) =>
  res.status(status).json({
    success: false,
    message,
  });

export const extractCatalogueItemText = async (req, res) => {
  let workDir = "";

  res.setHeader("Cache-Control", "private, no-store");

  try {
    const { id, itemId } = req.params;

    if (!isObjectId(id) || !isObjectId(itemId)) {
      return fail(res, 400, "Invalid catalogue or image id.");
    }

    const textRect = validateCropRect(req.body?.textRect);

    if (isCatalogueBusy(id)) {
      return fail(res, 409, "Wait until catalogue processing finishes.");
    }

    const catalogue = await LookbookCatalogue.findById(id)
      .select("_id storageProvider status")
      .lean();

    if (!catalogue) {
      return fail(res, 404, "Catalogue not found.");
    }

    if (
      catalogue.status === "processing" ||
      catalogue.storageProvider !== "r2"
    ) {
      return fail(res, 409, "Catalogue is not ready for text extraction.");
    }

    const item = await Lookbook.findOne({
      _id: itemId,
      catalogueId: id,
      cropRequired: true,
    })
      .select("_id catalogueId sourceAssets cropStatus sourceType pageNumber")
      .lean();

    if (!item) {
      return fail(res, 404, "Catalogue image not found.");
    }

    workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lookbook-text-"));

    const sourcePath = path.join(workDir, "source.webp");

    await materializeLookbookSource(item, workDir);

    const result = await extractSelectedCatalogueText(
      sourcePath,
      workDir,
      textRect,
    );

    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    const status =
      Number.isInteger(error.status) &&
      error.status >= 400 &&
      error.status <= 599
        ? error.status
        : 500;

    console.error("[lookbook-text]", error.message);

    return fail(
      res,
      status,
      status === 500 ? "Could not extract selected text." : error.message,
    );
  } finally {
    if (workDir) {
      await fsp
        .rm(workDir, {
          recursive: true,
          force: true,
        })
        .catch((error) => {
          console.error("[lookbook-text] Cleanup failed:", error.message);
        });
    }
  }
};
