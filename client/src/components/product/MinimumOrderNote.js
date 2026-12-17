// FILE: client/src/components/product/MinimumOrderNote.js

import { MIN_SETS } from "@/lib/setRules";

export default function MinimumOrderNote({ piecesPerSet }) {
  return (
    <div className="my-4 rounded-xl border border-[#C6A56B]/40 bg-[#FAF7F0] px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <strong className="font-display text-lg text-[#392A21]">
          Minimum Order: {MIN_SETS} Sets
        </strong>
        <span className="text-sm font-medium text-[#7A3D2A]" aria-live="polite">
          1 set = {piecesPerSet} pieces
        </span>
      </div>
      <p className="mt-1 text-sm leading-5 text-[#76543E]">
        Each complete set counts as one, regardless of the number of pieces. You
        can mix products and colours in your cart.
      </p>
    </div>
  );
}
