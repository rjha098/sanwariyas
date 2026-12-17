// FILE: client/src/lib/shopConfig.js
// ONE switch for the online-shopping part of the site (Shop link, Cart icon).
//
//   client/.env :  NEXT_PUBLIC_ENABLE_SHOP=true     -> Shop + Cart + Cashfree checkout visible
//                  (missing / false)                -> website works as an inquiry-only site
//
// Pages /products, /cart, /checkout always exist; this flag only decides whether
// the menu shows the links to them. NEXT_PUBLIC_* values are baked in at build
// time, so restart `npm run dev` (or rebuild) after changing it.
export const SHOP_ENABLED = process.env.NEXT_PUBLIC_ENABLE_SHOP === "true";