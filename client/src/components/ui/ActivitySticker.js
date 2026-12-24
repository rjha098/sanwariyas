// "use client";

// import { useEffect, useLayoutEffect, useRef, useState } from "react";
// import { watchActivity } from "@/lib/illustrativeActivity.mjs";
// import styles from "./ActivitySticker.module.css";

// // Prefer the gap between support buttons. Lift above controls and product
// // details if necessary, or give up the slot until the viewport changes.
// function placeSticker(node) {
//   const avoid = [
//     "header",
//     ".sw-minline",
//     ".sw-pcard__body",
//     ".sw-pcard__badges",
//     ".sw-pcard__feat",
//     ".lb-cat-body",
//     ".lbx-body",
//     ".lbx-badge",
//     ".lb-fab",
//     ".sw-calc__actions",
//     "button:not(.lb-cat-card,.lbx-thumb)",
//     "input",
//     "select",
//     "textarea",
//     "a:not(.sw-pcard-link)",
//     "[role=button]",
//     ":focus-visible:not(body)",
//   ].join(",");
//   let frame;
//   function place() {
//     const area = node.getBoundingClientRect();
//     const base = area.bottom + Number(node.dataset.lift || 0);
//     let bottom = base;
//     const edges = [];
//     for (const el of document.querySelectorAll(avoid)) {
//       if (
//         node.contains(el) ||
//         el.closest('#sw-mobile-menu[aria-hidden="true"]')
//       )
//         continue;
//       const r = el.getBoundingClientRect();
//       if (
//         r.width &&
//         r.height &&
//         r.top < base + 8 &&
//         r.bottom > window.innerHeight * 0.4 &&
//         r.left < area.right + 6 &&
//         r.right > area.left - 6 &&
//         getComputedStyle(el).visibility !== "hidden"
//       )
//         edges.push(r);
//     }
//     for (const r of edges.sort((a, b) => b.bottom - a.bottom)) {
//       if (bottom > r.top - 8 && bottom - area.height < r.bottom + 8)
//         bottom = r.top - 8;
//     }
//     const fits =
//       bottom - area.height > Math.max(112, window.innerHeight * 0.42);
//     const lift = fits ? base - bottom : 0;
//     node.dataset.lift = String(lift);
//     node.dataset.fits = String(fits);
//     node.style.setProperty("--lift", lift + "px");
//   }
//   const queue = () => {
//     cancelAnimationFrame(frame);
//     frame = requestAnimationFrame(place);
//   };
//   place();
//   const resize = new ResizeObserver(queue);
//   resize.observe(document.body);
//   resize.observe(node);
//   window.addEventListener("scroll", queue, { passive: true });
//   window.addEventListener("resize", queue);
//   return () => {
//     resize.disconnect();
//     window.removeEventListener("scroll", queue);
//     window.removeEventListener("resize", queue);
//     cancelAnimationFrame(frame);
//   };
// }

// export default function ActivitySticker({ eligible }) {
//   const service = useRef(null);
//   const anchor = useRef(null);
//   const [display, setDisplay] = useState(null);
//   useEffect(() => {
//     if (!eligible || service.current) return;
//     service.current = watchActivity((cycle) => {
//       setDisplay((old) => {
//         if (!cycle) return old?.open ? { ...old, open: false } : old;
//         if (
//           old?.open &&
//           old.cycle.start === cycle.start &&
//           old.cycle.updated === cycle.updated
//         )
//           return old;
//         return { cycle, open: true };
//       });
//     });
//   }, [eligible]);
//   useEffect(
//     () => () => {
//       service.current?.stop();
//       service.current = null;
//     },
//     [],
//   );

//   const open = Boolean(eligible && display?.open);
//   useLayoutEffect(() => {
//     if (open) return placeSticker(anchor.current);
//   }, [open]);

//   if (!eligible || !display) return null;
//   const { cycle } = display;
//   return (
//     <aside
//       className={styles.anchor}
//       ref={anchor}
//       aria-label="Illustrative Activity"
//       data-open={open}
//       aria-hidden={!open}
//       inert={!open}
//     >
//       <div
//         className={styles.card}
//         onAnimationEnd={(event) => {
//           if (!open && event.target === event.currentTarget)
//             setDisplay((old) => (old?.open ? old : null));
//         }}
//       >
//         <div className={styles.face}>
//           <svg
//             className={styles.flower}
//             viewBox="0 0 52 56"
//             fill="none"
//             aria-hidden="true"
//           >
//             <g stroke="#a47741" strokeWidth="1.15" strokeLinecap="round">
//               <path d="M24 50V28M24 46Q18 37 8 36M24 48Q30 39 40 37" />
//               <path
//                 d="M22 44Q9 46 5 33Q17 32 22 44ZM26 46Q30 34 43 34Q39 47 26 46Z"
//                 fill="#aaa16b"
//               />
//               <path
//                 d="M24 33Q13 27 12 16Q20 17 24 24Q28 17 36 16Q35 27 24 33Z"
//                 fill="#e8b38b"
//               />
//               <path d="M24 30Q13 21 24 7Q35 21 24 30Z" fill="#ae563c" />
//               <path
//                 d="M24 33Q10 33 6 21Q19 22 24 33ZM24 33Q29 22 42 21Q38 33 24 33Z"
//                 fill="#d4825a"
//               />
//             </g>
//             <path fill="#fce6af" d="M24 14q-5 7 0 12q5-5 0-12" />
//             <path
//               className={styles.star}
//               fill="#b38735"
//               d="M42 1Q42 9 49 10Q42 11 42 19Q41 11 34 10Q41 9 42 1Z"
//             />
//             <circle cx="9" cy="11" r="1.7" fill="#c69646" />
//           </svg>
//           <div className={styles.copy}>
//             <span className={styles.number} key={cycle.updated}>
//               {cycle.value}
//             </span>
//             <span className={styles.label}>People Discovering SANWARIYAS</span>
//           </div>
//           <button
//             type="button"
//             aria-label="Dismiss illustrative activity"
//             onClick={() => service.current?.dismiss()}
//           >
//             <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
//               <path
//                 d="M3 3l10 10M13 3L3 13"
//                 fill="none"
//                 stroke="currentColor"
//                 strokeWidth="1.6"
//                 strokeLinecap="round"
//               />
//             </svg>
//           </button>
//         </div>
//       </div>
//     </aside>
//   );
// }

"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { watchActivity } from "@/lib/illustrativeActivity.mjs";
import styles from "./ActivitySticker.module.css";

// Prefer the gap between support buttons. Lift above controls and product
// details if necessary, or give up the slot until the viewport changes.
function placeSticker(node) {
  const avoid = [
    "header",
    ".sw-minline",
    ".sw-pcard__body",
    ".sw-pcard__badges",
    ".sw-pcard__feat",
    ".lb-cat-body",
    ".lbx-body",
    ".lbx-badge",
    ".lb-fab",
    ".sw-calc__actions",
    "button:not(.lb-cat-card,.lbx-thumb)",
    "input",
    "select",
    "textarea",
    "a:not(.sw-pcard-link)",
    "[role=button]",
    ":focus-visible:not(body)",
  ].join(",");
  let frame;
  function place() {
    const area = node.getBoundingClientRect();
    const base = area.bottom + Number(node.dataset.lift || 0);
    let bottom = base;
    const edges = [];
    for (const el of document.querySelectorAll(avoid)) {
      if (
        node.contains(el) ||
        el.closest('#sw-mobile-menu[aria-hidden="true"]')
      )
        continue;
      const r = el.getBoundingClientRect();
      if (
        r.width &&
        r.height &&
        r.top < base + 8 &&
        r.bottom > window.innerHeight * 0.4 &&
        r.left < area.right + 6 &&
        r.right > area.left - 6 &&
        getComputedStyle(el).visibility !== "hidden"
      )
        edges.push(r);
    }
    for (const r of edges.sort((a, b) => b.bottom - a.bottom)) {
      if (bottom > r.top - 8 && bottom - area.height < r.bottom + 8)
        bottom = r.top - 8;
    }
    const fits =
      bottom - area.height > Math.max(112, window.innerHeight * 0.42);
    const lift = fits ? base - bottom : 0;
    node.dataset.lift = String(lift);
    node.dataset.fits = String(fits);
    node.style.setProperty("--lift", lift + "px");
  }
  const queue = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  };
  place();
  const resize = new ResizeObserver(queue);
  resize.observe(document.body);
  resize.observe(node);
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", queue);
  return () => {
    resize.disconnect();
    window.removeEventListener("scroll", queue);
    window.removeEventListener("resize", queue);
    cancelAnimationFrame(frame);
  };
}

const HEADS = [
  { bg: "#f3d2bd", hair: "#3b2118", top: "#a8473a" },
  { bg: "#e6dcc0", hair: "#22160f", top: "#8a7445" },
  { bg: "#f1c9cf", hair: "#4a2a1c", top: "#b0526b" },
];

function Head({ bg, hair, top }) {
  return (
    <svg className={styles.head} viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" fill={bg} />
      <circle cx="20" cy="16" r="10" fill={hair} />
      <path d="M6 40q1-12 14-12t14 12z" fill={top} />
      <ellipse cx="20" cy="18" rx="7" ry="8" fill="#d99a73" />
      <path d="M12.5 17q0-9 8-9t7 8q-7 0-10-5q-1 4-5 6z" fill={hair} />
    </svg>
  );
}

export default function ActivitySticker({ eligible }) {
  const service = useRef(null);
  const anchor = useRef(null);
  const [display, setDisplay] = useState(null);
  useEffect(() => {
    if (!eligible || service.current) return;
    service.current = watchActivity((cycle) => {
      setDisplay((old) => {
        if (!cycle) return old?.open ? { ...old, open: false } : old;
        if (
          old?.open &&
          old.cycle.start === cycle.start &&
          old.cycle.updated === cycle.updated
        )
          return old;
        return { cycle, open: true };
      });
    });
  }, [eligible]);
  useEffect(
    () => () => {
      service.current?.stop();
      service.current = null;
    },
    [],
  );

  const open = Boolean(eligible && display?.open);
  useLayoutEffect(() => {
    if (open) return placeSticker(anchor.current);
  }, [open]);

  if (!eligible || !display) return null;
  const { cycle } = display;

  return (
    <aside
      className={styles.anchor}
      ref={anchor}
      aria-label="Illustrative Activity"
      data-open={open}
      aria-hidden={!open}
      inert={!open}
    >
      <div
        className={styles.card}
        onAnimationEnd={(event) => {
          if (!open && event.target === event.currentTarget)
            setDisplay((old) => (old?.open ? old : null));
        }}
      >
        <div className={styles.face}>
          <div className={styles.heads}>
            {HEADS.map((h) => (
              <Head key={h.bg} {...h} />
            ))}
          </div>
          <div className={styles.copy}>
            <span className={styles.title}>
              <b className={styles.number} key={cycle.updated}>
                {cycle.value}
              </b>{" "}
              People
            </span>
            <span className={styles.label}>discovering SANWARIYAS</span>
            {/* <span className={styles.badge}>Illustrative figure</span> */}
          </div>
          <button
            type="button"
            aria-label="Dismiss illustrative activity"
            onClick={() => service.current?.dismiss()}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M3 3l10 10M13 3L3 13"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </aside>
  );
}
