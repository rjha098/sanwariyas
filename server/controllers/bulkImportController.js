// FILE: server/controllers/bulkImportController.js

import fs from "fs/promises";
import { startImportJob, getJob } from "../services/bulkImportService.js";
import { buildTemplateCsv } from "../utils/bulkImportRules.js";
import { MAX_CSV_MB } from "../middlewares/bulkUpload.js";

const cleanup = async (files) => {
  for (const file of files) {
    try {
      if (file?.path) await fs.unlink(file.path);
    } catch {}
  }
};

// POST /api/products/bulk-import   (multipart: csv, zip, dryRun, mode)
export const startBulkImport = async (req, res) => {
  const csv = req.files?.csv?.[0];
  const zip = req.files?.zip?.[0];
  try {
    if (!csv || !zip) {
      await cleanup([csv, zip]);
      return res
        .status(400)
        .json({ success: false, message: "Please upload both a CSV file and a ZIP file of images." });
    }
    if (csv.size > MAX_CSV_MB * 1024 * 1024) {
      await cleanup([csv, zip]);
      return res.status(400).json({ success: false, message: `CSV is larger than ${MAX_CSV_MB} MB.` });
    }

    const dryRun = String(req.body?.dryRun ?? "true") !== "false";
    const mode = req.body?.mode === "create" ? "create" : "upsert";
    const jobId = await startImportJob({
      csvPath: csv.path,
      zipPath: zip.path,
      mode,
      dryRun,
      actor: req.authUser?.email || req.authUser?.id || "admin",
    });
    return res.status(202).json({ success: true, jobId, dryRun });
  } catch (error) {
    return res
      .status(error.statusCode || 500)
      .json({ success: false, message: error.message });
  }
};

// GET /api/products/bulk-import/jobs/:jobId
export const getBulkImportJob = (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job)
    return res
      .status(404)
      .json({ success: false, message: "Import job not found (it may have expired or the server restarted)." });
  return res.json({ success: true, job });
};

// GET /api/products/bulk-import/template
export const downloadTemplate = (req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="sanwariyas-product-import-template.csv"');
  res.send(`\uFEFF${buildTemplateCsv()}`);
};