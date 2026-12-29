// FILE: client/src/components/admin/CombinedImportPanel.js
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  cleanExpiredImportStages,
  commitCombinedImport,
  downloadCombinedImportTemplate,
  isImportJobId,
  previewCombinedImport,
  resumeCombinedImport,
  rollbackCombinedImport,
} from "@/lib/combinedImportApi";
import { useCombinedImportJob } from "@/hooks/useCombinedImportJob";
import {
  ImportPreview,
  ImportProgress,
  summarizeImport,
} from "./CombinedImportReport";

const button =
  "min-h-11 rounded-lg border border-brand-coffee px-4 py-2 text-sm font-medium disabled:opacity-50";
const primary = button + " bg-brand-african text-white";
const link =
  "text-sm font-medium underline underline-offset-4 disabled:opacity-50";
const input =
  "block min-h-11 w-full min-w-0 rounded-lg border border-brand-gold/30 bg-brand-cream px-3 py-2 text-sm";
const text = "text-xs leading-5 text-brand-coffee";

function message(error) {
  if (error.response?.status === 413)
    return "The upload is too large. Choose smaller files.";
  if (error.response?.status === 429)
    return "Too many requests. Please wait and try again.";
  const detail = error.response?.data?.message;
  return typeof detail === "string" && detail
    ? detail
    : "Unable to complete the request. Please try again.";
}

function FileCheck({ token, track }) {
  const [files, setFiles] = useState({ xlsx: null, zip: null });
  const [options, setOptions] = useState({
    mode: "create",
    overwriteStock: false,
    replaceImages: false,
  });
  const [preview, setPreview] = useState(null);
  const [expired, setExpired] = useState(false);
  const [progress, setProgress] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [lookup, setLookup] = useState("");
  const request = useRef(null);
  const summary = useMemo(
    () => preview && summarizeImport(preview.plan),
    [preview],
  );
  const eligible = summary ? summary.create + summary.update : 0;
  const locked = Boolean(busy) || uncertain;

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, preview.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [preview]);

  function reset() {
    setPreview(null);
    setExpired(false);
    setError("");
    setNote("");
  }

  function changeOption(field, value) {
    reset();
    setOptions((previous) =>
      field === "mode" && value === "create"
        ? { mode: "create", overwriteStock: false, replaceImages: false }
        : { ...previous, [field]: value },
    );
  }

  async function run(action) {
    if (request.current) return;
    if (action === "commit" && (!eligible || summary.blocked)) return;
    if (action === "commit" && !uncertain && Date.now() >= preview.expiresAt) {
      setExpired(true);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setBusy(action);
    setError("");
    setNote("");
    try {
      if (action === "check") {
        reset();
        setProgress(0);
        const checked = await previewCombinedImport(
          token,
          files,
          options,
          (event) => {
            if (event.total && !signal.aborted) {
              setProgress(
                Math.min(100, Math.floor((100 * event.loaded) / event.total)),
              );
            }
          },
          signal,
        );
        if (!signal.aborted) setPreview(checked);
      } else if (action === "commit") {
        const id = await commitCombinedImport(token, preview);
        if (!signal.aborted) track(id);
      } else if (action === "download") {
        const blob = await downloadCombinedImportTemplate(token);
        if (signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "combined-import-sample.xlsx";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else if (action === "cleanup") {
        const count = await cleanExpiredImportStages(token);
        setNote(`Expired staging folders removed: ${count}.`);
      }
    } catch (err) {
      if (signal.aborted) return;
      const status = err.response?.status;
      const rejected = err.response?.data?.success === false;
      if (
        action === "commit" &&
        !rejected &&
        (!status || status >= 500 || status === 408)
      ) {
        setUncertain(true);
        setError(
          "The server did not confirm whether the import started. Retry this same request to recover the job safely.",
        );
      } else {
        if (action === "commit") {
          setUncertain(false);
          if ([400, 403, 409].includes(status)) reset();
        }
        setError(message(err));
      }
    } finally {
      request.current = null;
      if (!signal.aborted) {
        setBusy("");
        setProgress(null);
      }
    }
  }

  return (
    <div data-import-running={locked} className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl space-y-1">
          <p>
            Use one row per colour on the Import sheet. Enter product details on
            the first row of each SKU.
          </p>
          <p className={text}>
            Enter the price per piece and stock in complete sets. Use one piece
            per size, for example M1-L1-XL1-XXL1. Set IDs are assigned
            automatically.
          </p>
          <p className={text}>
            List up to 8 file names per colour separated by | in display order.
            Include a ZIP when you list images. Each new product needs at least
            one photo.
          </p>
        </div>
        <button
          type="button"
          className={link}
          disabled={locked}
          onClick={() => run("download")}
        >
          {busy === "download" ? "Downloading…" : "Download example Excel"}
        </button>
      </div>

      <fieldset disabled={locked} className="min-w-0 space-y-4">
        <legend className="sr-only">Files and import settings</legend>
        <div className="grid gap-4 md:grid-cols-3">
          {["xlsx", "zip"].map((type) => (
            <label key={type} className="min-w-0 space-y-1">
              <span className="block font-medium">
                {type === "xlsx" ? "Excel file" : "Images ZIP"}
              </span>
              <input
                type="file"
                accept={`.${type}`}
                className={input}
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  reset();
                  setFiles((previous) => ({ ...previous, [type]: file }));
                }}
              />
            </label>
          ))}
          <label className="min-w-0 space-y-1">
            <span className="block font-medium">Import mode</span>
            <select
              className={input}
              value={options.mode}
              onChange={(e) => changeOption("mode", e.target.value)}
            >
              <option value="create">New products only</option>
              <option value="update">Add new and update existing</option>
            </select>
          </label>
        </div>
        <p className={text}>
          {options.mode === "create"
            ? "Existing SKUs will be rejected. Choose update mode to change existing products."
            : "Supplied product details and prices will update. Blank cells and omitted colours keep their saved values."}
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          {[
            [
              "overwriteStock",
              "Overwrite existing stock",
              "Only the listed colour and set quantities change. This setting leaves photos alone.",
            ],
            [
              "replaceImages",
              "Replace existing colour images",
              "Only colours with listed photos get new galleries. This setting leaves stock alone.",
            ],
          ].map(([field, label, hint]) => (
            <label
              key={field}
              className="flex items-start gap-3 rounded-xl border border-brand-gold/30 p-3"
            >
              <input
                type="checkbox"
                aria-label={label}
                checked={options[field]}
                disabled={options.mode !== "update"}
                className="mt-1 h-4 w-4 shrink-0 accent-brand-coffee"
                onChange={(e) => changeOption(field, e.target.checked)}
              />
              <span>
                <strong className="block">{label}</strong>
                <span className={text}>{hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <button
        type="button"
        disabled={locked || !files.xlsx}
        className={button}
        onClick={() => run("check")}
      >
        {busy === "check" ? "Checking files…" : "1. Check files (no changes)"}
      </button>
      {progress !== null && (
        <p role="status" className={text}>
          {progress < 100
            ? `Uploading files… ${progress}%`
            : "Upload complete. Checking products and photos…"}
        </p>
      )}
      {preview && <ImportPreview plan={preview.plan} summary={summary} />}
      {preview && (
        <div className="space-y-2">
          {expired && !uncertain ? (
            <p role="alert">Preview expired. Check the files again.</p>
          ) : (
            <p className={text}>
              {eligible
                ? `Eligible for import: ${eligible} product${eligible === 1 ? "" : "s"}.`
                : "No eligible changes."}{" "}
              Checked files expire at{" "}
              {new Date(preview.expiresAt).toLocaleTimeString()}.
            </p>
          )}
          <button
            type="button"
            className={primary}
            disabled={
              Boolean(busy) ||
              !eligible ||
              summary.blocked ||
              (expired && !uncertain)
            }
            onClick={() => run("commit")}
          >
            {busy === "commit"
              ? "Starting import…"
              : uncertain
                ? "Retry same import request"
                : `2. Import ${eligible} product${eligible === 1 ? "" : "s"}`}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="break-words text-sm text-red-700">
          {error}
        </p>
      )}
      {note && <p role="status">{note}</p>}
      <details className="border-t border-brand-gold/20 pt-3">
        <summary className="cursor-pointer font-medium">
          Find a job or clear expired files
        </summary>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="text"
            className={input + " sm:max-w-sm"}
            placeholder="Paste a job ID"
            aria-label="Import job ID"
            value={lookup}
            disabled={locked}
            onChange={(e) => setLookup(e.target.value.trim())}
          />
          <button
            type="button"
            className={button}
            disabled={locked || !isImportJobId(lookup)}
            onClick={() => track(lookup)}
          >
            View job
          </button>
        </div>
        <p className={text + " mt-4"}>
          Remove expired temporary files only. Active previews and product
          images are kept.
        </p>
        <button
          type="button"
          className={link}
          disabled={locked}
          onClick={() => run("cleanup")}
        >
          {busy === "cleanup" ? "Checking…" : "Clear expired files"}
        </button>
      </details>
    </div>
  );
}

function JobView({ token, tracker, onDismiss }) {
  const { jobId, job, notice, paused, track, finished } = tracker;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const canUndo =
    finished &&
    job.direction === "import" &&
    job.counts.completed > 0 &&
    !job.counts.review;

  async function act(undo) {
    if (lock.current) return;
    if (
      undo &&
      !window.confirm(
        "Roll back this import? Unchanged new products may be removed. Later activity will be checked and conflicts reported.",
      )
    )
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const action = undo ? rollbackCombinedImport : resumeCombinedImport;
      await action(token, jobId);
    } catch (err) {
      setError(message(err));
    } finally {
      lock.current = false;
      setBusy(false);
      track(jobId);
    }
  }

  return (
    <div data-import-running={busy || (!finished && !paused && job?.status!=="interrupted")} className="min-w-0 space-y-4">
      <div className={text}>
        <p>Save this job ID to check progress or return to it later.</p>
        <code className="select-all break-all">{jobId}</code>
      </div>
      {job ? (
        <ImportProgress job={job} />
      ) : (
        !paused && <p role="status">Checking job status…</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {paused && (
          <button type="button" className={button} onClick={() => track(jobId)}>
            Check status
          </button>
        )}
        {!paused && job?.status === "interrupted" && (
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => act(false)}
          >
            Resume {job.direction === "rollback" ? "rollback" : "import"}
          </button>
        )}
        {!paused && canUndo && (
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => act(true)}
          >
            Roll back import
          </button>
        )}
        {(finished || paused || job?.status === "interrupted") && (
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => {
              if (
                finished ||
                window.confirm(
                  "Save the job ID first. Leaving this view will not cancel a server job. Continue?",
                )
              )
                onDismiss();
            }}
          >
            {finished ? "New import" : "Leave job view"}
          </button>
        )}
      </div>
    </div>
  );
}

export default function CombinedImportPanel({ token, onImported }) {
  const tracker = useCombinedImportJob(token, onImported);
  const [expanded, setExpanded] = useState(null);
  const open = expanded ?? true;
  return (
    <section
      aria-label="Combined import"
      className="min-w-0 rounded-2xl border border-brand-gold/20 bg-white/70"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls="combined-import-body"
        onClick={() => setExpanded(!open)}
        className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
      >
        <span>
          <span className="block font-display text-xl text-brand-african">
            Combined Import
          </span>
          <span className="mt-0.5 block font-sans text-xs text-brand-coffee">
            Products, colour stock and images · Excel + ZIP
            {tracker.job?.status === "running" && " · Job in progress"}
          </span>
        </span>
        <span aria-hidden="true" className="text-brand-coffee">
          {open ? "−" : "+"}
        </span>
      </button>
      <div
        id="combined-import-body"
        hidden={!open}
        className="min-w-0 border-t border-brand-gold/15 p-4 font-sans text-sm leading-6 text-brand-african sm:p-5"
      >
        {tracker.jobId ? (
          <JobView
            token={token}
            tracker={tracker}
            onDismiss={() => {
              setExpanded(true);
              tracker.dismiss();
            }}
          />
        ) : (
          <FileCheck token={token} track={tracker.track} />
        )}
      </div>
    </section>
  );
}
