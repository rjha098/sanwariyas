// FILE: client/src/components/wishlist/ShareButton.js
"use client";

import { useToast } from "@/hooks/useToast";
import "./wishlist.css";

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
};

// Shares the product's real page address: the phone's share sheet where supported, otherwise copies the link.
export default function ShareButton({ name, slug, className = "" }) {
  const toast = useToast();
  const onClick = async () => {
    const url = `${window.location.origin}/products/${slug}`;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${name} — SANWARIYAS`,
          text: `${name} — wholesale ethnic wear from SANWARIYAS`,
          url,
        });
        return;
      } catch (err) {
        if (err?.name === "AbortError") return; // the person closed the share sheet
      }
    }
    const copied = await copyText(url);
    if (copied) toast.success("Product link copied.");
    else
      toast.error(
        "Could not copy the link. Please copy it from the address bar.",
      );
  };
  return (
    <button
      type="button"
      className={`wl-btn wl-btn--share ${className}`}
      onClick={onClick}
      aria-label={`Share ${name}`}
      title="Share this product"
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path
          d="M4 12v7a1 1 0 001 1h14a1 1 0 001-1v-7M16 6l-4-4-4 4M12 2v13"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
