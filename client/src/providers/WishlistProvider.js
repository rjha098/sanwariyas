// FILE: client/src/providers/WishlistProvider.js
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "@/hooks/useAuth";
import { addToWishlist, fetchWishlistIds, removeFromWishlist } from "@/lib/api";

const WishlistContext = createContext(null);

export function WishlistProvider({ children }) {
  const { token, user, isAuthenticated } = useAuth();
  const owner = (token && (user?.id || user?._id)) || null;
  const [list, setList] = useState(() => ({ owner, ids: new Set() }));
  const ids = useMemo(() => list.owner === owner ? list.ids : new Set(), [list, owner]);
  const active = useRef(owner);
  const busy = useRef(new Set());
  useEffect(() => {
    active.current = owner;
    busy.current = new Set();
  }, [owner]);
  const setIds = useCallback((value) => {
    setList((prev) => {
      if (active.current !== owner) return prev;
      const current = prev.owner === owner ? prev.ids : new Set();
      return { owner, ids: typeof value === "function" ? value(current) : value };
    });
  }, [owner]);
  const isCustomer =
    isAuthenticated && user && !["admin", "staff"].includes(user.role);

  useEffect(() => {
    if (!token || !isCustomer) {
      setIds(new Set());
      return undefined;
    }
    let cancelled = false;
    fetchWishlistIds(token)
      .then((res) => {
        if (!cancelled) setIds(new Set(res.ids || []));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, isCustomer, setIds]);

  // Returns { ok, saved, message }. The server is the source of truth; the heart only flips on success.
  const toggle = useCallback(
    async (productId) => {
      if (!token || !isCustomer) return { ok: false, needsLogin: true };
      // Finish only this account's request, even if another account toggles the same item.
      const pending = busy.current;
      if (active.current !== owner || pending.has(productId)) return { ok: false };
      pending.add(productId);
      try {
        const saved = !ids.has(productId);
        if (saved) await addToWishlist(token, productId);
        else await removeFromWishlist(token, productId);
        if (pending !== busy.current) return { ok: false };
        setIds((prev) => {
          const next = new Set(prev);
          if (saved) next.add(productId);
          else next.delete(productId);
          return next;
        });
        return { ok: true, saved };
      } catch (err) {
        return {
          ok: false,
          message:
            err.response?.data?.message || "Could not update your wishlist.",
        };
      } finally {
        pending.delete(productId);
      }
    },
    [token, isCustomer, ids, owner, setIds],
  );

  const value = useMemo(
    () => ({
      has: (id) => ids.has(id),
      toggle,
      count: ids.size,
      enabled: Boolean(isCustomer),
      setIds,
    }),
    [ids, toggle, isCustomer, setIds],
  );
  return (
    <WishlistContext.Provider value={value}>
      {children}
    </WishlistContext.Provider>
  );
}

export const useWishlist = () =>
  useContext(WishlistContext) || {
    has: () => false,
    toggle: async () => ({ ok: false }),
    count: 0,
    enabled: false,
    setIds: () => {},
  };
