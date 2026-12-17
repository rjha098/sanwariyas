// FILE: client/src/components/product/ProductVariantContext.js
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { hasSets, findColour, findSet } from "@/lib/setRules";

const VariantContext = createContext(null);

const pickColour = (set, preferred) => {
  const colours = set?.colours || [];
  const kept = preferred && findColour(set, preferred);
  if (kept) return kept.colour;
  return (colours.find((c) => c.availableSets > 0) || colours[0])?.colour || "";
};

export function ProductVariantProvider({ product, children }) {
  const sets = useMemo(() => product?.setConfigs || [], [product]);
  const [setId, setSetIdState] = useState(
    () =>
      (sets.find((s) => s.colours.some((c) => c.availableSets > 0)) || sets[0])
        ?.setId || "",
  );
  const [colour, setColour] = useState(() =>
    pickColour(
      (sets.find((s) => s.colours.some((c) => c.availableSets > 0)) ||
        sets[0]) ??
        null,
      "",
    ),
  );

  const setSetId = useCallback(
    (next) => {
      setSetIdState(next);
      setColour((prev) => pickColour(findSet(product, next), prev));
    },
    [product],
  );

  const value = useMemo(() => {
    const set = findSet(product, setId);
    return {
      product,
      set,
      setId,
      colour,
      colourRow: findColour(set, colour),
      setSetId,
      setColour,
    };
  }, [product, setId, colour, setSetId]);

  if (!hasSets(product)) return children;
  return (
    <VariantContext.Provider value={value}>{children}</VariantContext.Provider>
  );
}

// null when the product is not sold by set/colour (legacy products) or outside a provider.
export const useProductVariant = () => useContext(VariantContext);
