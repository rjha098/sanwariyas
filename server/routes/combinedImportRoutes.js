// FILE: server/routes/combinedImportRoutes.js
import express from "express";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireAdmin } from "../utils/authUtils.js";
import { combinedUpload } from "../middlewares/combinedUpload.js";
import { combinedImportService } from "../services/combinedImportService.js";
import {
  combinedImportController,
  identifyImporter,
  importError,
} from "../controllers/combinedImportController.js";

export function createCombinedImportRouter({
  root = join(tmpdir(), "sanwariyas-combined"),
  service = combinedImportService({ root }),
} = {}) {
  const router = express.Router();
  const handlers = combinedImportController(service);
  const admin = [requireAdmin, identifyImporter];

  router.post("/", ...admin, combinedUpload(root, handlers.preview));
  router.post("/commit", ...admin, handlers.commit);
  router.get("/jobs/:jobId", ...admin, handlers.status);
  router.post("/jobs/:jobId/resume", ...admin, handlers.resume);
  router.post("/jobs/:jobId/rollback", ...admin, handlers.rollback);
  router.get("/template", ...admin, handlers.template);
  router.post("/cleanup", ...admin, handlers.cleanup);
  router.use(importError);
  return router;
}

export default createCombinedImportRouter();
