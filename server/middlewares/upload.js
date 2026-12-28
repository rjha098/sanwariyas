// server/middlewares/upload.js

import multer from "multer";
import { fileTypeFromBuffer } from "file-type";

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const MIME_TO_EXT = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  // First-pass header check (cheap reject for obviously wrong types)
  if (ALLOWED_MIME.has(file.mimetype)) cb(null, true);
  else cb(new Error("Only JPEG, PNG, WEBP or GIF images are allowed!"), false);
};

export const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 2 * 1024 * 1024 },
});

export const uploadLookbook = upload;

export const verifyUploadedImages = async (req, res, next) => {
  const files = req.files ? Object.values(req.files).flat() : req.file ? [req.file] : [];
  for (const file of files) {
    const type = await fileTypeFromBuffer(file.buffer).catch(() => null);
    if (!type || !ALLOWED_MIME.has(type.mime) || type.mime !== file.mimetype)
      return res.status(400).json({success:false, message:"Uploaded file is not a valid image."});
    file.extension = MIME_TO_EXT[type.mime];
  }
  return next();
};
