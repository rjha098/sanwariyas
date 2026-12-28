// FILE: client/src/components/admin/InventoryPanel.js
"use client";

import NextImage from "next/image";
import { Fragment, useCallback, useEffect, useState } from "react";
import {
  fetchInventory,
  updateInventoryStock,
  fetchStockHistory,
  uploadStockCsv,
  downloadStockTemplate,
  fetchZohoStatus,
  testZohoConnection,
  runZohoSync,
} from "@/lib/api";
import { getImageUrl } from "@/lib/imageUrl";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "low", label: "Low stock" },
  { id: "out", label: "Out of stock" },
  { id: "in", label: "In stock" },
  { id: "untracked", label: "Not tracked" },
];

const TYPE_LABEL = {
  import: "CSV product import",
  manual_set: "Set manually",
  manual_adjust: "Adjusted manually",
  csv_set: "CSV stock update",
  csv_adjust: "CSV stock update",
  order_sale: "Order (paid)",
  zoho_sync: "Zoho Inventory sync",
};

const errorText = (error) =>
  error?.response?.data?.message ||
  error?.userMessage ||
  error?.message ||
  "Something went wrong.";

const stockBadge = (p) => {
  if (typeof p.stock !== "number")
    return { text: "Not tracked", cls: "bg-gray-100 text-gray-600" };
  if (p.stock === 0)
    return { text: "Out of stock", cls: "bg-red-50 text-red-700" };
  if (p.stock <= (p.lowStockThreshold ?? 5))
    return { text: "Low", cls: "bg-amber-50 text-amber-700" };
  return { text: "In stock", cls: "bg-green-50 text-green-700" };
};

export default function InventoryPanel({ token, refreshKey = 0 }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState({ text: "", isError: false });
  const [editing, setEditing] = useState(null); // { id, mode, value, note }
  const [saving, setSaving] = useState(false);
  const [historyFor, setHistoryFor] = useState(null);
  const [history, setHistory] = useState([]);
  const [csvResult, setCsvResult] = useState(null);
  // Zoho Inventory (only shown when the integration is switched on)
  const [zoho, setZoho] = useState(null); // status from /api/zoho/status
  const [zohoBusy, setZohoBusy] = useState(false);
  const [zohoResult, setZohoResult] = useState(null); // result of the last button click

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(
        await fetchInventory(token, { page, limit: 20, search: query, filter }),
      );
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    } finally {
      setLoading(false);
    }
  }, [token, page, query, filter]);

  useEffect(() => {
    if (!(open)) return;
    const timer=setTimeout(()=>load(),0);
    return ()=>clearTimeout(timer);
  }, [open, load, refreshKey]);

  const loadZohoStatus = useCallback(async () => {
    try {
      setZoho(await fetchZohoStatus(token));
    } catch {
      setZoho(null); // status is optional — the panel works without it
    }
  }, [token]);

  useEffect(() => {
    if (!(open)) return;
    const timer=setTimeout(()=>loadZohoStatus(),0);
    return ()=>clearTimeout(timer);
  }, [open, loadZohoStatus]);

  // "Sync from Zoho now": pulls the latest stock of every SKU from Zoho.
  const syncZoho = async () => {
    setZohoBusy(true);
    setZohoResult(null);
    try {
      const res = await runZohoSync(token);
      setZohoResult({ ok: true, ...res });
      await Promise.all([load(), loadZohoStatus()]);
    } catch (err) {
      setZohoResult({ ok: false, message: errorText(err) });
    } finally {
      setZohoBusy(false);
    }
  };

  const testZoho = async () => {
    setZohoBusy(true);
    setZohoResult(null);
    try {
      const res = await testZohoConnection(token);
      setZohoResult({ ok: true, connected: res.organization });
    } catch (err) {
      setZohoResult({ ok: false, message: errorText(err) });
    } finally {
      setZohoBusy(false);
    }
  };

  // debounce the search box
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search);
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const saveEdit = async () => {
    if (!editing) return;
    setSaving(true);
    setMessage({ text: "", isError: false });
    try {
      await updateInventoryStock(token, editing.id, {
        mode: editing.mode,
        value: Number(editing.value),
        note: editing.note,
      });
      setEditing(null);
      setMessage({ text: "Stock updated.", isError: false });
      if (historyFor) await loadHistory(historyFor);
      await load();
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    } finally {
      setSaving(false);
    }
  };

  const loadHistory = async (id) => {
    try {
      const res = await fetchStockHistory(token, id, { limit: 15 });
      setHistory(res.movements);
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    }
  };

  const openHistory = async (id) => {
    if (historyFor === id) {
      setHistoryFor(null);
      return;
    }
    setHistoryFor(id);
    setHistory([]);
    await loadHistory(id);
  };

  const onCsv = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCsvResult(null);
    try {
      const res = await uploadStockCsv(token, file);
      setCsvResult(res);
      await load();
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    }
  };

  const downloadTemplate = async () => {
    try {
      const blob = await downloadStockTemplate(token);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "sanwariyas-stock-update-template.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMessage({ text: errorText(err), isError: true });
    }
  };

  const summary = data?.summary;
  // true = Zoho decides the stock, so manual edits here are switched off.
  const zohoMaster = Boolean(data?.zohoMaster);

  return (
    <section
      aria-label="Inventory"
      className="rounded-2xl border border-brand-gold/20 bg-white/70"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
      >
        <span>
          <span className="block font-display text-xl text-brand-african">
            Inventory &amp; Stock
          </span>
          <span className="block font-sans text-xs text-brand-coffee mt-0.5">
            SKU-wise quantities, low-stock alerts, CSV stock updates and stock
            history.
          </span>
        </span>
        <span aria-hidden="true" className="text-brand-coffee">
          {open ? "−" : "+"}
        </span>
      </button>

      {open && (
        <div className="border-t border-brand-gold/15 px-5 py-5 space-y-5 font-sans text-sm">
          {zoho?.enabled && (
            <div className="rounded-lg border border-brand-gold/25 bg-brand-cream p-4 space-y-2 text-xs text-brand-african">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p>
                  <b>Zoho Inventory</b>{" "}
                  {zoho.active ? (
                    <span className="text-green-700">connected</span>
                  ) : (
                    <span className="text-red-600">
                      not configured
                      {zoho.missingEnv?.length
                        ? ` (missing: ${zoho.missingEnv.join(", ")})`
                        : ""}
                    </span>
                  )}
                  {zoho.active && (
                    <>
                      {" "}
                      · stock source:{" "}
                      {zoho.stockMaster
                        ? "Zoho (edit stock in Zoho)"
                        : "website (Zoho only linked)"}
                      {zoho.syncMinutes > 0
                        ? ` · auto-sync every ${zoho.syncMinutes} min`
                        : " · auto-sync off"}
                    </>
                  )}
                </p>
                {zoho.active && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={zohoBusy}
                      onClick={testZoho}
                      className="px-3 py-1.5 border border-brand-coffee text-brand-african uppercase tracking-wider disabled:opacity-50"
                    >
                      Test connection
                    </button>
                    <button
                      type="button"
                      disabled={zohoBusy}
                      onClick={syncZoho}
                      className="px-3 py-1.5 bg-brand-african text-white uppercase tracking-wider disabled:opacity-50"
                    >
                      {zohoBusy ? "Working…" : "Sync from Zoho now"}
                    </button>
                  </div>
                )}
              </div>
              {zoho.lastRun && (
                <p className="text-brand-coffee">
                  Last sync:{" "}
                  {new Date(zoho.lastRun.startedAt).toLocaleString("en-IN")} —{" "}
                  {zoho.lastRun.status}
                  {zoho.lastRun.status === "success" &&
                    ` (${zoho.lastRun.summary?.stockUpdated ?? 0} updated)`}
                  {zoho.lastRun.status === "failed" &&
                    `: ${zoho.lastRun.error}`}
                </p>
              )}
              {zoho.failedOrderPushes > 0 && (
                <p className="text-amber-700">
                  {zoho.failedOrderPushes} paid order(s) could not be sent to
                  Zoho yet — they are retried automatically on the next sync.
                </p>
              )}
              {zohoResult && (
                <div
                  role={zohoResult.ok ? "status" : "alert"}
                  className={zohoResult.ok ? "text-green-700" : "text-red-600"}
                >
                  {!zohoResult.ok && zohoResult.message}
                  {zohoResult.ok &&
                    zohoResult.connected &&
                    `Connected to “${zohoResult.connected}”.`}
                  {zohoResult.ok && zohoResult.zohoItems !== undefined && (
                    <>
                      <p>
                        Synced {zohoResult.zohoItems} Zoho items:{" "}
                        {zohoResult.stockUpdated} stock updated,{" "}
                        {zohoResult.unchanged} unchanged.
                      </p>
                      {zohoResult.notInZohoCount > 0 && (
                        <p className="text-amber-700">
                          {zohoResult.notInZohoCount} website SKU(s) not found
                          in Zoho:{" "}
                          {zohoResult.notInZoho.slice(0, 15).join(", ")}
                          {zohoResult.notInZohoCount > 15 ? " …" : ""}
                        </p>
                      )}
                      {zohoResult.zohoOnlyCount > 0 && (
                        <p className="text-brand-coffee">
                          {zohoResult.zohoOnlyCount} Zoho item(s) are not on the
                          website yet (add them with Bulk Import):{" "}
                          {zohoResult.zohoOnly.slice(0, 15).join(", ")}
                          {zohoResult.zohoOnlyCount > 15 ? " …" : ""}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {summary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              {[
                ["Products", summary.total, "all"],
                ["Low stock", summary.low, "low"],
                ["Out of stock", summary.out, "out"],
                ["Not tracked", summary.untracked, "untracked"],
              ].map(([label, value, id]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setFilter(id);
                    setPage(1);
                  }}
                  className={`rounded-lg border px-3 py-3 ${filter === id ? "border-brand-coffee bg-brand-cream" : "border-brand-gold/20 bg-white"}`}
                >
                  <span className="block text-xl font-display text-brand-african">
                    {value}
                  </span>
                  <span className="block text-[11px] uppercase tracking-wider text-brand-coffee">
                    {label}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className="sr-only" htmlFor="inv-search">
              Search by name, SKU or category
            </label>
            <input
              id="inv-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, SKU, category…"
              className="flex-1 min-w-[200px] border border-brand-gold/30 bg-brand-cream px-3 py-2 text-sm"
            />
            <select
              aria-label="Filter"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(1);
              }}
              className="border border-brand-gold/30 bg-brand-cream px-3 py-2 text-sm"
            >
              {FILTERS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            {!zohoMaster && (
              <>
                <label className="cursor-pointer px-4 py-2 border border-brand-coffee text-brand-african text-xs uppercase tracking-wider">
                  Update stock from CSV
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={onCsv}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={downloadTemplate}
                  className="text-xs text-brand-african underline"
                >
                  CSV template
                </button>
              </>
            )}
          </div>

          {message.text && (
            <p
              role={message.isError ? "alert" : "status"}
              className={`text-xs ${message.isError ? "text-red-600" : "text-green-700"}`}
            >
              {message.text}
            </p>
          )}

          {csvResult && (
            <div className="rounded-lg bg-brand-cream border border-brand-gold/20 p-4 text-xs text-brand-african">
              <p>
                CSV applied: <b>{csvResult.updated} updated</b>,{" "}
                <b>{csvResult.failed} failed</b> of {csvResult.total} rows.
              </p>
              {csvResult.results
                .filter((r) => r.status === "failed")
                .slice(0, 20)
                .map((r) => (
                  <p key={r.row} className="text-red-600">
                    Row {r.row} ({r.sku || "no sku"}): {r.message}
                  </p>
                ))}
            </div>
          )}

          <div className="overflow-x-auto border border-brand-gold/15 rounded-lg">
            <table className="w-full text-xs">
              <thead className="bg-brand-cream text-brand-coffee text-left">
                <tr>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">SKU</th>
                  <th className="px-3 py-2">Stock</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading && !data && (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-3 py-6 text-center text-brand-coffee"
                    >
                      Loading…
                    </td>
                  </tr>
                )}
                {data?.products.length === 0 && (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-3 py-6 text-center text-brand-coffee"
                    >
                      No products found.
                    </td>
                  </tr>
                )}
                {data?.products.map((p) => {
                  const badge = stockBadge(p);
                  const isEditing = editing?.id === p._id;
                  return (
                    <Fragment key={p._id}>
                      <tr className="border-t border-brand-gold/10 align-middle">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-3">
                            <NextImage width={32} height={40} unoptimized
                              src={getImageUrl(p.image)}
                              alt=""
                              loading="lazy"
                              className="h-10 w-8 rounded object-cover bg-brand-beige"
                            />
                            <span className="text-brand-african">{p.name}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono">{p.sku || "—"}</td>
                        <td className="px-3 py-2 text-sm text-brand-african">
                          {typeof p.stock === "number" ? p.stock : "—"}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`px-2 py-0.5 rounded ${badge.cls}`}>
                            {badge.text}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-3">
                            {!zohoMaster && (
                              <>
                                <button
                                  type="button"
                                  className="text-brand-african underline"
                                  onClick={() =>
                                    setEditing({
                                      id: p._id,
                                      mode: "set",
                                      value:
                                        typeof p.stock === "number"
                                          ? p.stock
                                          : "",
                                      note: "",
                                    })
                                  }
                                >
                                  Set
                                </button>
                                <button
                                  type="button"
                                  className="text-brand-african underline disabled:opacity-40 disabled:no-underline"
                                  disabled={typeof p.stock !== "number"}
                                  onClick={() =>
                                    setEditing({
                                      id: p._id,
                                      mode: "adjust",
                                      value: "",
                                      note: "",
                                    })
                                  }
                                >
                                  + / −
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              className="text-brand-coffee underline"
                              onClick={() => openHistory(p._id)}
                            >
                              History
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isEditing && (
                        <tr className="bg-brand-cream">
                          <td colSpan={5} className="px-3 py-3">
                            <div className="flex flex-wrap items-end gap-3">
                              <label className="block">
                                <span className="block text-[11px] text-brand-coffee mb-1">
                                  {editing.mode === "set"
                                    ? "New stock quantity"
                                    : "Add (+) or remove (−) quantity"}
                                </span>
                                <input
                                  type="number"
                                  step="1"
                                  min={editing.mode === "set" ? 0 : undefined}
                                  value={editing.value}
                                  onChange={(e) =>
                                    setEditing({
                                      ...editing,
                                      value: e.target.value,
                                    })
                                  }
                                  className="w-32 border border-brand-gold/30 bg-white px-3 py-2"
                                />
                              </label>
                              <label className="block flex-1 min-w-[180px]">
                                <span className="block text-[11px] text-brand-coffee mb-1">
                                  Note (optional)
                                </span>
                                <input
                                  value={editing.note}
                                  maxLength={300}
                                  onChange={(e) =>
                                    setEditing({
                                      ...editing,
                                      note: e.target.value,
                                    })
                                  }
                                  className="w-full border border-brand-gold/30 bg-white px-3 py-2"
                                />
                              </label>
                              <button
                                type="button"
                                disabled={saving || editing.value === ""}
                                onClick={saveEdit}
                                className="px-4 py-2 bg-brand-african text-white text-xs uppercase tracking-wider disabled:opacity-40"
                              >
                                {saving ? "Saving…" : "Save"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditing(null)}
                                className="px-3 py-2 text-xs text-brand-coffee underline"
                              >
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                      {historyFor === p._id && (
                        <tr className="bg-brand-cream">
                          <td colSpan={5} className="px-3 py-3">
                            {history.length === 0 ? (
                              <p className="text-brand-coffee">
                                No stock changes recorded yet.
                              </p>
                            ) : (
                              <ul className="space-y-1">
                                {history.map((m) => (
                                  <li
                                    key={m._id}
                                    className="flex flex-wrap gap-x-3 text-brand-african"
                                  >
                                    <span className="text-brand-coffee">
                                      {new Date(m.createdAt).toLocaleString(
                                        "en-IN",
                                      )}
                                    </span>
                                    <span>{TYPE_LABEL[m.type] || m.type}</span>
                                    <span>
                                      {m.before ?? "—"} →{" "}
                                      <b>{m.after ?? "—"}</b>
                                    </span>
                                    {m.note && (
                                      <span className="text-brand-coffee">
                                        {m.note}
                                      </span>
                                    )}
                                    <span className="text-brand-coffee">
                                      by {m.actor}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {data?.pagination?.pages > 1 && (
            <div className="flex items-center justify-between text-xs text-brand-coffee">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="underline disabled:opacity-40 disabled:no-underline"
              >
                ← Previous
              </button>
              <span>
                Page {data.pagination.page} of {data.pagination.pages}
              </span>
              <button
                type="button"
                disabled={page >= data.pagination.pages}
                onClick={() => setPage((p) => p + 1)}
                className="underline disabled:opacity-40 disabled:no-underline"
              >
                Next →
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
