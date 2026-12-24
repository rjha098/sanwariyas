// FILE: client/src/components/admin/ColourInventoryPanel.js
"use client";

import NextImage from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  addInventoryColour,
  downloadInventoryExport,
  deleteInventoryColour,
  fetchColourHistory,
  fetchColourInventory,
  saveColourImages,
  updateColourStock,
  updateLowStockLevel,
} from "@/lib/api";
import { getImageUrl } from "@/lib/imageUrl";
import "./colour-inventory.css";

const STATUS = {
  in: { label: "In Stock", cls: "in" },
  low: { label: "Low Stock", cls: "low" },
  out: { label: "Out of Stock", cls: "out" },
};

const FILTERS = [
  { id: "all", label: "All" },
  { id: "in", label: "In stock" },
  { id: "low", label: "Low stock" },
  { id: "out", label: "Out of stock" },
];

const MOVEMENT_LABEL = {
  colour_set: "Set to value",
  colour_adjust: "Adjusted",
  set_import: "Excel import",
  set_import_rollback: "Import rolled back",
  order_sale: "Order (paid)",
  order_cancel: "Order cancelled",
};

const errorText = (error) =>
  error?.response?.data?.message ||
  error?.userMessage ||
  error?.message ||
  "Something went wrong.";

const Badge = ({ status }) => (
  <span className={`ci-badge ci-badge--${STATUS[status].cls}`}>
    {STATUS[status].label}
  </span>
);

function ColourRow({ token, product, set, colour, onChanged, notify }) {
  const [draft, setDraft] = useState(null);
  const value = draft && draft.base === colour.availableSets ? draft.text : String(colour.availableSets);
  if (draft && draft.base !== colour.availableSets) setDraft(null);
  const [busy, setBusy] = useState(false);
  const [imagesOpen, setImagesOpen] = useState(false);
  const dimmed = colour.matches === false;

  const run = async (fn, okText) => {
    setBusy(true);
    try {
      await fn();
      notify(okText, false);
      await onChanged();
    } catch (err) {
      notify(errorText(err), true);
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!/^\d+$/.test(value.trim()))
      return notify("Enter a whole number of sets.", true);
    if (Number(value) === colour.availableSets) return undefined;
    return run(
      () =>
        updateColourStock(token, product.productId, {
          setId: set.setId,
          colour: colour.colour,
          mode: "set",
          value: Number(value),
          note: "Set from admin panel",
        }),
      `${colour.colour} updated to ${value} sets.`,
    );
  };

  const adjust = (delta) =>
    run(
      () =>
        updateColourStock(token, product.productId, {
          setId: set.setId,
          colour: colour.colour,
          mode: "adjust",
          value: String(delta),
        }),
      `${colour.colour} ${delta > 0 ? "increased" : "reduced"} by ${Math.abs(delta)}.`,
    );

  const remove = () => {
    const warn =
      colour.availableSets > 0
        ? `${colour.colour} still has ${colour.availableSets} sets. Delete it together with its stock?`
        : `Delete the colour ${colour.colour}?`;
    if (!window.confirm(warn)) return undefined;
    return run(
      () =>
        deleteInventoryColour(token, product.productId, {
          setId: set.setId,
          colour: colour.colour,
          confirm: true,
        }),
      `${colour.colour} deleted.`,
    );
  };

  return (
    <>
      <tr className={dimmed ? "is-dim" : ""}>
        <td data-label="Colour">
          <div className="ci-colour">
            <span className="ci-colour__thumbs">
              {colour.images.slice(0, 3).map((u) => (
                <NextImage width={32} height={40} unoptimized key={u} src={getImageUrl(u)} alt="" loading="lazy" />
              ))}
              {colour.images.length === 0 && <em>no images</em>}
            </span>
            <strong>{colour.colour}</strong>
          </div>
        </td>
        <td data-label="Available sets">
          <div className="ci-stock">
            <button
              type="button"
              className="ci-step"
              disabled={busy || colour.availableSets < 1}
              onClick={() => adjust(-1)}
              aria-label={`Remove one set of ${colour.colour}`}
            >
              −
            </button>
            <input
              value={value}
              inputMode="numeric"
              onChange={(e) =>
                setDraft({ base: colour.availableSets, text: e.target.value.replace(/\D/g, "").slice(0, 6) })
              }
              onBlur={save}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              aria-label={`Available sets of ${colour.colour}`}
              disabled={busy}
            />
            <button
              type="button"
              className="ci-step"
              disabled={busy}
              onClick={() => adjust(1)}
              aria-label={`Add one set of ${colour.colour}`}
            >
              +
            </button>
          </div>
        </td>
        <td data-label="Total pieces">
          {colour.totalPieces}
          <small className="ci-note">
            {" "}
            ({colour.availableSets} × {set.piecesPerSet})
          </small>
        </td>
        <td data-label="Status">
          <Badge status={colour.status} />
        </td>
        <td data-label="">
          <div className="ci-actions">
            <button
              type="button"
              className="ci-btn ci-btn--ghost"
              onClick={() => setImagesOpen((v) => !v)}
            >
              Images ({colour.images.length})
            </button>
            <button
              type="button"
              className="ci-btn ci-btn--danger"
              disabled={busy}
              onClick={remove}
            >
              Delete
            </button>
          </div>
        </td>
      </tr>
      {imagesOpen && (
        <tr className="ci-imagesrow">
          <td colSpan={5}>
            <ColourImages
              key={JSON.stringify(colour.images)}
              token={token}
              product={product}
              colour={colour}
              onChanged={onChanged}
              notify={notify}
            />
          </td>
        </tr>
      )}
    </>
  );
}

function ColourImages({ token, product, colour, onChanged, notify }) {
  const [keep, setKeep] = useState(colour.images);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const input = useRef(null);

  const move = (i, d) =>
    setKeep((list) => {
      const next = [...list];
      const j = i + d;
      if (j < 0 || j >= next.length) return list;
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const save = async () => {
    setBusy(true);
    try {
      await saveColourImages(token, product.productId, {
        colour: colour.colour,
        keep,
        files,
      });
      notify(`Images for ${colour.colour} saved.`, false);
      setFiles([]);
      if (input.current) input.current.value = "";
      await onChanged();
    } catch (err) {
      notify(errorText(err), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ci-images">
      <p className="ci-note">
        These images are shown to customers only when they choose{" "}
        {colour.colour}. The first image is shown first.
      </p>
      <div className="ci-images__grid">
        {keep.map((u, i) => (
          <figure key={u}>
            <NextImage width={160} height={200} unoptimized src={getImageUrl(u)} alt={`${colour.colour} ${i + 1}`} />
            <figcaption>
              <button
                type="button"
                onClick={() => move(i, -1)}
                disabled={i === 0}
                aria-label="Move earlier"
              >
                ←
              </button>
              <button
                type="button"
                onClick={() => move(i, 1)}
                disabled={i === keep.length - 1}
                aria-label="Move later"
              >
                →
              </button>
              <button
                type="button"
                onClick={() => setKeep((l) => l.filter((x) => x !== u))}
                aria-label="Remove image"
              >
                ✕
              </button>
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="ci-images__upload">
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          onChange={(e) =>
            setFiles(Array.from(e.target.files || []).slice(0, 4))
          }
          aria-label="Add images"
        />
        <button
          type="button"
          className="ci-btn ci-btn--primary"
          disabled={
            busy ||
            (files.length === 0 &&
              keep.length === colour.images.length &&
              keep.every((u, i) => u === colour.images[i]))
          }
          onClick={save}
        >
          {busy ? "Saving…" : "Save images"}
        </button>
      </div>
    </div>
  );
}

function ProductCard({ token, product, onChanged, notify }) {
  const [newColour, setNewColour] = useState({});
  const [lowDraft, setLowDraft] = useState(null);
  const lowLevel = lowDraft && lowDraft.base === product.lowStockSets ? lowDraft.text : String(product.lowStockSets);
  if (lowDraft && lowDraft.base !== product.lowStockSets) setLowDraft(null);
  const [history, setHistory] = useState(null);

  const addColour = async (set) => {
    const draft = newColour[set.setId] || { name: "", sets: "0" };
    if (!draft.name.trim()) return notify("Enter a colour name.", true);
    try {
      await addInventoryColour(token, product.productId, {
        setId: set.setId,
        colour: draft.name,
        availableSets: Number(draft.sets || 0),
      });
      notify(`${draft.name.trim()} added.`, false);
      setNewColour((d) => ({ ...d, [set.setId]: { name: "", sets: "0" } }));
      await onChanged();
    } catch (err) {
      notify(errorText(err), true);
    }
    return undefined;
  };

  const saveLow = async () => {
    if (!/^\d+$/.test(lowLevel) || Number(lowLevel) === product.lowStockSets)
      return;
    try {
      await updateLowStockLevel(token, product.productId, Number(lowLevel));
      notify("Low-stock level saved.", false);
      await onChanged();
    } catch (err) {
      notify(errorText(err), true);
    }
  };

  const toggleHistory = async () => {
    if (history) return setHistory(null);
    try {
      const res = await fetchColourHistory(token, product.productId);
      setHistory(res.movements || []);
    } catch (err) {
      notify(errorText(err), true);
    }
    return undefined;
  };

  return (
    <article className="ci-card">
      <header className="ci-card__head">
        {product.image && (
          <NextImage width={64} height={80} unoptimized
            src={getImageUrl(product.image)}
            alt=""
            className="ci-card__img"
          />
        )}
        <div className="ci-card__title">
          <h4>{product.name}</h4>
          <p>
            {product.sku || "No SKU"} · {product.category || "Uncategorised"}
          </p>
        </div>
        <div className="ci-card__totals">
          <Badge status={product.status} />
          <strong>{product.totals.sets} sets</strong>
          <span>{product.totals.pieces} pieces in total</span>
        </div>
      </header>

      {product.sets.map((set) => (
        <section key={set.setId} className="ci-set">
          <div className="ci-set__comp">
            <span className="ci-set__title">
              Common Set Composition
              {product.sets.length > 1 ? ` — Set ${set.setId}` : ""}{" "}
              <small>({set.piecesPerSet} pieces per set)</small>
            </span>
            <ul className="ci-sizes">
              {set.sizes.map((z) => (
                <li key={z.size}>
                  <strong>{z.size}</strong> × {z.qty}
                </li>
              ))}
            </ul>
            <p className="ci-note">
              Every colour below uses this composition. A different pattern in
              Combined Import creates a separate set for this product.
            </p>
          </div>

          <div className="ci-tablewrap">
            <table className="ci-table">
              <caption className="sr-only">
                Colour-wise inventory for {product.name}
              </caption>
              <thead>
                <tr>
                  <th>Colour</th>
                  <th>Available Sets</th>
                  <th>Total Pieces</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {set.colours.map((c) => (
                  <ColourRow
                    key={c.colour}
                    token={token}
                    product={product}
                    set={set}
                    colour={c}
                    onChanged={onChanged}
                    notify={notify}
                  />
                ))}
                {set.colours.length === 0 && (
                  <tr>
                    <td colSpan={5} className="ci-empty">
                      No colours yet. Add one below.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td>{set.totalSets} sets</td>
                  <td>{set.totalPieces}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="ci-add">
            <input
              placeholder="New colour, e.g. Maroon"
              value={newColour[set.setId]?.name || ""}
              onChange={(e) =>
                setNewColour((d) => ({
                  ...d,
                  [set.setId]: {
                    sets: "0",
                    ...d[set.setId],
                    name: e.target.value,
                  },
                }))
              }
              maxLength={40}
              aria-label="New colour name"
            />
            <input
              placeholder="Sets"
              inputMode="numeric"
              value={newColour[set.setId]?.sets ?? "0"}
              onChange={(e) =>
                setNewColour((d) => ({
                  ...d,
                  [set.setId]: {
                    name: "",
                    ...d[set.setId],
                    sets: e.target.value.replace(/\D/g, "").slice(0, 6),
                  },
                }))
              }
              aria-label="Available sets for the new colour"
            />
            <button
              type="button"
              className="ci-btn ci-btn--primary"
              onClick={() => addColour(set)}
            >
              Add colour
            </button>
          </div>
        </section>
      ))}

      <footer className="ci-card__foot">
        <label className="ci-low">
          Low stock when a colour has
          <input
            value={lowLevel}
            inputMode="numeric"
            onChange={(e) =>
              setLowDraft({ base: product.lowStockSets, text: e.target.value.replace(/\D/g, "").slice(0, 5) })
            }
            onBlur={saveLow}
            aria-label="Low stock level in sets"
          />
          sets or fewer
        </label>
        <button
          type="button"
          className="ci-btn ci-btn--ghost"
          onClick={toggleHistory}
        >
          {history ? "Hide history" : "Recent changes"}
        </button>
      </footer>

      {history && (
        <ul className="ci-history">
          {history.length === 0 && <li>No changes recorded yet.</li>}
          {history.map((m) => (
            <li key={m._id}>
              <span>{new Date(m.createdAt).toLocaleString("en-IN")}</span>
              <span>
                {m.colour} (set {m.setId})
              </span>
              <span>
                {MOVEMENT_LABEL[m.type] || m.type}: {m.before ?? "—"} →{" "}
                {m.after ?? "—"} sets
              </span>
              <span>{m.actor}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

export default function ColourInventoryPanel({ token, refreshKey = 0 }) {
  const [open, setOpen] = useState(false);
  const currentRequest = useRef(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [colour, setColour] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState(null);

  const notify = useCallback(
    (text, isError) => setMessage({ text, isError }),
    [],
  );

  const load = useCallback(async () => {
    if (!token) return;
    currentRequest.current?.abort();
    const request = new AbortController();
    currentRequest.current = request;
    setLoading(true);
    try {
      const result = await fetchColourInventory(token, {
        page,
        search,
        colour,
        status,
        limit: 10,
      }, request.signal);
      if (request.signal.aborted) return;
      if (page > result.pagination.pages) {
        setPage(result.pagination.pages);
        return;
      }
      setData(result);
    } catch (err) {
      if (!request.signal.aborted)
        setMessage({ text: errorText(err), isError: true });
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [token, page, search, colour, status]);

  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(load, 250);
    return () => {
      clearTimeout(t);
      currentRequest.current?.abort();
    };
  }, [open, load, refreshKey]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), 6000);
    return () => clearTimeout(t);
  }, [message]);

  const summary = data?.summary;

  return (
    <section
      aria-label="Colour-wise inventory"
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
            Colour-wise Inventory
          </span>
          <span className="block font-sans text-xs text-brand-coffee mt-0.5">
            Manage colours, available sets, low-stock levels and photos.
            Download the current inventory as an Excel workbook.
          </span>
        </span>
        <span aria-hidden="true" className="text-brand-coffee">
          {open ? "−" : "+"}
        </span>
      </button>

      {open && (
        <div className="ci-root border-t border-brand-gold/15 px-5 py-5">
          {message && (
            <p
              className={`ci-msg ${message.isError ? "is-error" : "is-ok"}`}
              role="status"
            >
              {message.text}
            </p>
          )}

          {summary && (
            <div className="ci-pills">
              <span className="ci-pill">{summary.products} product(s)</span>
              <span className="ci-pill">{summary.colours} colour(s)</span>
              <span className="ci-pill">{summary.totalSets} sets in stock</span>
              <span className="ci-pill ci-pill--warn">
                {summary.lowColours} low
              </span>
              <span className="ci-pill ci-pill--bad">
                {summary.outColours} out of stock
              </span>
            </div>
          )}

          <div className="ci-toolbar">
            <input
              placeholder="Search product, SKU or category"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              aria-label="Search products"
            />
            <input
              placeholder="Filter by colour"
              value={colour}
              onChange={(e) => {
                setColour(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by colour"
            />
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by stock status"
            >
              {FILTERS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ci-btn ci-btn--ghost"
              onClick={async () => {
                try {
                  const blob = await downloadInventoryExport(token);
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `sanwariyas-inventory-${new Date().toISOString().slice(0, 10)}.xlsx`;
                  a.click();
                  URL.revokeObjectURL(url);
                } catch (err) {
                  setMessage({ text: errorText(err), isError: true });
                }
              }}
            >
              Download inventory (Excel)
            </button>
          </div>

          {loading && !data && <p className="ci-note">Loading…</p>}
          {data && data.products.length === 0 && (
            <p className="ci-empty">
              {search || colour || status !== "all"
                ? "No products match these filters."
                : "No set inventory yet. Use Combined Import to add products with sets and colours."}
            </p>
          )}

          <div className="ci-list">
            {data?.products.map((p) => (
              <ProductCard
                key={p.productId}
                token={token}
                product={p}
                onChanged={load}
                notify={notify}
              />
            ))}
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
        </div>
      )}
    </section>
  );
}
