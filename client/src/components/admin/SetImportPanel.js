// FILE: client/src/components/admin/SetImportPanel.js
"use client";

import { useCallback, useEffect, useState } from "react";
import {
  commitSetImport,
  downloadSetImportTemplate,
  fetchSetImports,
  previewSetImport,
  rollbackSetImport,
} from "@/lib/api";
import "./colour-inventory.css";

const errorText = (error) =>
  error?.response?.data?.message || error?.userMessage || error?.message || "Something went wrong.";

const ACTION_LABEL = {
  create: "New",
  update: "Changes stock",
  change: "Changes composition",
  unchanged: "No change",
};

export default function SetImportPanel({ token, onImported }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [overwrite, setOverwrite] = useState(false);
  const [message, setMessage] = useState(null);
  const [batches, setBatches] = useState([]);

  const loadBatches = useCallback(async () => {
    try {
      const res = await fetchSetImports(token);
      setBatches(res.batches || []);
    } catch {
      setBatches([]);
    }
  }, [token]);

  useEffect(() => {
    const timer=setTimeout(()=>loadBatches(),0);
    return ()=>clearTimeout(timer);
  }, [loadBatches]);

  const downloadTemplate = async () => {
    try {
      const blob = await downloadSetImportTemplate(token);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "sanwariyas-set-colour-stock-template.xlsx";
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    }
  };

  const runPreview = async () => {
    if (!file) return;
    setBusy(true);
    setMessage(null);
    setPreview(null);
    setOverwrite(false);
    try {
      setPreview(await previewSetImport(token, file));
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (!preview?.canCommit) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await commitSetImport(token, { previewId: preview.previewId, overwriteExisting: overwrite });
      const s = res.summary || {};
      setMessage({
        text: res.batchId
          ? `Import complete: ${s.applied || 0} colour stock value(s) saved${s.skippedExisting ? `, ${s.skippedExisting} existing value(s) kept unchanged` : ""}.`
          : res.message || "Nothing needed to change.",
        isError: false,
      });
      setPreview(null);
      setFile(null);
      await loadBatches();
      onImported?.();
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const rollback = async (batch) => {
    if (!window.confirm("Roll back this import? Stock sold after the import is kept.")) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await rollbackSetImport(token, batch._id);
      setMessage({ text: `Import rolled back.${res.warnings?.length ? ` ${res.warnings.join(" ")}` : ""}`, isError: false });
      await loadBatches();
      onImported?.();
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const s = preview?.summary;

  return (
    <div className="ci-import">
      <div className="ci-import__head">
        <div>
          <h4>Import set composition &amp; colour stock</h4>
          <p>
            Excel file with two sheets: <strong>Set Composition</strong> and <strong>Colour Stock</strong>. Nothing is saved until you review the preview and confirm.
          </p>
        </div>
        <button type="button" className="ci-btn ci-btn--ghost" onClick={downloadTemplate}>
          Download template
        </button>
      </div>

      <div className="ci-import__pick">
        <input
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            setFile(e.target.files?.[0] || null);
            setPreview(null);
            setMessage(null);
          }}
          aria-label="Choose Excel file"
        />
        <button type="button" className="ci-btn ci-btn--primary" disabled={!file || busy} onClick={runPreview}>
          {busy && !preview ? "Checking…" : "Preview import"}
        </button>
      </div>

      {message && (
        <p className={`ci-msg ${message.isError ? "is-error" : "is-ok"}`} role="status">
          {message.text}
        </p>
      )}

      {preview && (
        <div className="ci-preview">
          {preview.alreadyImportedAt && (
            <p className="ci-msg is-warn">
              This exact file was already imported on {new Date(preview.alreadyImportedAt).toLocaleString("en-IN")}.
            </p>
          )}
          <div className="ci-pills">
            <span className="ci-pill">{s.products} product(s)</span>
            <span className="ci-pill">{s.setsCreated} new set(s)</span>
            <span className="ci-pill">{s.coloursCreated} new colour(s)</span>
            <span className="ci-pill">{s.coloursUpdated} stock change(s)</span>
            <span className="ci-pill">{s.coloursUnchanged} unchanged</span>
            <span className={`ci-pill ${s.errors ? "ci-pill--bad" : "ci-pill--good"}`}>{s.errors} error(s)</span>
          </div>

          {preview.errors.length > 0 && (
            <div className="ci-tablewrap">
              <table className="ci-table">
                <caption>Problems to fix (nothing was imported)</caption>
                <thead>
                  <tr>
                    <th>Sheet</th>
                    <th>Row</th>
                    <th>SKU</th>
                    <th>Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.errors.map((e, i) => (
                    <tr key={i}>
                      <td data-label="Sheet">{e.sheet || "File"}</td>
                      <td data-label="Row">{e.row}</td>
                      <td data-label="SKU">{e.sku}</td>
                      <td data-label="Problem">{e.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {preview.rows.length > 0 && (
            <div className="ci-tablewrap">
              <table className="ci-table">
                <caption>What will happen</caption>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Set</th>
                    <th>Colour</th>
                    <th>Detail</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r, i) => (
                    <tr key={i}>
                      <td data-label="SKU">{r.sku}</td>
                      <td data-label="Set">{r.setId}</td>
                      <td data-label="Colour">{r.colour || "Size composition"}</td>
                      <td data-label="Detail">{r.detail}</td>
                      <td data-label="Result">
                        <span className={`ci-badge ci-badge--${r.action}`}>{ACTION_LABEL[r.action]}</span>
                        {r.note && <small className="ci-note">{r.note}</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.rowsTruncated && <p className="ci-note">Only the first 3000 rows are shown.</p>}
            </div>
          )}

          {s.conflicts > 0 && (
            <label className="ci-check">
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              <span>
                Overwrite existing values ({s.conflicts} item(s) above are marked &ldquo;Changes&rdquo;). Leave unticked to keep current stock and composition.
              </span>
            </label>
          )}

          <button type="button" className="ci-btn ci-btn--primary" disabled={!preview.canCommit || busy} onClick={runCommit}>
            {busy ? "Importing…" : "Confirm import"}
          </button>
          {!preview.canCommit && <p className="ci-note">Fix the problems and upload the file again.</p>}
        </div>
      )}

      {batches.length > 0 && (
        <div className="ci-tablewrap">
          <table className="ci-table">
            <caption>Recent imports</caption>
            <thead>
              <tr>
                <th>When</th>
                <th>File</th>
                <th>By</th>
                <th>Changes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b._id}>
                  <td data-label="When">{new Date(b.createdAt).toLocaleString("en-IN")}</td>
                  <td data-label="File">{b.fileName || "—"}</td>
                  <td data-label="By">{b.actor}</td>
                  <td data-label="Changes">{b.summary?.applied ?? 0}</td>
                  <td data-label="">
                    {b.rolledBackAt ? (
                      <span className="ci-badge ci-badge--unchanged">Rolled back</span>
                    ) : (
                      <button type="button" className="ci-btn ci-btn--ghost" disabled={busy} onClick={() => rollback(b)}>
                        Roll back
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}