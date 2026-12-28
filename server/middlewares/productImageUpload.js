//File:- server/middlewares/productImageUpload.js

import fs from "fs";
import path from "path";
import multer from "multer";
import { optimizeImage } from "../services/imageService.js";
import { randomUUID } from "node:crypto";
import { uploadVerifiedFile, deleteByUrls, publicUrlForKey, isR2Configured, getMissingR2Env } from "../services/r2Service.js";

const TMP_DIR = path.join(process.cwd(), "storage", "product-tmp");
const MAX_MB = Number(process.env.PRODUCT_IMAGE_MAX_MB) || 15;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdir(TMP_DIR, { recursive: true, mode:0o700 }, err => cb(err, TMP_DIR));
  },
  filename: (req, file, cb) =>
    cb(null, `${randomUUID()}.tmp`),
});

const fileFilter = (req, file, cb) => {
  const ok =
    (file.mimetype || "").startsWith("image/") ||
    /\.(heic|heif)$/i.test(file.originalname || "");
  cb(ok ? null : new Error("Only image files are allowed."), ok);
};

const multerFields = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 5 },
}).fields([
  { name: "image", maxCount: 1 },
  { name: "images", maxCount: 4 },
]);

export const uploadProductImages = (req, res, next) =>
  multerFields(req, res, (error) => {
    if (!error) return next();
    const message =
      error.code === "LIMIT_FILE_SIZE"
        ? `Image is too large (max ${MAX_MB} MB).`
        : error.message || "Upload failed.";
    res.status(400).json({ success: false, message });
  });

const removeFile = (p) => {
  try {
    fs.unlinkSync(p);
  } catch {}
};

// Magic-byte check + Sharp (detail-preserving WebP) + R2 upload.
export const processProductImages = async (req, res, next) => {
  const files = req.files ? Object.values(req.files).flat() : [];
  if (!files.length) return next();
  const uploaded = [];
  try {
    if (!isR2Configured()) {
      throw new Error(`Image storage (Cloudflare R2) is not configured: ${getMissingR2Env().join(", ")}`);
    }
    for (const f of files) {
      const buffer = await fs.promises.readFile(f.path);
      const out = await optimizeImage(buffer); // rejects fake / non-image files
      const key = `products/manual/${randomUUID()}/${out.hash}.webp`;
      const url = publicUrlForKey(key);
      try {
        f.publicUrl = (await uploadVerifiedFile(key,out.buffer,"image/webp")).url;
      } catch (error) {
        if (![409,412].includes(error.$metadata?.httpStatusCode) && error.name !== "PreconditionFailed")
          uploaded.push(url);
        throw new Error("Product image upload failed.");
      }
      uploaded.push(f.publicUrl);
    }
  } catch (error) {
    await deleteByUrls(uploaded);
    return res.status(400).json({ success: false, message: error.message || "Image processing failed." });
  } finally {
    files.forEach(f => removeFile(f.path));
  }
  return next();
};
