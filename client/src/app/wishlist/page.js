// FILE: client/src/app/wishlist/page.js
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import WishlistPanel from "@/components/wishlist/WishlistPanel";
import "@/components/wishlist/wishlist.css";

export default function WishlistPage() {
  const router = useRouter();
  const { isAuthenticated, authChecking } = useAuth();
  useEffect(() => {
    if (!authChecking && !isAuthenticated)
      router.replace("/login?mode=signin&redirect=/wishlist");
  }, [authChecking, isAuthenticated, router]);
  if (!isAuthenticated) return null;
  return (
    <main className="sw-page pt-32 pb-20 px-4">
      <div className="wl-page">
        <h1
          className="font-display text-3xl text-brand-african"
          style={{ marginBottom: 20 }}
        >
          My Wishlist
        </h1>
        <WishlistPanel />
      </div>
    </main>
  );
}
