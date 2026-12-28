// FILE: client/src/components/checkout/AddressSection.js
// Saved-address picker for checkout: list, select, add, edit, delete, set default.
// IMPORTANT: no address is ever selected automatically — the customer must choose one.
// The server re-checks that the chosen address belongs to the signed-in customer.
"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { useToast } from "@/hooks/useToast";
import {
  fetchAddresses,
  createAddress,
  updateAddress,
  deleteAddress,
  setDefaultAddress,
} from "@/lib/api";
import PhoneInput from "@/components/ui/PhoneInput";
import {
  COUNTRY_NAMES,
  countryError,
  contactPhoneError,
  dialForCountry,
  findCountry,
  isIndiaName,
  normalizeStoredPhone,
  postalError,
  postalLabel,
  regionLabel,
} from "@/utils/deliveryRules";
import "@/app/checkout/shop-checkout.css";

const INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Chandigarh",
  "Andaman and Nicobar Islands",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Lakshadweep",
  "Puducherry",
];

const LABELS = ["Home", "Office", "Other"];
const MAX_ADDRESSES = 10;
const EMPTY = {
  label: "Home",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  pincode: "",
  country: "India",
  alternatePhone: "",
};

const inputCls = "sw-input";
const errorCls = "sw-error-text";
const smallBtn =
  "font-sans text-[11px] uppercase tracking-widest min-h-[36px] px-2 disabled:opacity-40";

const isIndia = (c) => isIndiaName(c);

// Same rules the server applies (the server is the authority).
function validate(f) {
  const e = {};
  if (f.addressLine1.trim().length < 3) e.addressLine1 = "Address is required.";
  if (!f.city.trim()) e.city = "City is required.";
  if (!f.country.trim()) e.country = "Country is required.";
  else if (countryError(f.country)) e.country = countryError(f.country);
  if (!f.state.trim()) e.state = "State / region is required.";
  if (!e.country) {
    const pinErr = postalError(f.country, f.pincode);
    if (pinErr) e.pincode = pinErr;
  }
  const phoneErr = contactPhoneError(f.alternatePhone);
  if (phoneErr) e.alternatePhone = phoneErr;
  return e;
}

// GeoNames cities500, India only. City names and states, ordered by population.
// CC BY 4.0, https://www.geonames.org/ and https://creativecommons.org/licenses/by/4.0/
const aliases = {
  bangalore: "Bengaluru",
  bombay: "Mumbai",
  calcutta: "Kolkata",
  madras: "Chennai",
  gurgaon: "Gurugram",
  allahabad: "Prayagraj",
};

function CityInput({ india, value, state, invalid, onChange }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState(null);
  const [active, setActive] = useState(-1);
  const query = india && open ? value.trim().toLowerCase() : "";
  const searching = query.length >= 2;
  const ready = searching && result?.query === query && result.state === state;
  const options = ready ? result.options : [];

  useEffect(() => {
    if (!searching) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const { default: cities } = await import("@/utils/indianCities.json");
        const names = Object.entries(aliases)
          .filter(([key]) => key.startsWith(query))
          .map(([, name]) => name);
        const matches = cities.filter(
          ([city]) =>
            city.toLowerCase().startsWith(query) || names.includes(city),
        );
        if (state)
          matches.sort(
            (a, b) => Number(b[1] === state) - Number(a[1] === state),
          );
        if (current) setResult({ query, state, options: matches.slice(0, 7) });
      } catch {
        if (current) setResult({ query, state, options: [], failed: true });
      }
    }, 220);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, searching, state]);

  const choose = (city) => {
    onChange(city);
    setOpen(false);
    setActive(-1);
  };

  const input = {
    type: "text",
    placeholder: "City *",
    value,
    className: inputCls,
    "aria-label": "City",
    "aria-invalid": invalid,
    onChange: (e) => onChange(e.target.value),
  };
  if (!india) return <input {...input} autoComplete="address-level2" />;

  return (
    <div className="relative">
      <input
        {...input}
        role="combobox"
        aria-autocomplete="list"
        autoComplete="off"
        aria-expanded={options.length > 0}
        aria-controls={options.length ? id : undefined}
        aria-activedescendant={options[active] ? id + "-" + active : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setActive(-1);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && open) {
            e.preventDefault();
            setOpen(false);
            setActive(-1);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            if (!options.length) return;
            const i =
              e.key === "ArrowDown"
                ? (active + 1) % options.length
                : active <= 0
                  ? options.length - 1
                  : active - 1;
            setActive(i);
            document
              .getElementById(id + "-" + i)
              ?.scrollIntoView({ block: "nearest" });
          } else if (e.key === "Enter" && options[active]) {
            e.preventDefault();
            choose(options[active][0]);
          }
        }}
      />
      {options.length > 0 && (
        <ul
          role="listbox"
          id={id}
          aria-label="Indian cities"
          className="absolute z-30 left-0 right-0 max-h-56 overflow-y-auto rounded-md border border-brand-terracotta/25 bg-white shadow-lg"
        >
          {options.map(([name, region], i) => (
            <li
              role="option"
              aria-selected={i === active}
              key={name + region}
              id={id + "-" + i}
              className="cursor-pointer px-3 py-3 text-sm text-brand-rust hover:bg-brand-blush aria-selected:bg-brand-blush"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(name)}
            >
              {name} <span className="text-xs text-brand-tan">· {region}</span>
            </li>
          ))}
        </ul>
      )}
      {searching && !options.length && (
        <p role="status" className="text-xs mt-1 text-brand-coffee">
          {!ready
            ? "Finding cities…"
            : result.failed
              ? "Suggestions unavailable. Type your city manually."
              : "No match. You can enter your city manually."}
        </p>
      )}
      {searching && (
        <small className="text-[10px] text-brand-coffee">
          City data © GeoNames · CC BY 4.0
        </small>
      )}
    </div>
  );
}

export default function AddressSection({ token, selectedId, onSelect }) {
  const toast = useToast();
  const [addresses, setAddresses] = useState(null); // null = still loading
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState("list"); // "list" | "form"
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  // Country code chosen by hand when no number is typed yet (otherwise it follows the country).
  const [manualDial, setManualDial] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const res = await fetchAddresses(token);
      const list = res.addresses || [];
      setAddresses(list);
      setView(list.length === 0 ? "form" : "list");
    } catch (err) {
      setAddresses([]);
      setLoadError(
        err.response?.data?.message || "Could not load your saved addresses.",
      );
      setView("form");
    }
  }, [token]);

  useEffect(() => {
    if (!(token)) return;
    const timer=setTimeout(()=>load(),0);
    return ()=>clearTimeout(timer);
  }, [token, load]);

  // If the selected address disappears (deleted here or elsewhere), clear the selection.
  useEffect(() => {
    if (
      addresses &&
      selectedId &&
      !addresses.some((a) => a._id === selectedId)
    ) {
      onSelect(null);
    }
  }, [addresses, selectedId, onSelect]);

  const setField = (field, value) => {
    setForm((p) => ({ ...p, [field]: value }));
    if (errors[field]) setErrors((p) => ({ ...p, [field]: undefined }));
  };

  const openNew = () => {
    setEditingId(null);
    setForm(EMPTY);
    setManualDial("");
    setErrors({});
    setView("form");
  };
  const openEdit = (a) => {
    setEditingId(a._id);
    setForm({
      label: a.label || "Home",
      addressLine1: a.addressLine1,
      addressLine2: a.addressLine2 || "",
      city: a.city,
      state: a.state,
      pincode: a.pincode,
      country: a.country || "India",
      alternatePhone: normalizeStoredPhone(a.alternatePhone, a.country),
    });
    setErrors({});
    setView("form");
  };
  const cancelForm = () => {
    setEditingId(null);
    setErrors({});
    setView(addresses && addresses.length > 0 ? "list" : "form");
  };

  const submit = async () => {
    if (busy) return;
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) {
      toast.error("Please correct the highlighted address fields.");
      return;
    }
    setBusy(true);
    const payload = {
      label: form.label,
      addressLine1: form.addressLine1.trim(),
      addressLine2: form.addressLine2.trim(),
      city: form.city.trim(),
      state: form.state.trim(),
      pincode: form.pincode.trim(),
      country: form.country.trim(),
      alternatePhone: form.alternatePhone.trim(),
    };
    try {
      if (editingId) {
        const res = await updateAddress(token, editingId, payload);
        setAddresses(res.addresses);
        if (selectedId === editingId) onSelect(null);
        toast.success("Address updated.");
      } else {
        const res = await createAddress(token, payload);
        setAddresses(res.addresses);
        // The customer just added this address on purpose, so it is selected for them.
        if (res.createdId) onSelect(res.createdId);
        toast.success("Address saved and selected for delivery.");
      }
      setEditingId(null);
      setView("list");
    } catch (err) {
      const data = err.response?.data || {};
      if (err.response?.status === 409 && data.existingId) {
        toast.info("This address is already saved. It has been selected.");
        await load();
        onSelect(data.existingId);
        setEditingId(null);
      } else {
        if (data.fieldErrors) setErrors(data.fieldErrors);
        toast.error(
          data.message || "Could not save the address. Please try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await deleteAddress(token, id);
      setAddresses(res.addresses);
      if (selectedId === id) onSelect(null);
      if (res.addresses.length === 0) setView("form");
      toast.success("Address deleted.");
    } catch (err) {
      toast.error(
        err.response?.data?.message || "Could not delete the address.",
      );
    } finally {
      setBusy(false);
      setConfirmDeleteId(null);
    }
  };

  const makeDefault = async (id) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await setDefaultAddress(token, id);
      setAddresses(res.addresses);
      toast.success("Default address updated.");
    } catch (err) {
      toast.error(
        err.response?.data?.message || "Could not update the default address.",
      );
    } finally {
      setBusy(false);
    }
  };

  const shell = "co-card";
  const heading = (
    <h2 className="sw-eyebrow co-card__title">Delivery Address</h2>
  );

  if (addresses === null) {
    return (
      <div className={shell} aria-busy="true">
        {heading}
        <div className="sw-skeleton" style={{ height: 80 }} />
      </div>
    );
  }

  // ---------- LIST ----------
  if (view === "list") {
    return (
      <div className={shell}>
        {heading}
        <div
          role="radiogroup"
          aria-label="Choose a delivery address"
          className="space-y-3"
        >
          {addresses.map((a) => {
            const selected = selectedId === a._id;
            return (
              <div
                key={a._id}
                className={`rounded-lg border p-4 transition-all duration-300 ${
                  selected
                    ? "border-brand-coffee bg-brand-cream ring-1 ring-brand-gold shadow-md"
                    : "border-brand-gold/25 bg-white hover:border-brand-gold"
                }`}
              >
                <label className="flex gap-3 cursor-pointer">
                  <input
                    type="radio"
                    name="delivery-address"
                    className="mt-1 accent-brand-african"
                    checked={selected}
                    onChange={() => onSelect(a._id)}
                    disabled={busy}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 mb-1">
                      <span className="font-sans text-xs font-bold text-brand-african uppercase tracking-widest">
                        {a.label}
                      </span>
                      {a.isDefault && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-brand-gold/20 text-[#7A5A1E] font-sans font-bold">
                          Default
                        </span>
                      )}
                      {selected && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-green-100 text-green-800 font-sans font-bold">
                          Selected for delivery
                        </span>
                      )}
                    </span>
                    <span className="block font-sans text-sm text-brand-african break-words">
                      {a.addressLine1}
                      {a.addressLine2 ? `, ${a.addressLine2}` : ""}
                    </span>
                    <span className="block font-sans text-xs text-brand-coffee break-words">
                      {a.city}, {a.state} {a.pincode}, {a.country}
                    </span>
                    {a.alternatePhone && (
                      <span className="block font-sans text-xs text-brand-coffee">
                        Phone: {a.alternatePhone}
                      </span>
                    )}
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-1 mt-2 pl-7">
                  <button
                    type="button"
                    className={`${smallBtn} text-brand-african`}
                    onClick={() => openEdit(a)}
                    disabled={busy}
                  >
                    Edit
                  </button>
                  {!a.isDefault && (
                    <button
                      type="button"
                      className={`${smallBtn} text-brand-african`}
                      onClick={() => makeDefault(a._id)}
                      disabled={busy}
                    >
                      Make default
                    </button>
                  )}
                  {confirmDeleteId === a._id ? (
                    <>
                      <button
                        type="button"
                        className={`${smallBtn} text-red-700 font-bold`}
                        onClick={() => remove(a._id)}
                        disabled={busy}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className={`${smallBtn} text-brand-coffee`}
                        onClick={() => setConfirmDeleteId(null)}
                        disabled={busy}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className={`${smallBtn} text-red-600`}
                      onClick={() => setConfirmDeleteId(a._id)}
                      disabled={busy}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {!selectedId && (
          <p className="font-sans text-xs text-brand-coffee mt-3" role="status">
            Select the address where this order should be delivered.
          </p>
        )}

        {addresses.length < MAX_ADDRESSES ? (
          <button
            type="button"
            onClick={openNew}
            disabled={busy}
            className="sw-btn sw-btn--outline sw-btn--block mt-4"
            style={{ borderStyle: "dashed" }}
          >
            + Add new address
          </button>
        ) : (
          <p className="font-sans text-[11px] text-brand-coffee mt-3">
            You have saved the maximum of {MAX_ADDRESSES} addresses. Delete one
            to add another.
          </p>
        )}
      </div>
    );
  }

  // ---------- FORM (add / edit) ----------
  const india = isIndia(form.country);
  // The phone's country code follows the delivery country until the customer picks another.
  const deliveryDial = dialForCountry(form.country);
  const phoneDigits = form.alternatePhone.replace(/\D/g, "");
  const phoneValue = phoneDigits || manualDial || deliveryDial;
  return (
    <div className={shell}>
      {heading}
      {loadError && (
        <p className={errorCls} role="alert">
          {loadError}{" "}
          <button type="button" className="underline" onClick={load}>
            Retry
          </button>
        </p>
      )}
      <p className="font-sans text-sm font-bold text-brand-african mb-3">
        {editingId
          ? "Edit address"
          : addresses.length === 0
            ? "Add your delivery address"
            : "Add a new address"}
      </p>
      <div className="space-y-4">
        <div role="radiogroup" aria-label="Address type" className="flex gap-2">
          {LABELS.map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={form.label === l}
              onClick={() => setField("label", l)}
              className={`sw-chip ${form.label === l ? "is-active" : ""}`}
            >
              {l}
            </button>
          ))}
        </div>

        <div>
          <input
            type="text"
            placeholder="Address Line 1 (House no, Street, Area) *"
            value={form.addressLine1}
            onChange={(e) => setField("addressLine1", e.target.value)}
            className={inputCls}
            aria-invalid={Boolean(errors.addressLine1)}
          />
          {errors.addressLine1 && (
            <p className={errorCls}>{errors.addressLine1}</p>
          )}
        </div>

        <input
          type="text"
          placeholder="Address Line 2 (Landmark, Optional)"
          value={form.addressLine2}
          onChange={(e) => setField("addressLine2", e.target.value)}
          className={inputCls}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <CityInput
              key={india ? "india" : "manual"}
              india={india}
              value={form.city}
              state={form.state}
              invalid={Boolean(errors.city)}
              onChange={(city) => setField("city", city)}
            />
            {errors.city && <p className={errorCls}>{errors.city}</p>}
          </div>
          <div>
            <label className="sr-only" htmlFor="address-country">
              Country
            </label>
            <select
              id="address-country"
              value={findCountry(form.country)?.name || form.country}
              onChange={(e) => {
                // A state picked for one country is meaningless in another.
                setForm((p) => ({ ...p, country: e.target.value, state: "" }));
                setManualDial("");
                setErrors((p) => ({
                  ...p,
                  country: undefined,
                  state: undefined,
                  pincode: undefined,
                }));
              }}
              className={inputCls}
              aria-invalid={Boolean(errors.country)}
              autoComplete="country-name"
            >
              <option value="">Select country *</option>
              {form.country && !findCountry(form.country) && (
                <option value={form.country}>
                  {form.country} (not supported)
                </option>
              )}
              {COUNTRY_NAMES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            {errors.country && <p className={errorCls}>{errors.country}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            {india ? (
              <select
                value={form.state}
                onChange={(e) => setField("state", e.target.value)}
                className={inputCls}
                aria-invalid={Boolean(errors.state)}
              >
                <option value="">Select {regionLabel(form.country)} *</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                placeholder={`${regionLabel(form.country)} *`}
                autoComplete="address-level1"
                value={form.state}
                onChange={(e) => setField("state", e.target.value)}
                className={inputCls}
                aria-invalid={Boolean(errors.state)}
              />
            )}
            {errors.state && <p className={errorCls}>{errors.state}</p>}
          </div>
          <div>
            <input
              type="text"
              maxLength={12}
              placeholder={`${postalLabel(form.country)} *`}
              autoComplete="postal-code"
              value={form.pincode}
              onChange={(e) =>
                setField(
                  "pincode",
                  india ? e.target.value.replace(/\D/g, "") : e.target.value,
                )
              }
              className={inputCls}
              aria-invalid={Boolean(errors.pincode)}
            />
            {errors.pincode && <p className={errorCls}>{errors.pincode}</p>}
          </div>
        </div>

        <div>
          <PhoneInput
            value={phoneValue}
            placeholder="Delivery contact phone (optional)"
            className={inputCls}
            verticalPadding="py-0"
            error={Boolean(errors.alternatePhone)}
            onPartsChange={({ dial, local }) => {
              setField("alternatePhone", local ? `+${dial}${local}` : "");
              setManualDial(!local && dial !== deliveryDial ? dial : "");
            }}
          />
          {errors.alternatePhone && (
            <p className={errorCls}>{errors.alternatePhone}</p>
          )}
        </div>

        <div className="flex gap-3">
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="sw-btn sw-btn--primary flex-1"
          >
            {busy
              ? "Saving..."
              : editingId
                ? "Save changes"
                : "Save & use this address"}
          </button>
          {addresses.length > 0 && (
            <button
              type="button"
              onClick={cancelForm}
              disabled={busy}
              className="px-5 border border-brand-gold/40 text-brand-african font-sans text-xs tracking-[0.2em] uppercase font-bold rounded-md hover:bg-brand-cream disabled:opacity-40"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
