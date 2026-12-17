// FILE: client/src/components/product/DispatchBadge.js
import { hasSets } from "@/lib/setRules";

// Shown only for products marked dispatch-eligible that actually have stock to dispatch.
export const isDispatchEligible = (product) => {
  if (
    !product ||
    product.dispatchEligible === false ||
    product.isAvailable === false
  )
    return false;
  if (hasSets(product)) {
    return product.setConfigs.some((s) =>
      s.colours.some((c) => c.availableSets > 0),
    );
  }
  return typeof product.stock === "number" ? product.stock > 0 : true;
};

export default function DispatchBadge({ product, className = "" }) {
  if (!isDispatchEligible(product)) return null;
  return (
    <span className={`dispatch-badge ${className}`}>
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          d="M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a1.500 1.500 0 100-3 1.500 1.500 0 000 3zm10 0a1.500 1.500 0 100-3 1.500 1.500 0 000 3z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.600"
          strokeLinejoin="round"
        />
      </svg>
      Dispatch Within 24–48 Hours
    </span>
  );
}
