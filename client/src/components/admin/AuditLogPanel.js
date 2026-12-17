// FILE: client/src/components/admin/AuditLogPanel.js
"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchAuditLogs } from "@/lib/api";
import "./colour-inventory.css";
import "./shipping-admin.css";

const TYPES = [
  ["", "All records"],
  ["product", "Products & stock"],
  ["order", "Orders"],
  ["shipping_rate", "Shipping rates"],
  ["shipping_quote", "Shipping quotes"],
  ["shipping_settings", "Shipping settings"],
  ["inventory_import", "Inventory imports"],
];

const pretty = (v) => (v === undefined ? "—" : JSON.stringify(v, null, 1));

export default function AuditLogPanel({ token }) {
  const [filters, setFilters] = useState({
    entityType: "",
    search: "",
    actor: "",
  });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    try {
      setError("");
      setData(await fetchAuditLogs(token, { ...filters, page, limit: 25 }));
    } catch (e) {
      setError(e?.response?.data?.message || "Could not load the audit log.");
    }
  }, [token, filters, page]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const set = (patch) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  return (
    <section className="ci-root" aria-label="Admin audit log">
      <p className="ci-note">
        A permanent record of important admin actions. Entries cannot be edited
        or deleted, and passwords or payment secrets are never stored.
      </p>
      <div className="ci-toolbar">
        <select
          value={filters.entityType}
          onChange={(e) => set({ entityType: e.target.value })}
          aria-label="Record type"
        >
          {TYPES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <input
          placeholder="Search name, SKU or order no."
          value={filters.search}
          onChange={(e) => set({ search: e.target.value })}
          aria-label="Search"
        />
        <input
          placeholder="Admin email"
          value={filters.actor}
          onChange={(e) => set({ actor: e.target.value })}
          aria-label="Filter by admin"
        />
        <span />
      </div>
      {error && <p className="ci-msg is-error">{error}</p>}
      <div className="ci-tablewrap">
        <table className="ci-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Admin</th>
              <th>Action</th>
              <th>Record</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.logs.map((l) => (
              <>
                <tr key={l._id}>
                  <td data-label="When">
                    {new Date(l.createdAt).toLocaleString("en-IN")}
                  </td>
                  <td data-label="Admin">{l.actor}</td>
                  <td data-label="Action">
                    <span className="ci-badge ci-badge--unchanged">
                      {l.action}
                    </span>
                  </td>
                  <td data-label="Record">
                    {l.entityLabel || l.entityId || l.entityType}
                  </td>
                  <td data-label="">
                    <button
                      type="button"
                      className="ci-btn ci-btn--ghost"
                      onClick={() => setOpen(open === l._id ? null : l._id)}
                    >
                      {open === l._id ? "Hide" : "Details"}
                    </button>
                  </td>
                </tr>
                {open === l._id && (
                  <tr key={`${l._id}-d`} className="ci-imagesrow">
                    <td colSpan={5}>
                      <div className="sa-grid">
                        <div>
                          <strong>Before</strong>
                          <pre
                            className="ci-note"
                            style={{ whiteSpace: "pre-wrap" }}
                          >
                            {pretty(l.before)}
                          </pre>
                        </div>
                        <div>
                          <strong>After</strong>
                          <pre
                            className="ci-note"
                            style={{ whiteSpace: "pre-wrap" }}
                          >
                            {pretty(l.after)}
                          </pre>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </>
            ))}
          </tbody>
        </table>
        {data && data.logs.length === 0 && (
          <p className="ci-empty">No activity recorded for these filters.</p>
        )}
      </div>
      {data && data.pagination.pages > 1 && (
        <div className="ci-pager">
          <button
            type="button"
            className="ci-btn ci-btn--ghost"
            disabled={page <= 1}
            onClick={() => setPage((n) => n - 1)}
          >
            Previous
          </button>
          <span>
            Page {data.pagination.page} of {data.pagination.pages}
          </span>
          <button
            type="button"
            className="ci-btn ci-btn--ghost"
            disabled={page >= data.pagination.pages}
            onClick={() => setPage((n) => n + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}
