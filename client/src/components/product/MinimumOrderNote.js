// FILE: client/src/components/product/MinimumOrderNote.js

import { MIN_SETS } from "@/lib/setRules";

export default function MinimumOrderNote({ piecesPerSet }) {
  return (
    <div className="my-4 rounded-xl border border-brand-gold/40 bg-brand-cream px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <strong className="font-display text-lg text-brand-african">
          Minimum Order: {MIN_SETS} Sets
        </strong>
        <span
          className="text-sm font-medium text-brand-rust"
          aria-live="polite"
        >
          1 set = {piecesPerSet} pieces
        </span>
      </div>
      <p className="mt-1 text-sm leading-5 text-brand-coffee">
        Each complete set counts as one, regardless of the number of pieces. You
        can mix products and colours in your cart.
      </p>
    </div>
  );
}
