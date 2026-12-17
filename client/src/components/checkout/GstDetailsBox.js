// FILE: client/src/components/checkout/GstDetailsBox.js
"use client";

import "./checkout-extras.css";

const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const gstinFormatError = (value) =>
  value && !GSTIN_SHAPE.test(value)
    ? "Enter a valid 15-character GSTIN (for example 08ABCDE1234F1Z5)."
    : "";

// Optional GST details for the invoice. They are printed on the invoice only: they never
// replace the delivery address, and without a GSTIN the invoice shows "URP".
export default function GstDetailsBox({ value, onChange }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const error = value.enabled ? gstinFormatError(value.gstin) : "";
  return (
    <section className="cx-gst" aria-label="GST invoice details">
      <label className="cx-check">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        <span>I have a GSTIN and want it on my invoice</span>
      </label>
      {!value.enabled && (
        <p className="cx-quote__note">
          Without a GSTIN your invoice shows “URP” (unregistered person).
        </p>
      )}
      {value.enabled && (
        <div className="cx-gst__fields">
          <input
            className="cx-input"
            placeholder="GSTIN *"
            value={value.gstin}
            maxLength={15}
            autoCapitalize="characters"
            onChange={(e) =>
              set({
                gstin: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""),
              })
            }
            aria-invalid={Boolean(error)}
            aria-label="GSTIN"
          />
          {error && <p className="cx-error">{error}</p>}
          <input
            className="cx-input"
            placeholder="Registered business name (optional)"
            value={value.legalName}
            maxLength={200}
            onChange={(e) => set({ legalName: e.target.value })}
            aria-label="Registered business name"
          />
          <textarea
            className="cx-input"
            rows={2}
            placeholder="Registered address (optional)"
            value={value.registeredAddress}
            maxLength={200}
            onChange={(e) => set({ registeredAddress: e.target.value })}
            aria-label="Registered address"
          />
          <p className="cx-quote__note">
            This is only printed on the invoice. Your delivery address is not
            changed.
          </p>
        </div>
      )}
    </section>
  );
}
