// FILE: server/controllers/combinedImportController.js

import { readFile } from "node:fs/promises";
import { ImportError, validId } from "../services/combinedImportStage.js";

const sample = new URL(
  "../tests/fixtures/combined-import-sample.xlsx",
  import.meta.url,
);
const flags = ["mode", "overwriteStock", "replaceImages"];

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

// Run after requireAdmin and before any file handling.
export function identifyImporter(req, res, next) {
  res.set("Cache-Control", "private, no-store");
  const { role, id, email } = req.authUser ?? {};
  let actor;
  if (typeof id === "string" && id.trim()) actor = "id:" + id.trim();
  else if (
    id == null &&
    typeof email === "string" &&
    /^[^\s@]+@[^\s@]+$/.test(email)
  ) {
    actor = email.toLowerCase();
  }
  if (role !== "admin" || !actor || actor.length > 256) {
    return fail(res, 403, "Verified administrator identity required.");
  }
  res.locals.importActor = actor;
  next();
}

function check(ok, message = "Invalid import request.") {
  if (!ok) throw new ImportError(message);
}

function fields(input, allowed) {
  check(input && typeof input === "object" && !Array.isArray(input));
  check(Object.keys(input).every((key) => allowed.includes(key)));
  return input;
}

function options(body, multipart) {
  const mode = body.mode === undefined ? "create" : body.mode;
  check(mode === "create" || mode === "update", "Invalid import mode.");
  function flag(value) {
    if (value === undefined) return false;
    if (multipart && (value === "true" || value === "false"))
      return value === "true";
    check(
      !multipart && typeof value === "boolean",
      "Invalid overwrite setting.",
    );
    return value;
  }
  return {
    mode,
    overwriteStock: flag(body.overwriteStock),
    replaceImages: flag(body.replaceImages),
  };
}

function emptyAction(req) {
  if (
    req.headers["transfer-encoding"] ||
    Number(req.headers["content-length"]) > 0
  ) {
    check(req.is("application/json"));
  }
  fields(req.body ?? {}, []);
}

export function combinedImportController(service) {
  function action(handler, queryKeys = []) {
    return async (req, res, next) => {
      try {
        fields(req.query, queryKeys);
        if (req.params.jobId !== undefined)
          check(validId(req.params.jobId), "Job unavailable.");
        await handler(req, res, res.locals.importActor);
      } catch (error) {
        next(error);
      }
    };
  }

  const jobAction = (method) =>
    action(async (req, res, actor) => {
      emptyAction(req);
      const { jobId } = await service[method](actor, req.params.jobId);
      res.status(202).json({ success: true, jobId });
    });

  return {
    preview: action(async (req, res, actor) => {
      const body = fields(req.body, ["dryRun", ...flags]);
      check(
        body.dryRun === undefined || body.dryRun === "true",
        "Check files before committing.",
      );
      const input = options(body, true);
      const result = await service.preview(
        actor,
        res.locals.importFiles,
        input,
      );
      res.json({ success: true, dryRun: true, ...result });
    }),

    commit: action(async (req, res, actor) => {
      check(req.is("application/json"), "Send the preview token as JSON.");
      const body = fields(req.body, ["previewToken", ...flags]);
      check(
        typeof body.previewToken === "string" &&
          /^[a-f0-9]{128}$/.test(body.previewToken),
        "Invalid preview.",
      );
      const { jobId } = await service.commit(
        actor,
        body.previewToken,
        options(body, false),
      );
      res.status(202).json({ success: true, jobId });
    }),

    status: action(
      async (req, res, actor) => {
        const { details } = req.query;
        check(
          details === undefined || details === "true" || details === "false",
        );
        const job = await service.status(
          actor,
          req.params.jobId,
          details === "true",
        );
        res.json({ success: true, job });
      },
      ["details"],
    ),

    resume: jobAction("resume"),
    rollback: jobAction("rollback"),

    cleanup: action(async (req, res, actor) => {
      emptyAction(req);
      const { stages } = await service.cleanup(actor, false);
      res.json({ success: true, stages });
    }),

    template: action(async (req, res) => {
      const bytes = await readFile(sample).catch(() => null);
      if (!bytes) return fail(res, 503, "The example workbook is unavailable.");
      res.attachment("combined-import-sample.xlsx").send(bytes);
    }),
  };
}

export function importError(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (!(error instanceof ImportError))
    return fail(res, 500, "Unable to process this import.");
  const message = error.message;
  if (message === "Job unavailable.") return fail(res, 404, message);
  if (message === "Preview owner or settings do not match.")
    return fail(res, 403, message);
  if (
    /^Another |^This job |^Job (is|status)|^Preview expired|^Files changed/.test(
      message,
    )
  ) {
    return fail(res, 409, message);
  }
  if (
    /^(Database |Import unavailable|R2 |Insufficient |Invalid COMBINED_|Missing unique |Confirm a writable |Private staging |Unable to verify Windows)/.test(
      message,
    )
  ) {
    return fail(res, 503, message);
  }
  return fail(res, 400, message);
}
