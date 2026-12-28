// FILE: client/src/components/wishlist/WishlistPanel.js
"use client";

import NextImage from "next/image";
import { canResizePublicImage } from "@/lib/imageUrl";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { fetchWishlist } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { useWishlist } from "@/providers/WishlistProvider";
import { useToast } from "@/hooks/useToast";
import { getImageUrl } from "@/lib/imageUrl";
import "./wishlist.css";

export default function WishlistPanel() {
  const { token, isAuthenticated, authChecking } = useAuth();
  const wishlist = useWishlist();
  const toast = useToast();
  const [loaded, setLoaded] = useState(null);
  const items = token && loaded?.token === token ? loaded.items : null;
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setError("");
      const res = await fetchWishlist(token);
      setLoaded({ token, items: res.items || [] });
    } catch (err) {
      setError(err.response?.data?.message || "Could not load your wishlist.");
    }
  }, [token]);

  useEffect(() => {
    const timer=setTimeout(()=>load(),0);
    return ()=>clearTimeout(timer);
  }, [load]);

  const remove = async (productId) => {
    const result = await wishlist.toggle(productId);
    if (result.ok) {
      setLoaded((last) => last?.token === token ? { token, items: last.items.filter(i => i.productId !== productId) } : last);
      toast.success("Removed from your wishlist.");
    } else if (result.message) toast.error(result.message);
  };

  if (authChecking || !isAuthenticated) return null;
  if (error)
    return (
      <p role="alert" style={{ color: "#a33a2a" }}>
        {error}
      </p>
    );
  if (!items) return <p>Loading your wishlist…</p>;
  if (items.length === 0) {
    return (
      <div
        style={{ textAlign: "center", padding: "32px 8px", color: "#76543e" }}
      >
        <p>You have not saved any products yet.</p>
        <Link
          href="/products"
          className="sw-btn sw-btn--primary"
          style={{ display: "inline-block", marginTop: 12 }}
        >
          Browse products
        </Link>
      </div>
    );
  }
  return (
    <div className="wl-grid">
      {items.map((p) => (
        <article key={p.productId} className="wl-item">
          <NextImage width={420} height={560} sizes="(max-width: 768px) 46vw, 280px" unoptimized={!canResizePublicImage(getImageUrl(p.image))} src={getImageUrl(p.image)} alt={p.name} loading="lazy" />
          <div className="wl-item__body">
            <h3>{p.name}</h3>
            <p style={{ margin: 0, fontSize: 13, color: "#76543e" }}>
              {[Number.isFinite(p.price) && "₹"+p.price.toLocaleString("en-IN")+" / piece",p.category].filter(Boolean).join(" · ")}
            </p>
            <p
              className={`wl-avail wl-avail--${p.availability.status}`}
              style={{ margin: 0 }}
            >
              {p.availability.label}
            </p>
            <div className="wl-item__row">
              <Link
                href={`/products/${p.slug}`}
                className="sw-btn sw-btn--primary"
                style={{ flex: 1, textAlign: "center" }}
              >
                View product
              </Link>
              <button
                type="button"
                className="sw-btn sw-btn--outline"
                onClick={() => remove(p.productId)}
                aria-label={`Remove ${p.name} from wishlist`}
              >
                Remove
              </button>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
