// FILE: server/services/imageService.js
// Decode (incl. iPhone HEIC/HEIF) → auto-rotate → resize → compress to WebP.

import sharp from "sharp";
import crypto from "crypto";
import { fileTypeFromBuffer } from "file-type";

export const TARGET_BYTES = 300 * 1024; // a target, not a guarantee
const DIMENSIONS = [1600, 1400, 1200, 1000, 800];
const QUALITIES = [82, 74, 66, 58, 50];

const HEIC_MIMES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);
const SHARP_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/tiff",
]);

export const ALLOWED_IMAGE_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "avif",
  "tif",
  "tiff",
  "heic",
  "heif",
];

let heicConvertFn = null;
const decodeHeic = async (buffer) => {
  if (!heicConvertFn) {
    // Loaded lazily so the server still boots if the package is not installed.
    const mod = await import("heic-convert");
    heicConvertFn = mod.default || mod;
  }
  const out = await heicConvertFn({ buffer, format: "JPEG", quality: 0.92 });
  return Buffer.from(out);
};

sharp.cache(false);
sharp.concurrency(Number(process.env.SHARP_CONCURRENCY) || 2);
const IMAGE_TIME_BUDGET_MS = Number(process.env.IMAGE_TIME_BUDGET_MS) || 20000;

const finish = (best, originalBytes, overTarget) => ({
  buffer: best.buffer,
  width: best.width,
  height: best.height,
  bytes: best.buffer.length,
  originalBytes,
  overTarget,
  hash: crypto
    .createHash("sha1")
    .update(best.buffer)
    .digest("hex")
    .slice(0, 12),
});

export const optimizeImage = async (inputBuffer) => {
  const type = await fileTypeFromBuffer(inputBuffer);
  if (!type) throw new Error("Unrecognised file — not a valid image.");

  let source = inputBuffer;
  if (HEIC_MIMES.has(type.mime)) {
    try {
      source = await decodeHeic(inputBuffer);
    } catch (error) {
      throw new Error(`HEIC photo could not be decoded (${error.message}).`);
    }
  } else if (!SHARP_MIMES.has(type.mime)) {
    throw new Error(`Unsupported image type: ${type.mime}`);
  }

  // failOn "error" + a pixel cap protects the server from decompression bombs.
  const base = sharp(source, {
    failOn: "error",
    limitInputPixels: 100_000_000,
  }).rotate();

  let best = null;
  const deadline = Date.now() + IMAGE_TIME_BUDGET_MS;
  for (const size of DIMENSIONS) {
    for (const quality of QUALITIES) {
      const { data, info } = await base
        .clone()
        .resize({
          width: size,
          height: size,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality, effort: 4 })
        .toBuffer({ resolveWithObject: true });

      if (!best || data.length < best.buffer.length) {
        best = { buffer: data, width: info.width, height: info.height };
      }
      if (data.length <= TARGET_BYTES) {
        return finish(best, inputBuffer.length, false);
      }
      // time-box: keep the smallest result so far, flag it, move on
      if (Date.now() > deadline) return finish(best, inputBuffer.length, true);
      await new Promise((r) => setImmediate(r)); // let API requests through
    }
  }
  return finish(best, inputBuffer.length, true);
};
