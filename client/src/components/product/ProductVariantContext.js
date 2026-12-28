// FILE: client/src/components/product/ProductVariantContext.js
"use client";

import {
  createContext,
  useRef,
  useEffect,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import {fetchProductBySlug,syncCartLines} from "@/lib/api";
import { findColour, findSet } from "@/lib/setRules";

const VariantContext = createContext(null);

const pickColour = (set, preferred) => {
  const colours = set?.colours || [];
  const kept = preferred && findColour(set, preferred);
  if (kept?.canOrder) return kept.colour;
  return (colours.find((c) => c.canOrder) || colours[0])?.colour || "";
};

export function ProductVariantProvider({ product: initial, children }) {
  const [live,setLive]=useState(null);
  const product=live || initial;
  useEffect(()=>{
    let active=true, busy=false;
    async function refresh(){
      if(!active || busy || document.hidden)return;
      busy=true;
      try {
        const result=await fetchProductBySlug(initial.slug);
        if(!result?.product || result.product._id!==initial._id)throw Error("Product changed");
        if(active)setLive(result.product);
      } catch {
        if(active)setLive({...initial,isAvailable:false,canOrder:false});
      } finally {busy=false}
    }
    const timer=setInterval(refresh,30000);
    window.addEventListener("focus",refresh);
    window.addEventListener("pageshow",refresh);
    return ()=>{
      active=false;
      clearInterval(timer);
      window.removeEventListener("focus",refresh);
      window.removeEventListener("pageshow",refresh);
    };
  },[initial]);
  const sets = useMemo(() => product?.setConfigs || [], [product]);
  const [setId, setSetIdState] = useState(
    () =>
      (sets.find((s) => s.colours.some((c) => c.canOrder)) || sets[0])
        ?.setId || "",
  );
  const [colour, setColour] = useState(() =>
    pickColour(
      (sets.find((s) => s.colours.some((c) => c.canOrder)) ||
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


  return (
    <VariantContext.Provider value={value}>{children}</VariantContext.Provider>
  );
}

// null when the product is not sold by set/colour (legacy products) or outside a provider.
export const useProductVariant = () => useContext(VariantContext);

export function useQuantityCheck(token,product,toast) {
  const [inFlight, setInFlight] = useState(null);
  const pending=useRef(null);
  const selected=useProductVariant();
  const id=product?._id;
  const checkScope = useMemo(() => ({ token, id, set: selected?.setId, colour: selected?.colour }),
    [token, id, selected?.setId, selected?.colour]);
  useEffect(() => () => { pending.current = null; }, [checkScope]);
  const check=async line=>{
    if(!token || !id || pending.current)return false;
    const key=Symbol();
    pending.current=key;
    setInFlight(checkScope);
    try {
      const report=await syncCartLines(token,[{
        productId:id,price:product.price,bulkDiscountTiers:product.bulkDiscountTiers,...line
      }]);
      if(pending.current!==key)return false;
      const item=report?.lines?.[0];
      if(item?.status==="ok" && item.productId===id)return true;
      toast.error(item?.messages?.[0] || "Availability changed. Refresh this product.");
    } catch {
      if(pending.current===key)toast.error("Could not check availability. Please try again.");
    } finally {
      if(pending.current===key){
        pending.current=null;
        setInFlight(null);
      }
    }
    return false;
  };
  return { checking: inFlight === checkScope, check };
}
