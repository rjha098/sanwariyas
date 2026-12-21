// FILE: client/src/components/wishlist/WishlistButton.js
"use client";

import { useRouter } from "next/navigation";
import { useWishlist } from "@/providers/WishlistProvider";
import { useToast } from "@/hooks/useToast";
import "./wishlist.css";

export default function WishlistButton({ productId, slug, className = "" }) {
  const router = useRouter();
  const wishlist = useWishlist();
  const toast = useToast();
  const saved = wishlist.has(productId);

  const onClick = async (e) => {
    // The card is wrapped in a link: stop the click from opening the product.
    e.preventDefault();
    e.stopPropagation();
    const result = await wishlist.toggle(productId);
    if (result.needsLogin) {
      router.push(
        `/login?mode=signin&redirect=${encodeURIComponent(slug ? `/products/${slug}` : "/products")}`,
      );
      return;
    }
    if (!result.ok) {
      if (result.message) toast.error(result.message);
      return;
    }
    toast.success(
      result.saved ? "Saved to your wishlist." : "Removed from your wishlist.",
    );
  };

  return (
    <button
      type="button"
      className={`wl-btn ${saved ? "is-saved" : ""} ${className}`}
      onClick={onClick}
      aria-pressed={saved}
      aria-label={saved ? "Remove from wishlist" : "Save to wishlist"}
      title={saved ? "Remove from wishlist" : "Save to wishlist"}
    >
      {/* <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path
          d="M12 21s-7.5-4.6-9.6-9.1C1 8.7 2.7 5 6.2 5c2 0 3.2 1 3.8 2 .6-1 1.8-2 3.8-2 3.5 0 5.2 3.7 3.8 6.9C19.500 16.400 12 21 12 21z"
          fill={saved ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg> */}
      <svg
        viewBox="0 0 24 24"
        width="20"
        height="20"
        aria-hidden="true"
        focusable="false"
        style={{ overflow: "visible" }}
      >
        <path
          d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"
          fill={saved ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}
