"use client";

import { useEffect, useState } from "react";
import { checkProductsAvailability } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";

// Combine cards mounted together. No token or price cache survives the request.
const pending = new Map();
function load(token, ids) {
  let batch = pending.get(token);
  if (!batch) {
    const unique = new Set();
    const promise = Promise.resolve().then(async () => {
      pending.delete(token);
      const data = await checkProductsAvailability([...unique], token);
      return new Map(data.prices.map((row) => [row._id, row]));
    });
    batch = { unique, promise };
    pending.set(token, batch);
  }
  for (const id of ids) batch.unique.add(id);
  return batch.promise;
}

export function useProductPrices(ids, revision = 0) {
  const { token, authChecking, isAuthenticated } = useAuth();
  const access = !authChecking && isAuthenticated ? token : null;
  const key = [...new Set(ids.filter(Boolean))].sort().join(",");
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!access || !key) return;
    let current = true;
    load(access, key.split(",")).then(
      prices => { if (current) setState({ access, key, prices, revision }); },
      () => { if (current) setState({ access, key, revision, failed: true }); },
    );
    return () => { current = false; };
  }, [access, key, revision]);
  const ready = access && key && state?.access === access &&
    state.key === key && state.revision === revision;
  return {
    prices: ready ? state.prices : undefined,
    pending: Boolean(authChecking || (access && key && !ready)),
    failed: Boolean(ready && state.failed),
  };
}

export function useProductPrice(product) {
  const { isAuthenticated } = useAuth();
  const { prices, pending } = useProductPrices([product._id]);
  const data = prices?.get(product._id);
  return {
    price: Number.isFinite(data?.price) ? data : null,
    message: pending ? "Loading prices…" : isAuthenticated ?
      "Price unavailable. Please refresh." : "Sign in to see prices",
  };
}
