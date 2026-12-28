// FILE: server/middlewares/bulkUpload.js
// Accepts one CSV and one ZIP for bulk product import. Files go to a temp
// folder and are deleted by the import service when the job ends.

import fs from "fs";
import path from "path";
import multer from "multer";

const TMP_DIR = path.join(process.cwd(), "storage", "bulk-tmp");
const configured = Number(process.env.BULK_IMPORT_MAX_ZIP_MB);
export const MAX_ZIP_MB = Number.isSafeInteger(configured * 1024 * 1024) && configured > 0
  ? configured : 500;
export const MAX_CSV_MB = 5;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdir(TMP_DIR, { recursive: true }, (error) => cb(error, TMP_DIR));
  },
  filename: (req, file, cb) => {
      const isXlsx = /\.xlsx$/i.test(file.originalname || "");
    const ext = file.fieldname === "zip" ? ".zip" : isXlsx ? ".xlsx" : ".csv";
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  const name = (file.originalname || "").toLowerCase();
  if (file.fieldname === "csv" && (name.endsWith(".csv") || name.endsWith(".xlsx")))
    return cb(null, true);
  if (file.fieldname === "zip" && name.endsWith(".zip")) return cb(null, true);
  cb(new Error("Upload one .csv file and one .zip file."), false);
};

export const bulkUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_ZIP_MB * 1024 * 1024, files: 2, fields: 12, fieldSize: 16384 },
}).fields([
  { name: "csv", maxCount: 1 },
  { name: "zip", maxCount: 1 },
]);

// Wraps multer so its errors come back as clean JSON instead of a 500 page.
export const handleBulkUpload = (req, res, next) => {
  bulkUpload(req, res, (error) => {
    if (!error) return next();
    const message =
      error.code === "LIMIT_FILE_SIZE"
        ? `Upload limits are ${Math.min(MAX_CSV_MB,MAX_ZIP_MB)} MB per CSV and ${MAX_ZIP_MB} MB per ZIP.`
        : "Upload one valid product spreadsheet and one ZIP file.";
    return res.status(400).json({ success: false, message });
  });
};