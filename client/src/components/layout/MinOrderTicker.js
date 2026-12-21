// FILE: client/src/components/layout/MinOrderTicker.js
// Patli full-width running line: "Min. Order 2 Sets".
// Sirf Products aur Catalogue (lookbook) section me dikhti hai.
// Navbar ke theek neeche chipki rehti hai, text lagatar chalta rehta hai (CSS animation).

"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const TICKER_H = 28; // line ki motai (px)
const SHOW_ON = ["/products", "/lookbook"]; // kin sections me dikhani hai
const MESSAGE = "Min. Order 2 Sets";
const REPEAT = 14; // ek group me kitni baar text (badi screen ke liye kaafi)

export default function MinOrderTicker() {
  const pathname = usePathname() || "";
  const [top, setTop] = useState(80);

  const visible = SHOW_ON.some(
    (p) => pathname === p || pathname.startsWith(p + "/"),
  );

  useEffect(() => {
    if (!visible) return;

    const header = document.querySelector('header[role="banner"]');
    const measure = () => {
      if (header) setTop(Math.round(header.getBoundingClientRect().bottom));
    };
    measure();

    window.addEventListener("resize", measure);
    let ro;
    if (header && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(header);
    }

    // line ke neeche page ka content na chhupe, isliye utni jagah chhodo
    const prevPad = document.body.style.paddingTop;
    document.body.style.paddingTop = `${TICKER_H}px`;

    return () => {
      window.removeEventListener("resize", measure);
      if (ro) ro.disconnect();
      document.body.style.paddingTop = prevPad;
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      className="sw-minline"
      role="status"
      aria-label="Minimum order is 2 sets"
      style={{ top, height: TICKER_H }}
    >
      <div className="sw-minline__track" aria-hidden="true">
        {[0, 1].map((copy) => (
          <div className="sw-minline__group" key={copy}>
            {Array.from({ length: REPEAT }).map((_, i) => (
              <span className="sw-minline__item" key={i}>
                {MESSAGE}
                <span className="sw-minline__dot">✦</span>
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
