// FILE: client/src/components/ui/LoadingSkeleton.js
// Shop loading placeholders (used by the products listing page only).
import "@/app/products/shop-catalog.css";

export function ProductCardSkeleton() {
  return (
    <div aria-hidden="true" className="sw-sk-card">
      <div className="sw-skeleton sw-sk-card__media" />
      <div className="sw-sk-card__body">
        <div className="sw-skeleton sw-sk-line" style={{ width: "34%" }} />
        <div
          className="sw-skeleton sw-sk-line"
          style={{ width: "78%", height: 18 }}
        />
        <div className="sw-skeleton sw-sk-line" style={{ width: "100%" }} />
        <div className="sw-skeleton sw-sk-line" style={{ width: "62%" }} />
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            paddingTop: 6,
          }}
        >
          <div
            className="sw-skeleton sw-sk-line"
            style={{ width: 80, height: 22 }}
          />
          <div
            className="sw-skeleton sw-sk-line"
            style={{ width: 62, height: 28 }}
          />
        </div>
      </div>
    </div>
  );
}

export function ProductGridSkeleton({ count = 8 }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="sw-grid">
      {/*  SEO FIX: Enriched screen reader announcement with B2B wholesale entity keywords */}
      <span className="sr-only">
        Loading wholesale ethnic wear collections, please wait.
      </span>

      {Array.from({ length: count }).map((_, i) => (
        <ProductCardSkeleton key={i} />
      ))}
    </div>
  );
}
