// FILE: client/src/components/admin/ShippingAdminPanel.js
"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchShippingQuotesAdmin,
  fetchShippingRates,
  fetchShippingSettings,
  respondShippingQuote,
  saveShippingRate,
  saveShippingSettings,
} from "@/lib/api";
import "./colour-inventory.css";
import "./shipping-admin.css";

const errorText = (e) =>
  e?.response?.data?.message || e?.message || "Something went wrong.";
const TABS = [
  { id: "settings", label: "Settings" },
  { id: "india", label: "India rates" },
  { id: "international", label: "International rates" },
  { id: "quotes", label: "Quote requests" },
];

function SettingsTab({ token, notify }) {
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetchShippingSettings(token)
      .then((r) => setForm(r.settings))
      .catch((e) => notify(errorText(e), true));
  }, [token, notify]);
  if (!form) return <p className="ci-note">Loading…</p>;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const save = async () => {
    setBusy(true);
    try {
      const res = await saveShippingSettings(token, {
        enabled: form.enabled,
        defaultPieceWeightGrams: Number(form.defaultPieceWeightGrams),
        slabKg: Number(form.slabKg),
        quoteValidityDays: Number(form.quoteValidityDays),
      });
      setForm(res.settings);
      notify("Shipping settings saved.", false);
    } catch (e) {
      notify(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sa-form">
      <p className="ci-msg is-warn">
        Check and activate each destination before use. This switch controls
        domestic shipping only. International orders always require a new
        quote using a live per-kg rate.
      </p>
      <label className="ci-check">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        <span>
          <strong>Charge shipping in India</strong> — destinations without a
          live rate will show “Contact for Shipping Quote” and cannot be paid
          until the quote is approved.
        </span>
      </label>
      <div className="sa-grid">
        <label>
          Default weight of one piece (grams)
          <input
            value={form.defaultPieceWeightGrams}
            inputMode="decimal"
            onChange={(e) => set({ defaultPieceWeightGrams: e.target.value })}
          />
        </label>
        <label>
          Default display increment (kg). Set charge increments per destination.
          <input
            value={form.slabKg}
            inputMode="decimal"
            onChange={(e) => set({ slabKg: e.target.value })}
          />
        </label>
        <label>
          Quote validity (days)
          <input
            value={form.quoteValidityDays}
            inputMode="numeric"
            onChange={(e) => set({ quoteValidityDays: e.target.value })}
          />
        </label>
      </div>
      <button
        type="button"
        className="ci-btn ci-btn--primary"
        disabled={busy}
        onClick={save}
      >
        {busy ? "Saving…" : "Save settings"}
      </button>
    </div>
  );
}

function RateRow({ token, rate, notify, onSaved }) {
  const intl = rate.scope === "international";
  const original = {
    byWeight: !intl && rate.mode === "rate" && rate.perPieceCharge === 0 && rate.incrementKg > 0 && rate.currency === "INR",
    currency: rate.currency || "",
    perKgCharge: rate.incrementKg ? String(rate.perKgCharge) : "",
    incrementKg: String(rate.incrementKg ?? ""),
    volumetricDivisor: String(rate.volumetricDivisor ?? ""),
  };
  const [v, setV] = useState({
    ...original,
    mode: rate.mode,
    active: rate.active,

    perPieceCharge: String(rate.perPieceCharge ?? ""),

    estimatedDays: rate.estimatedDays || "",
  });
  const [busy, setBusy] = useState(false);
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const dirty =
    Object.keys(original).some(k => v[k] !== original[k]) ||
    v.mode !== rate.mode ||
    v.active !== rate.active ||
    v.perPieceCharge !== String(rate.perPieceCharge ?? "") ||
    v.estimatedDays !== (rate.estimatedDays || "");
  const save = async () => {
    setBusy(true);
    try {
      await saveShippingRate(token, rate._id, {
        mode: intl ? "quote" : v.mode,
        active: v.active,
        ...(intl ? {
          currency: v.currency,
          perKgCharge: v.perKgCharge,
          incrementKg: v.incrementKg,
          volumetricDivisor: v.volumetricDivisor,
        } : v.byWeight && v.mode === "rate" ? {
          byWeight:true, perKgCharge:v.perKgCharge, incrementKg:v.incrementKg
        } : { perPieceCharge: Number(v.perPieceCharge) }),
        estimatedDays: v.estimatedDays,
      });
      notify(`${rate.name} saved.`, false);
      onSaved();
    } catch (e) {
      notify(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <tr>
      <td data-label="Destination">
        <strong>{rate.name}</strong>
        {rate.isDemo && (
          <span className="ci-badge ci-badge--low sa-demo">Demo values</span>
        )}
      </td>
      <td data-label="Mode">
        {intl ? "Quote" : <select
          value={v.byWeight ? "weight" : v.mode}
          onChange={(e) => set({ mode: e.target.value === "weight" ? "rate" : e.target.value, byWeight: e.target.value === "weight" })}
          aria-label={`Mode for ${rate.name}`}
        >
          <option value="rate">Per piece</option>
          <option value="weight">Per kg · INR</option>
          <option value="quote">Manual quote</option>
        </select>}
      </td>
      <td data-label="Live">
        <input
          type="checkbox"
          checked={v.active}
          onChange={(e) => set({ active: e.target.checked })}
          aria-label={`Live for ${rate.name}`}
        />
      </td>

      <td data-label={intl || v.byWeight ? "Parcel rate" : "Per Piece ₹"}>
        {intl || v.byWeight ? <div style={{display:"grid",gap:"0.5rem",minWidth:"9rem"}}>
          {Object.entries({
            currency: "Currency code",
            perKgCharge: "Rate per kg",
            incrementKg: "Round up to (kg)",
            volumetricDivisor: "Divisor (cm³/kg, optional)",
          }).filter(([field]) => intl || ["incrementKg","perKgCharge"].includes(field)).map(([field, title]) => (
            <label key={field} style={{display:"grid", gap:3}}>
              {title}
              <input aria-label={title + " for " + rate.name}
                inputMode={field === "currency" ? "text" : "decimal"}
                maxLength={field === "currency" ? 3 : 16}
                value={v[field]} disabled={busy} style={{width:"100%"}}
                onChange={e => set({[field]: e.target.value.toUpperCase()})} />
            </label>
          ))}
        </div> :
        <input
          type="number"
          min="0"
          step="0.01"
          value={v.perPieceCharge}
          onChange={(e) => set({ perPieceCharge: e.target.value })}
          aria-label="Rate per piece"
        />}
      </td>

      <td data-label="Delivery">
        <input
          value={v.estimatedDays}
          onChange={(e) => set({ estimatedDays: e.target.value })}
          aria-label="Estimated delivery"
        />
      </td>
      <td data-label="">
        <button
          type="button"
          className="ci-btn ci-btn--primary"
          disabled={!dirty || busy}
          onClick={save}
        >
          {busy ? "…" : "Save"}
        </button>
      </td>
    </tr>
  );
}

function RatesTab({ token, scope, notify }) {
  const [data, setData] = useState(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const load = useCallback(async () => {
    try {
      setData(
        await fetchShippingRates(token, { scope, search, page, limit: 40 }),
      );
    } catch (e) {
      notify(errorText(e), true);
    }
  }, [token, scope, search, page, notify]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  return (
    <div>
      <div className="ci-toolbar sa-toolbar">
        <input
          placeholder={
            scope === "india" ? "Search state / UT" : "Search country"
          }
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          aria-label="Search destinations"
        />
      </div>
      <p className="ci-note">
        Live Indian rates estimate shipping by piece or by rounded weight. International destinations require a fresh quote. Confirm final shipping before payment.
      </p>
      <div className="ci-tablewrap">
        <table className="ci-table sa-table">
          <thead>
            <tr>
              <th>Destination</th>
              <th>Mode</th>
              <th>Live</th>

              <th>{scope === "international" ? "Parcel rate" : "Rate (₹)"}</th>

              <th>Delivery</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.rates.map((r) => (
              <RateRow
                key={`${r._id}-${r.updatedAt}`}
                token={token}
                rate={r}
                notify={notify}
                onSaved={load}
              />
            ))}
          </tbody>
        </table>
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
  );
}

function ParcelSummary({ value: v, label }) {
  return (
    <div className="ci-msg" role="status">
      <strong>{label} · {v.currency} {v.amount.toFixed(2)}</strong>
      <p>Actual {v.actualKg} kg
        {v.volumetricDivisor && <> · Volumetric {v.lengthCm} × {v.widthCm} × {v.heightCm} cm
          {" "}÷ {v.volumetricDivisor} ≈ {Number(v.volumetricKg.toPrecision(6))} kg</>}
      </p>
      Higher weight rounded up in {v.incrementKg} kg steps.
      {" "}{v.chargeableKg} kg × {v.currency} {v.perKgCharge.toFixed(2)}/kg
    </div>
  );
}

function QuoteCard({ token, quote, notify, onSaved }) {
  const intl = quote.international;
  const [reviewed, setReviewed] = useState(null);
  const [parcel, setParcel] = useState(() => ({
    actualKg: quote.calculation?.actualKg ?? "",
    lengthCm: quote.calculation?.lengthCm ?? "",
    widthCm: quote.calculation?.widthCm ?? "",
    heightCm: quote.calculation?.heightCm ?? "",
  }));
  const [f, setF] = useState({
    amount: quote.amount ?? "",
    currency: quote.currency || "INR",
    amountInr: quote.amountInr ?? "",
    estimatedDays: quote.estimatedDays || "",
    validDays: "",
    adminNote: quote.adminNote || "",
  });
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const editable = ["requested", "quoted"].includes(quote.status);
  const currency = intl ? reviewed?.currency : f.currency.toUpperCase();
  const preview = async () => {
    setBusy(true);
    setReviewed(null);
    set({ amountInr: "" });
    try {
      const result = await respondShippingQuote(token, quote._id, {
        ...parcel, revision: quote.revision, preview: true,
      });
      setReviewed(result.preview);
    } catch (e) {
      notify(errorText(e), true);
    } finally { setBusy(false); }
  };
  const send = async () => {
    setBusy(true);
    try {
      await respondShippingQuote(token, quote._id, {
        revision: quote.revision,
        ...(intl ? { ...parcel, reviewed } : { amount: Number(f.amount), currency }),
        ...(currency !== "INR"
          ? { amountInr: Number(f.amountInr) }
          : {}),
        estimatedDays: f.estimatedDays,
        ...(f.validDays ? { validDays: Number(f.validDays) } : {}),
        adminNote: f.adminNote,
      });
      notify("Quote sent to the customer.", false);
      onSaved();
    } catch (e) {
      notify(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="ci-card">
      <header className="ci-card__head">
        <div className="ci-card__title">
          <h4>
            {quote.destination.country}
            {quote.destination.state ? `, ${quote.destination.state}` : ""}{" "}
            {quote.destination.pincode}
          </h4>
          <p>
            {quote.customer
              ? `${quote.customer.name} · ${quote.customer.email}`
              : "Customer"}{" "}
            · {new Date(quote.createdAt).toLocaleString("en-IN")}
          </p>
        </div>
        <span
          className={`ci-badge ci-badge--${{ requested: "low", quoted: "update", approved: "in", used: "unchanged", rejected: "out", expired: "out" }[quote.status]}`}
        >
          {quote.status}
        </span>
      </header>
      <p className="ci-note">
        {quote.totalPieces} pieces ·{" "}
        {quote.lines
          .map(
            (l) => `${l.name}${l.colour ? ` (${l.colour})` : ""} × ${l.pieces}`,
          )
          .join(", ")}
      </p>
      {quote.customerNote && (
        <p className="ci-note">Customer note: {quote.customerNote}</p>
      )}
      {quote.calculation && <ParcelSummary value={quote.calculation} label="Last sent" />}
      {editable ? (
        <div className="sa-form">
          {intl && <>
            <p className="ci-note">Weigh the packed parcel. For volumetric pricing, enter all three dimensions in cm.</p>
            <div className="sa-grid">
              {Object.entries({
                actualKg: "Actual weight (kg)", lengthCm: "Length (cm)",
                widthCm: "Width (cm)", heightCm: "Height (cm)",
              }).map(([field, label]) => (
                <label key={field}>{label}
                  <input value={parcel[field]} disabled={busy} inputMode="decimal"
                    onChange={e => {
                      setReviewed(null);
                      setParcel({ ...parcel, [field]: e.target.value });
                    }}/>
                </label>
              ))}
            </div>
            <button type="button" className="ci-btn ci-btn--ghost"
              disabled={busy || !parcel.actualKg} onClick={preview}>Preview charge</button>
            {reviewed && <ParcelSummary value={reviewed} label="Review before sending" />}
          </>}
          <div className="sa-grid">
            {!intl && <>
            <label>
              Shipping charge
              <input
                value={f.amount}
                inputMode="decimal"
                onChange={(e) => set({ amount: e.target.value })}
              />
            </label>
            <label>
              Currency
              <input
                value={f.currency}
                maxLength={3}
                onChange={(e) =>
                  set({ currency: e.target.value.toUpperCase() })
                }
              />
            </label>
            </>}
            {currency && currency !== "INR" && (
              <label>
                Amount the customer pays in INR
                <input
                  value={f.amountInr}
                  inputMode="decimal"
                  onChange={(e) => set({ amountInr: e.target.value })}
                />
              </label>
            )}
            <label>
              Estimated delivery
              <input
                value={f.estimatedDays}
                onChange={(e) => set({ estimatedDays: e.target.value })}
                placeholder="e.g. 7-10 days"
              />
            </label>
            <label>
              Valid for (days)
              <input
                value={f.validDays}
                inputMode="numeric"
                onChange={(e) => set({ validDays: e.target.value })}
                placeholder="default"
              />
            </label>
          </div>
          <label className="sa-wide">
            Note to customer (optional)
            <textarea
              rows={2}
              value={f.adminNote}
              onChange={(e) => set({ adminNote: e.target.value })}
            />
          </label>
          <button
            type="button"
            className="ci-btn ci-btn--primary"
            disabled={busy || (intl && !reviewed) || (currency !== "INR" && !Number(f.amountInr))}
            onClick={send}
          >
            {busy
              ? "Working…"
              : quote.status === "quoted"
                ? "Update quote"
                : "Send quote"}
          </button>
        </div>
      ) : (
        <p className="ci-note">
          {quote.amountInr
            ? `Quoted ₹${quote.amountInr} (${quote.amount} ${quote.currency}).`
            : ""}{" "}
          This quote can no longer be edited.
        </p>
      )}
    </article>
  );
}

function QuotesTab({ token, notify }) {
  const [status, setStatus] = useState("requested");
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try {
      setData(await fetchShippingQuotesAdmin(token, { status, limit: 30 }));
    } catch (e) {
      notify(errorText(e), true);
    }
  }, [token, status, notify]);
  useEffect(() => {
    const timer=setTimeout(()=>load(),0);
    return ()=>clearTimeout(timer);
  }, [load]);
  return (
    <div>
      <div className="ci-toolbar sa-toolbar">
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Quote status"
        >
          {[
            "requested",
            "quoted",
            "approved",
            "used",
            "rejected",
            "expired",
            "all",
          ].map((s) => (
            <option key={s} value={s}>
              {s === "all" ? "All" : s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
      </div>
      <div className="ci-list">
        {data?.quotes.map((q) => (
          <QuoteCard
            key={`${q._id}-${q.status}-${q.revision}`}
            token={token}
            quote={q}
            notify={notify}
            onSaved={load}
          />
        ))}
        {data && data.quotes.length === 0 && (
          <p className="ci-empty">No quotes here.</p>
        )}
      </div>
    </div>
  );
}

export default function ShippingAdminPanel({ token }) {
  const [tab, setTab] = useState("settings");
  const [message, setMessage] = useState(null);
  const notify = useCallback(
    (text, isError) => setMessage({ text, isError }),
    [],
  );
  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), 6000);
    return () => clearTimeout(t);
  }, [message]);
  return (
    <section className="ci-root" aria-label="Shipping management">
      <div className="sa-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`sa-tab ${tab === t.id ? "is-active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {message && (
        <p
          className={`ci-msg ${message.isError ? "is-error" : "is-ok"}`}
          role="status"
        >
          {message.text}
        </p>
      )}
      {tab === "settings" && <SettingsTab token={token} notify={notify} />}
      {tab === "india" && (
        <RatesTab token={token} scope="india" notify={notify} />
      )}
      {tab === "international" && (
        <RatesTab token={token} scope="international" notify={notify} />
      )}
      {tab === "quotes" && <QuotesTab token={token} notify={notify} />}
    </section>
  );
}
