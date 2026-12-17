// File  Server/services/lookbookCropService.js 

import sharp from "sharp";
import { getLookbookConfig } from "../utils/lookbookConfig.js";

const invalidCrop = (message) => {
  const error = new Error(message);
  error.status = 400;
  return error;
};

export const validateCropRect = (rect) => {
  if (!rect || typeof rect !== "object") {
    throw invalidCrop("Crop coordinates are required.");
  }

  const { x, y, width, height } = rect;

  const values = [x, y, width, height];

  if (
    !values.every(
      (value) =>
        typeof value === "number" &&
        Number.isFinite(value),
    )
  ) {
    throw invalidCrop("Invalid crop coordinates.");
  }

  if (
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.0000001 ||
    y + height > 1.0000001
  ) {
    throw invalidCrop(
      "Crop selection is outside the image.",
    );
  }

  return { x, y, width, height };
};

export const cropImage = async (
  sourcePath,
  destinationPath,
  rect,
) => {
  const crop = validateCropRect(rect);
  const cfg = getLookbookConfig();

  const image = sharp(sourcePath, {
    limitInputPixels: cfg.maxInputPixels,
  });

  const metadata = await image.metadata();

  const imageWidth = metadata.width;
  const imageHeight = metadata.height;

  if (!imageWidth || !imageHeight) {
    throw invalidCrop("Invalid source image.");
  }

  const left = Math.floor(crop.x * imageWidth);
  const top = Math.floor(crop.y * imageHeight);

  const right = Math.min(
    imageWidth,
    Math.ceil((crop.x + crop.width) * imageWidth),
  );

  const bottom = Math.min(
    imageHeight,
    Math.ceil((crop.y + crop.height) * imageHeight),
  );

  const width = right - left;
  const height = bottom - top;

  if (width < 16 || height < 16) {
    throw invalidCrop("Crop selection is too small.");
  }

  await image
    .extract({
      left,
      top,
      width,
      height,
    })
    .webp({
      quality: cfg.webpQuality,
      effort: 4,
    })
    .toFile(destinationPath);

  return {
    width,
    height,
    cropRect: crop,
  };
};