// FILE: client/src/components/admin/BulkImportPanel.js
"use client";

import { useEffect, useRef, useState } from "react";
import {
  startBulkImport,
  fetchBulkImportJob,
  downloadBulkImportTemplate,
} from "@/lib/api";

const STATUS_STYLE = {
  invalid: "bg-red-50 text-red-700",
  failed: "bg-red-50 text-red-700",
  "will-create": "bg-green-50 text-green-700",
  "will-update": "bg-blue-50 text-blue-700",
  created: "bg-green-50 text-green-700",
  updated: "bg-blue-50 text-blue-700",
};

const STATUS_LABEL = {
  invalid: "Invalid",
  failed: "Failed",
  "will-create": "Will create",
  "will-update": "Will update",
  created: "Created",
  updated: "Updated",
};

const formatBytes = (bytes = 0) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const saveBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
};

const errorText = (error) =>
  error?.response?.data?.message ||
  error?.userMessage ||
  error?.message ||
  "Something went wrong.";

export default function BulkImportPanel({ token, onImported }) {
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState(null);
  const [zip, setZip] = useState(null);
  const [mode, setMode] = useState("upsert");
  const [busy, setBusy] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState("");
  const pollRef = useRef(null);

  useEffect(() => () => clearTimeout(pollRef.current), []);

  const poll = (jobId, isDryRun) => {
    const tick = async () => {
      try {
        const data = await fetchBulkImportJob(token, jobId);
        setJob(data.job);
        if (data.job.status === "queued" || data.job.status === "running") {
          pollRef.current = setTimeout(tick, 1500);
        } else {
          setBusy(false);
          setUploadPercent(null);
          if (data.job.status === "failed")
            setError(data.job.error || "Import failed.");
          if (!isDryRun && data.job.status === "done") onImported?.();
        }
      } catch (err) {
        setBusy(false);
        setError(errorText(err));
      }
    };
    tick();
  };

  const run = async (dryRun) => {
    setError("");
    if (!csv || !zip) {
      setError("Please choose both the CSV file and the images ZIP.");
      return;
    }
    clearTimeout(pollRef.current);
    setBusy(true);
    setJob(null);
    setUploadPercent(0);
    try {
      const data = await startBulkImport(
        token,
        { csv, zip, dryRun, mode },
        (event) => {
          if (event.total)
            setUploadPercent(Math.round((event.loaded / event.total) * 100));
        },
      );
      setUploadPercent(null);
      poll(data.jobId, dryRun);
    } catch (err) {
      setBusy(false);
      setUploadPercent(null);
      setError(errorText(err));
    }
  };

  const downloadTemplate = async () => {
    try {
      saveBlob(
        await downloadBulkImportTemplate(token),
        "sanwariyas-product-import-template.csv",
      );
    } catch (err) {
      setError(errorText(err));
    }
  };

  const isDone = job?.status === "done";
  const summary = job?.summary;
  const canImport = isDone && job.dryRun && summary?.valid > 0 && !busy;
  const percent = job?.progress?.total
    ? Math.round((job.progress.done / job.progress.total) * 100)
    : 0;

  return (
    <section
      aria-label="Bulk product import"
      className="rounded-2xl border border-[#C6A56B]/20 bg-white/70"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
      >
        <span>
          <span className="block font-display text-xl text-[#392A21]">
            Bulk Import — CSV + Images ZIP
          </span>
          <span className="block font-sans text-xs text-[#76543E] mt-0.5">
            Add or update many products at once. Photos (including iPhone HEIC)
            are compressed to WebP and stored on Cloudflare R2.
          </span>
        </span>
        <span aria-hidden="true" className="text-[#76543E]">
          {open ? "−" : "+"}
        </span>
      </button>

      {open && (
        <div className="border-t border-[#C6A56B]/15 px-5 py-5 space-y-5 font-sans text-sm">
          <ol className="list-decimal pl-5 text-[#76543E] space-y-1">
            <li>
              Download the template and fill one row per product.{" "}
              <button
                type="button"
                onClick={downloadTemplate}
                className="text-[#392A21] underline"
              >
                Download CSV template
              </button>
            </li>
            <li>
              Put every photo in one ZIP. In the CSV write the photo file name
              in the <code>image</code> column (and up to 4 more in{" "}
              <code>images</code>, separated by <code>|</code>).
            </li>
            <li>
              Click “Check files” first — nothing is saved. Then click “Import”.
            </li>
          </ol>

          <div className="grid gap-4 md:grid-cols-3">
            <label className="block">
              <span className="block text-xs uppercase tracking-wider text-[#76543E] mb-1">
                CSV file
              </span>
              <input
                type="file"
                accept=".csv,.xlsx"
                disabled={busy}
                onChange={(e) => {
                  setCsv(e.target.files?.[0] || null);
                  setJob(null);
                }}
                className="block w-full text-xs"
              />
            </label>
            <label className="block">
              <span className="block text-xs uppercase tracking-wider text-[#76543E] mb-1">
                Images ZIP
              </span>
              <input
                type="file"
                accept=".zip,application/zip"
                disabled={busy}
                onChange={(e) => {
                  setZip(e.target.files?.[0] || null);
                  setJob(null);
                }}
                className="block w-full text-xs"
              />
            </label>
            <label className="block">
              <span className="block text-xs uppercase tracking-wider text-[#76543E] mb-1">
                If SKU already exists
              </span>
              <select
                value={mode}
                disabled={busy}
                onChange={(e) => setMode(e.target.value)}
                className="w-full border border-[#C6A56B]/30 bg-[#FAF7F0] px-3 py-2 text-sm text-[#392A21]"
              >
                <option value="upsert">
                  Update it (add new, update existing)
                </option>
                <option value="create">
                  Reject it (add new products only)
                </option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => run(true)}
              className="px-5 py-2.5 border border-[#76543E] text-[#392A21] text-xs uppercase tracking-wider disabled:opacity-50"
            >
              1. Check files (no changes)
            </button>
            <button
              type="button"
              disabled={!canImport}
              onClick={() => run(false)}
              className="px-5 py-2.5 bg-[#392A21] text-white text-xs uppercase tracking-wider disabled:opacity-40"
            >
              2. Import{" "}
              {canImport
                ? `${summary.valid} product${summary.valid === 1 ? "" : "s"}`
                : ""}
            </button>
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-600">
              {error}
            </p>
          )}

          {uploadPercent !== null && (
            <p className="text-xs text-[#76543E]">
              Uploading files… {uploadPercent}%
            </p>
          )}

          {job && (job.status === "queued" || job.status === "running") && (
            <div aria-live="polite">
              <div className="h-2 w-full bg-[#76543E]/15 rounded">
                <div
                  className="h-2 rounded bg-[#392A21] transition-all"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <p className="text-xs text-[#76543E] mt-1">
                {job.dryRun ? "Checking" : "Importing"}… {job.progress.done} /{" "}
                {job.progress.total}
              </p>
            </div>
          )}

          {isDone && summary && (
            <div
              aria-live="polite"
              className="rounded-lg bg-[#FAF7F0] border border-[#C6A56B]/20 p-4 text-xs text-[#392A21] space-y-1"
            >
              {job.dryRun ? (
                <p>
                  Checked {summary.total} rows: <b>{summary.valid} ready</b> (
                  {summary.willCreate} new, {summary.willUpdate} updates),{" "}
                  <b>{summary.invalid} with problems</b>.
                  {summary.invalid > 0 &&
                    " Rows with problems are skipped — fix them in the CSV and check again, or import the valid ones."}
                </p>
              ) : (
                <>
                  <p>
                    Done: <b>{summary.created} created</b>,{" "}
                    <b>{summary.updated} updated</b>,{" "}
                    <b>{summary.failed} failed</b>.
                  </p>
                  <p>
                    Photos: {formatBytes(summary.bytesBefore)} →{" "}
                    {formatBytes(summary.bytesAfter)} after WebP compression.
                    {summary.overTarget > 0 &&
                      ` ${summary.overTarget} photo(s) stayed above the 300 KB target.`}
                  </p>
                </>
              )}
            </div>
          )}

          {job?.rows?.length > 0 && (
            <div className="max-h-80 overflow-auto border border-[#C6A56B]/15 rounded-lg">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[#FAF7F0] text-[#76543E] text-left">
                  <tr>
                    <th className="px-3 py-2 w-14">Row</th>
                    <th className="px-3 py-2">SKU</th>
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {job.rows.map((row) => (
                    <tr
                      key={row.row}
                      className="border-t border-[#C6A56B]/10 align-top"
                    >
                      <td className="px-3 py-2">{row.row}</td>
                      <td className="px-3 py-2 font-mono">{row.sku}</td>
                      <td className="px-3 py-2">{row.name}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`px-2 py-0.5 rounded ${STATUS_STYLE[row.status] || ""}`}
                        >
                          {STATUS_LABEL[row.status] || row.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-red-600">{row.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
