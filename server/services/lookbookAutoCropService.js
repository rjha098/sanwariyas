 // FILE: server/services/lookbookAutoCropService.js

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { getLookbookConfig } from "../utils/lookbookConfig.js";

import {
  parsePageLabel,
  extractStructuredDetails,
  removePrintedPrice,
} from "../utils/pageLabel.js";

import { validateCropRect } from "./lookbookCropService.js";

const run = promisify(execFile);

const noDetection = (message, result = null) => ({
  detected: false,
  requiresReview: true,
  message,
  cropRect: null,
  textRect: null,
  extractedDetails: null,
});

const serviceError = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const getPixelRegion = (rect, width, height) => {
  const crop = validateCropRect(rect);

  const left = Math.floor(crop.x * width);
  const top = Math.floor(crop.y * height);

  const right = Math.min(width, Math.ceil((crop.x + crop.width) * width));

  const bottom = Math.min(height, Math.ceil((crop.y + crop.height) * height));

  const region = {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };

  if (region.width < 16 || region.height < 16) {
    throw serviceError("Selected text area is too small.");
  }

  return region;
};

const getImageMetadata = async (sourcePath, cfg) => {
  const metadata = await sharp(sourcePath, {
    limitInputPixels: cfg.maxInputPixels,
  }).metadata();

  if (!metadata.width || !metadata.height) {
    throw serviceError("Invalid source image.");
  }

  return metadata;
};

const parseTsv = (stdout) => {
  const lines = new Map();

  for (const row of String(stdout).split(/\r?\n/).slice(1)) {
    const columns = row.split("\t");

    if (columns.length < 12) continue;

    const level = Number(columns[0]);
    const confidence = Number(columns[10]);

    const text = columns.slice(11).join("\t").trim();

    if (
      level !== 5 ||
      !Number.isFinite(confidence) ||
      confidence < 35 ||
      !text
    ) {
      continue;
    }

    const left = Number(columns[6]);
    const top = Number(columns[7]);
    const width = Number(columns[8]);
    const height = Number(columns[9]);

    if (
      ![left, top, width, height].every(Number.isFinite) ||
      left < 0 ||
      top < 0 ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }

    const lineId = columns.slice(1, 5).join("-");

    if (!lines.has(lineId)) {
      lines.set(lineId, []);
    }

    lines.get(lineId).push({
      text,
      confidence,
      left,
      top,
      right: left + width,
      bottom: top + height,
    });
  }

  return Array.from(lines.values())
    .map((words) => {
      words.sort((a, b) => a.left - b.left);

      return {
        text: words.map((word) => word.text).join(" "),

        left: Math.min(...words.map((word) => word.left)),

        top: Math.min(...words.map((word) => word.top)),

        right: Math.max(...words.map((word) => word.right)),

        bottom: Math.max(...words.map((word) => word.bottom)),

        confidence:
          words.reduce((sum, word) => sum + word.confidence, 0) / words.length,
      };
    })
    .sort((a, b) => a.top - b.top || a.left - b.left);
};

const runRegionOcr = async ({
  sourcePath,
  workDir,
  region,
  cfg,
  invert = false,
  threshold = false,
  psm = "6",
}) => {
  const preparedPath = path.join(workDir, `region-${crypto.randomUUID()}.png`);

  try {
    let image = sharp(sourcePath, {
      limitInputPixels: cfg.maxInputPixels,
    })
      .extract(region)
      .flatten({ background: "#ffffff" })
      .grayscale()
      .resize({
        width: 2400,
        height: 2400,
        fit: "inside",
      })
      .normalise();

    if (invert) {
      image = image.negate();
    }

    if (threshold) {
      image = image.threshold(120);
    }

    const output = await image.png().toFile(preparedPath);

    const { stdout } = await run(
      cfg.tesseract,
      [preparedPath, "stdout", "-l", "eng", "--psm", psm, "tsv"],
      {
        timeout: cfg.ocrTimeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
    );

    const scaleX = region.width / output.width;
    const scaleY = region.height / output.height;

    const lines = parseTsv(stdout).map((line) => ({
      ...line,

      left: region.left + line.left * scaleX,

      right: region.left + line.right * scaleX,

      top: region.top + line.top * scaleY,

      bottom: region.top + line.bottom * scaleY,
    }));

    const text = lines.map((line) => line.text).join("\n");

    const confidence = lines.length
      ? Math.round(
          lines.reduce((sum, line) => sum + line.confidence, 0) / lines.length,
        )
      : 0;

    return {
      lines,
      text,
      confidence,
      label: parsePageLabel(text),
    };
  } finally {
    await fsp
      .rm(preparedPath, {
        force: true,
      })
      .catch(() => {});
  }
};

const OCR_PASSES = [
  {
    invert: false,
    threshold: false,
    psm: "6",
  },
  {
    invert: true,
    threshold: true,
    psm: "6",
  },
  {
    invert: false,
    threshold: true,
    psm: "11",
  },
];

const readRegion = async (sourcePath, workDir, region, cfg) => {
  let best = null;
  let successfulPass = false;

  for (const pass of OCR_PASSES) {
    let result;

    try {
      result = await runRegionOcr({
        sourcePath,
        workDir,
        region,
        cfg,
        ...pass,
      });

      successfulPass = true;
    } catch (error) {
      if (error.code === "ENOENT") {
        throw serviceError(
          "Tesseract is unavailable. Check TESSERACT_PATH.",
          503,
        );
      }

      continue;
    }

    if (!result.text) continue;

    if (
      !best ||
      (result.label && !best.label) ||
      (Boolean(result.label) === Boolean(best.label) &&
        result.confidence > best.confidence)
    ) {
      best = result;
    }

    if (result.label && result.confidence >= 60) {
      return result;
    }
  }

  if (!successfulPass) {
    throw serviceError(
      "OCR could not complete. Check the server OCR configuration.",
      503,
    );
  }

  return best;
};

// ======================================================
// MANUALLY SELECTED TEXT REGION
// ======================================================

export const extractSelectedCatalogueText = async (
  sourcePath,
  workDir,
  textRect,
) => {
  const cfg = getLookbookConfig();

  if (cfg.ocrMode === "off") {
    throw serviceError("OCR is disabled in the server configuration.", 409);
  }

  const metadata = await getImageMetadata(sourcePath, cfg);

  const normalizedRect = validateCropRect(textRect);

  const region = getPixelRegion(
    normalizedRect,
    metadata.width,
    metadata.height,
  );

  const result = await readRegion(sourcePath, workDir, region, cfg);

  if (!result?.text) {
    return {
      detected: false,
      requiresReview: true,
      textRect: normalizedRect,
      extractedDetails: null,
      confidence: 0,
      message: "No readable text found. Adjust the text selection.",
    };
  }

  const extractedDetails =
    result.label?.extractedDetails || extractStructuredDetails("", result.text);

  return {
    detected: true,
    requiresReview: true,
    textRect: normalizedRect,
    confidence: result.confidence,
    extractedDetails,

    cleanedText: removePrintedPrice(result.text).slice(0, 4000),

    source: "selected-region-ocr",

    message: extractedDetails.productCode
      ? "Text extracted. Verify all product details."
      : "Text extracted, but product code requires manual entry.",
  };
};

// ======================================================
// AUTOMATIC INFORMATION STRIP DETECTION
// ======================================================

export const detectCatalogueCrop = async (sourcePath, workDir) => {
  const cfg = getLookbookConfig();

  if (cfg.ocrMode === "off") {
    return noDetection("OCR is disabled.");
  }

  const metadata = await getImageMetadata(sourcePath, cfg);

  const width = metadata.width;
  const height = metadata.height;

  const scanTop = Math.floor(height * 0.65);

  const region = {
    left: 0,
    top: scanTop,
    width,
    height: height - scanTop,
  };

  let result;

  try {
    result = await readRegion(sourcePath, workDir, region, cfg);
  } catch (error) {
    return noDetection(error.message);
  }

  if (!result?.text || !result.lines.length) {
    return noDetection(
      "No reliable information strip detected. Use manual text selection.",
      result,
    );
  }

  const lines = result.lines;

  let selectedLines = null;
  let selectedLabel = null;

  for (let i = 0; i < lines.length; i++) {
    for (let length = 1; length <= 6 && i + length <= lines.length; length++) {
      const group = lines.slice(i, i + length);

      const text = group.map((line) => line.text).join("\n");

      const label = parsePageLabel(text);

      if (!label) continue;

      const top = Math.min(...group.map((line) => line.top));

      const bottom = Math.max(...group.map((line) => line.bottom));

      if (bottom - top > height * 0.25) {
        continue;
      }

      const details = label.extractedDetails;

      if (!details.fabric && !details.sizes.length) {
        continue;
      }

      selectedLines = group;
      selectedLabel = label;
      break;
    }

    if (selectedLines) break;
  }

  if (!selectedLines || !selectedLabel) {
    return noDetection(
      "Text found, but garment boundaries could not be determined reliably.",
      result,
    );
  }

  const textTop = Math.min(...selectedLines.map((line) => line.top));

  const textBottom = Math.max(...selectedLines.map((line) => line.bottom));

  const padding = Math.ceil(height * 0.008);

  const cropBottom = Math.max(0, textTop - padding);

  if (cropBottom < height * 0.65 || cropBottom >= height) {
    return noDetection(
      "Automatic crop may remove garment content. Select the garment manually.",
      result,
    );
  }

  const textStart = Math.max(0, textTop - padding);

  const textEnd = Math.min(height, textBottom + padding);

  return {
    detected: true,
    requiresReview: true,

    cropRect: {
      x: 0,
      y: 0,
      width: 1,
      height: cropBottom / height,
    },

    textRect: {
      x: 0,
      y: textStart / height,
      width: 1,
      height: (textEnd - textStart) / height,
    },

    extractedDetails: selectedLabel.extractedDetails,

    confidence: result.confidence,

    source: "automatic-region-ocr",

    message:
      "Information strip detected. Verify garment boundaries and extracted details before approval.",
  };
};
