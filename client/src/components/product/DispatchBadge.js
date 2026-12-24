// FILE: client/src/components/product/DispatchBadge.js
"use client";
import { useProductVariant } from "./ProductVariantContext";

export const isDispatchEligible=p=>Boolean(p?.isAvailable && p.canOrder && p.dispatchEstimate);
export default function DispatchBadge({product,className=""}){
  const selected=useProductVariant();
  const here=selected?.product?._id===product._id;
  const current=here?selected.product:product;
  const choice=here && current.setConfigs?.length;
  const missing=!current.isAvailable || (choice && !selected.colourRow);
  const ready=!missing && (choice?selected.colourRow.canOrder:current.canOrder);
  return (
    <div className={"sw-readiness "+className}>
      <span className={ready?"is-ready":""}>{missing?"Unavailable":ready?"In stock":"Out of stock"}</span>
      {ready && isDispatchEligible(current) && <span className="dispatch-badge">
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          d="M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a1.500 1.500 0 100-3 1.500 1.500 0 000 3zm10 0a1.500 1.500 0 100-3 1.500 1.500 0 000 3z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.600"
          strokeLinejoin="round"
        />
      </svg>
      Dispatch in {current.dispatchEstimate}</span>}
    </div>
  );
}
