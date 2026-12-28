// FILE: server/middlewares/combinedUpload.js

import multer from "multer";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  checkSpace,
  ImportError,
  randomId,
  settings,
  withUploadDirectory,
} from "../services/combinedImportStage.js";

const busy = new Set();
const tooLarge = () => new multer.MulterError("LIMIT_FILE_SIZE");

// Stream to private disk with a different hard limit for each field.
function receiver(dir, config, signal) {
  const limits = { xlsx: config.workbook, zip: config.zip.bytes };
  const storage = {
    _handleFile(req, file, done) {
      const path = join(dir, randomId() + "." + file.fieldname);
      const limit = limits[file.fieldname];
      let size = 0;
      const header = Buffer.alloc(4);
      const checked = new Transform({
        transform(chunk, encoding, callback) {
          if (size < 4) chunk.copy(header, size, 0, 4 - size);
          size += chunk.length;
          if (size > limit) return callback(tooLarge());
          if (size >= 4 && header.readUInt32LE(0) !== 0x04034b50) {
            return callback(
              new ImportError("Invalid Excel workbook or images ZIP."),
            );
          }
          callback(null, chunk);
        },
        flush(callback) {
          callback(
            size < 4 ? new ImportError("Empty or incomplete file.") : null,
          );
        },
      });
      const out = createWriteStream(path, { flags: "wx", mode: 0o600 });
      pipeline(file.stream, checked, out, { signal }).then(
        () => done(null, { path, size }),
        done,
      );
    },
    _removeFile(req, file, done) {
      rm(file.path, { force: true }).then(() => done(null), done);
    },
  };

  return multer({
    storage,
    preservePath: true,
    limits: {
      files: 2,
      fields: 4,
      parts: 7,
      fieldNameSize: 32,
      fieldSize: 32,
      fieldNestingDepth: 0,
      fileSize: Math.max(limits.xlsx, limits.zip) + 1,
    },
    fileFilter(req, file, done) {
      const name = file.originalname;
      const suffix = "." + file.fieldname;
      if (
        !name ||
        name.length > 255 ||
        /[\\/:*\x00-\x1f\x7f]/.test(name) ||
        name.length <= suffix.length ||
        !name.toLowerCase().endsWith(suffix)
      ) {
        return done(
          new ImportError(
            "Use an .xlsx workbook and an optional .zip image archive.",
          ),
        );
      }
      done(null, true);
    },
  }).fields([
    { name: "xlsx", maxCount: 1 },
    { name: "zip", maxCount: 1 },
  ]);
}

export function combinedUpload(root, preview) {
  return async (req, res, next) => {
    if (!req.is("multipart/form-data")) {
      return res
        .status(415)
        .json({ success: false, message: "Use multipart form data." });
    }
    if (busy.has(root)) {
      return res
        .status(409)
        .json({ success: false, message: "Another file check is running." });
    }
    busy.add(root);
    const cancel = new AbortController();
    const abort = () => cancel.abort();
    req.once("aborted", abort);
    try {
      const config = settings(process.env);
      const max = config.workbook + config.zip.bytes + 128 * 1024;
      const size = Number(req.headers["content-length"] ?? max);
      if (!Number.isSafeInteger(size) || size < 0 || size > max)
        throw tooLarge();
      await withUploadDirectory(root, async (dir) => {
        await checkSpace(dir, config.reserve + size);
        if (req.aborted || cancel.signal.aborted) return;
        const upload = receiver(dir, config, cancel.signal);
        await new Promise((resolve, reject) => {
          upload(req, res, (error) => (error ? reject(error) : resolve()));
        });
        if (req.aborted || res.destroyed) return;
        const xlsx = req.files?.xlsx?.[0]?.path;
        const zip = req.files?.zip?.[0]?.path;
        if (!xlsx) throw new ImportError("An .xlsx workbook is required.");
        res.locals.importFiles = { xlsx, zip };
        await preview(req, res, next);
      });
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      if (error.code === "LIMIT_FILE_SIZE") {
        return res
          .status(413)
          .json({
            success: false,
            message: `Upload limits are ${settings(process.env).workbook/1048576} MB per workbook and ${settings(process.env).zip.bytes/1048576} MB per ZIP.`,
          });
      }
      if (error.code === "ENOSPC")
        return next(new ImportError("Insufficient temporary disk space."));
      if (error instanceof ImportError) return next(error);
      if (
        error instanceof multer.MulterError ||
        /multipart|boundary|unexpected end|malformed part/i.test(error.message)
      ) {
        return next(new ImportError("Invalid or incomplete multipart upload."));
      }
      next(
        new ImportError(
          "Import unavailable. Check temporary storage and upload limits.",
        ),
      );
    } finally {
      req.off("aborted", abort);
      busy.delete(root);
    }
  };
}
