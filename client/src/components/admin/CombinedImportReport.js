// FILE: client/src/components/admin/CombinedImportReport.js
"use client";

import { useMemo, useState } from "react";

const pageSize = 25;
const labels = {
  invalid: "Invalid row",
  "rejected-SKU-group": "SKU rejected",
  "skipped-conflict": "Conflict",
  "will-create": "Will create",
  "will-update": "Will update",
  unchanged: "Unchanged",
  completed: "Completed",
  skipped: "Skipped",
  failed: "Failed",
  review: "Needs review",
  pending: "Pending",
  prepared: "Prepared",
  applied: "Awaiting confirmation",
};

const priority = {
  invalid: 0,
  "rejected-SKU-group": 1,
  "skipped-conflict": 2,
  failed: 0,
  review: 0,
  skipped: 2,
  unchanged: 6,
};

const actionStyle =
  "min-h-10 rounded-lg border border-brand-gold/30 px-3 text-xs font-medium disabled:opacity-40";
const box = "min-w-0 rounded-xl border border-brand-gold/20 bg-brand-cream p-4";
const number = (n) => n.toLocaleString("en-IN");

function Results({ rows, caption }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term
      ? rows.filter((r) =>
          [r.sku, r.row, r.label, r.detail].some((v) =>
            String(v).toLowerCase().includes(term),
          ),
        )
      : rows;
  }, [query, rows]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const start = current * pageSize;

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">
          {caption} ({number(filtered.length)})
        </h4>
        <input
          type="search"
          aria-label={`Search ${caption}`}
          placeholder="Search SKU, row or message"
          className="min-h-10 w-full rounded-lg border border-brand-gold/30 bg-white px-3 text-sm sm:w-64"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
        />
      </div>
      <div className="max-h-96 overflow-auto rounded-lg border border-brand-gold/20">
        <table className="w-full text-left text-xs leading-5">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 bg-brand-cream text-brand-coffee">
            <tr>
              <th scope="col" className="p-3">
                Row / SKU
              </th>
              <th scope="col" className="p-3">
                Status
              </th>
              <th scope="col" className="p-3">
                Details
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(start, start + pageSize).map((r) => (
              <tr
                key={r.key}
                className="border-t border-brand-gold/15 align-top [overflow-wrap:anywhere]"
              >
                <td className="p-3">
                  {r.row}
                  <span className="block font-mono font-semibold">
                    {r.sku || "Missing SKU"}
                  </span>
                </td>
                <td className="p-3">
                  <span
                    className={
                      r.issue ? "font-semibold text-red-700" : "font-medium"
                    }
                  >
                    {r.label}
                  </span>
                </td>
                <td className="min-w-[8rem] whitespace-pre-line p-3">
                  {r.detail || "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!filtered.length && <p className="p-3 text-xs">No matching rows.</p>}
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            className={actionStyle}
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            Previous
          </button>
          <span>
            Page {current + 1} of {pages}
          </span>
          <button
            type="button"
            className={actionStyle}
            disabled={current + 1 >= pages}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

export function summarizeImport(plan) {
  const summary = {
    create: 0,
    update: 0,
    rejected: 0,
    conflicts: 0,
    unchanged: 0,
    omitted: 0,
    warnings: plan.warnings.length,
    stock: { add: 0, update: 0, preserve: 0 },
    images: { add: 0, replace: 0, preserve: 0 },
    blocked: plan.warnings.some((message) =>
      message.startsWith("R2 unavailable"),
    ),
  };
  for (const group of plan.groups) {
    if (group.status === "will-create") summary.create++;
    else if (group.status === "will-update") summary.update++;
    else if (group.status === "skipped-conflict") summary.conflicts++;
    else if (group.status === "unchanged") summary.unchanged++;
    else summary.rejected++;
    for (const row of group.rows) summary.warnings += row.warnings.length;
    if (!group.changes) continue;
    summary.omitted += group.changes.omitted;
    for (const item of group.changes.stockChanges) summary.stock[item.action]++;
    for (const item of group.changes.imageChanges)
      summary.images[item.action]++;
  }
  return summary;
}

function previewRows(plan, view) {
  const rows = [];
  for (const group of plan.groups) {
    const { sku, changes, conflicts, rowNumbers } = group;
    const affected = changes ? "" : `Affected rows: ${rowNumbers.join(", ")}.`;
    const fields = changes ? Object.keys(changes.fields).join(", ") : "";
    for (const [index, line] of group.rows.entries()) {
      const stock = changes?.stockChanges[index];
      const images = changes?.imageChanges[index];
      const notes = [...line.errors, ...conflicts];
      if (!index && affected) notes.push(affected);
      if (!changes && !notes.length)
        notes.push(`See row ${rowNumbers[0]} for this SKU.`);
      let label = labels[line.status] || line.status;
      if (view === "stock" && stock) {
        label = { add: "New", update: "Update", preserve: "Preserve" }[
          stock.action
        ];
        notes.push(
          `${stock.colour} · Set ${stock.setId} · ${stock.before ?? "New"} → ${stock.after} sets (${stock.pieces} pieces)`,
        );
        if (stock.supplied !== stock.after)
          notes.push(`Excel quantity ignored: ${stock.supplied} sets.`);
        if (!index && changes.omitted)
          notes.push(`${changes.omitted} omitted colour/set entries kept.`);
      } else if (view === "images" && images) {
        label = { add: "Add", replace: "Replace", preserve: "Preserve" }[
          images.action
        ];
        const kept = images.action === "preserve";
        notes.push(
          `${images.colour} · ${images.existingImages} → ${kept ? images.existingImages : images.imageNames.length} images`,
        );
        if (images.imageNames.length) {
          notes.push(
            (kept ? "Ignored: " : "In order: ") + images.imageNames.join(" | "),
          );
        }
      } else if (stock) {
        notes.push(
          `${stock.colour} · Set ${stock.setId} · ${stock.after} sets · ${stock.pieces} pieces`,
        );
        if (!index && fields) notes.push("Product fields: " + fields);
      }
      notes.push(...line.warnings.map((w) => "Warning: " + w));
      rows.push({
        key: line.row,
        row: line.row,
        sku,
        label,
        detail: notes.join("\n"),
        issue: !changes,
        rank: priority[line.status] ?? (line.warnings.length ? 3 : 4),
      });
    }
  }
  return rows.sort((a, b) => a.rank - b.rank || a.row - b.row);
}

export function ImportPreview({ plan, summary }) {
  const [view, setView] = useState("rows");
  const rows = useMemo(() => previewRows(plan, view), [plan, view]);
  const { totals } = plan;
  const { stock, images } = summary;
  return (
    <section aria-label="Import preview" className="min-w-0 space-y-4">
      <div className="space-y-1 text-sm" role="status">
        <h4 className="font-semibold">
          File check complete · No catalogue changes
        </h4>
        <p>
          {summary.create} new · {summary.update} updates · {summary.unchanged}{" "}
          unchanged · {summary.rejected} rejected · {summary.conflicts}{" "}
          conflicts · {summary.warnings} warnings
        </p>
        <p className="text-xs leading-5 text-brand-coffee">
          Projected totals for {number(totals.products)} eligible and unchanged
          products · {number(totals.sets)} sets · {number(totals.pieces)} pieces
          · {number(totals.colourRows)} colour rows ·{" "}
          {number(totals.imageReferences)} image references
        </p>
        {(summary.rejected > 0 || summary.conflicts > 0) && (
          <p className="font-medium text-red-700">
            All rows of a rejected or conflicting SKU are skipped. Only eligible
            products will be imported.
          </p>
        )}
      </div>
      {plan.warnings.length + plan.info.length > 0 && (
        <div className="max-h-36 overflow-auto rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-950 [overflow-wrap:anywhere]">
          {[...plan.warnings, ...plan.info].map((message, i) => (
            <p key={i}>{message}</p>
          ))}
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <section className={box}>
          <h4 className="mb-1 font-semibold">Stock changes</h4>
          <p>
            {stock.add} new · {stock.update} updated · {stock.preserve}{" "}
            preserved
          </p>
          <p className="mt-1 text-xs leading-5 text-brand-coffee">
            {summary.omitted} colour/set entries outside the file stay
            unchanged. {summary.conflicts} SKUs skipped for conflicts.
          </p>
        </section>
        <section className={box}>
          <h4 className="mb-1 font-semibold">Image changes</h4>
          <p>
            {images.add} added · {images.replace} replaced · {images.preserve}{" "}
            preserved
          </p>
          <p className="mt-1 text-xs leading-5 text-brand-coffee">
            Counts refer to colour galleries. Blank image cells keep existing
            photos.
          </p>
        </section>
      </div>
      <div
        role="group"
        aria-label="Preview details"
        className="flex flex-wrap gap-2"
      >
        {Object.entries({
          rows: "Excel rows",
          stock: "Stock details",
          images: "Image details",
        }).map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            className={`${actionStyle} ${view === id ? "bg-brand-african text-white" : ""}`}
            onClick={() => setView(id)}
          >
            {name}
          </button>
        ))}
      </div>
      <Results key={view} rows={rows} caption="Preview results" />
    </section>
  );
}

const jobTitles = {
  completed: "Import complete",
  "completed-with-failures": "Import finished with issues",
  "rolled-back": "Rollback complete",
  "partially-rolled-back": "Partial rollback · Review conflicts",
};

export function ImportProgress({ job }) {
  const { counts, total, direction, status, results } = job;
  const undo = direction === "rollback";
  const done = total - counts.remaining;
  const title =
    status === "running"
      ? undo
        ? "Rolling back"
        : "Importing"
      : status === "interrupted"
        ? undo
          ? "Rollback interrupted"
          : "Import interrupted"
        : jobTitles[status] || "Check job status";
  const rows = useMemo(
    () =>
      (results || [])
        .map((r, index) => {
          const issue =
            r.issues.length > 0 ||
            ["failed", "review"].includes(r.state) ||
            (r.state === "skipped" && r.status !== "unchanged");
          const label =
            r.state === "skipped" && r.status === "unchanged"
              ? "Unchanged"
              : undo && r.state === "completed"
                ? "Rolled back"
                : labels[r.state] || r.state;
          return {
            key: index,
            sku: r.sku,
            row: r.rows.join(", "),
            label,
            issue,
            detail: r.issues.join("\n"),
          };
        })
        .sort((a, b) => Number(b.issue) - Number(a.issue)),
    [results, undo],
  );

  return (
    <section aria-label="Job progress" className="min-w-0 space-y-4">
      <div className={`${box} space-y-2`} role="status">
        <div className="flex flex-wrap justify-between gap-2 font-semibold">
          <h4>{title}</h4>
          <span>
            {done} / {total} SKUs
          </span>
        </div>
        <progress
          aria-label="SKUs processed"
          max={total || 1}
          value={done}
          className="block h-2 w-full accent-brand-coffee"
        />
        <p>
          {counts.completed} completed · {counts.failed} failed ·{" "}
          {counts.skipped} skipped · {counts.remaining} remaining
        </p>
        <p className="text-xs text-brand-coffee">
          {undo ? "Original import" : "Images"} · {job.processed} processed ·{" "}
          {job.uploaded} uploaded
        </p>
        {job.currentSku && (
          <p className="break-all">Current SKU: {job.currentSku}</p>
        )}
        {(counts.conflicts > 0 || counts.review > 0) && (
          <p className="font-medium text-red-700">
            {counts.conflicts} SKUs with issues · {counts.review} need manual
            review
          </p>
        )}
      </div>
      {!!rows.length && (
        <Results
          rows={rows}
          caption={undo ? "Rollback results" : "Import results"}
        />
      )}
    </section>
  );
}
