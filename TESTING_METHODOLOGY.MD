# SANWARIYAS — Complete Testing Methodology

> **What needs YOU (cannot be automated here):** Cashfree sandbox credentials (Part 6), a real browser incl. an iPhone/Android phone (Parts 4, 8, 9, 11), a real email inbox with Resend configured for that address (Part 7.2), and a staging environment with a copy of your data (Parts 2, 12, 13). Everything else below has automated coverage in Part 1.

Use this document after ALL changes have been applied to a **staging copy** (never test first on production).
Work through the parts in order. Tick each box; record failures with the step number.

Legend: **[A]** automated · **[M]** manual · **[I]** integration · **[E]** end-to-end

---

## Part 0A — After copying files into the project (do this first) [A]

Copy/paste mistakes are the most likely failure, so check before anything else:
1. [ ] `cd server && npx vitest run tests/clientIntegrity.test.js` → 3 passed. A failure names the exact file and missing export.
2. [ ] `cd client && npx next build` → "Compiled successfully". An "Export … doesn't exist in target module" error means a file in `client/src` is an older version: re-copy the file named in the error.
3. [ ] Each file must contain ONLY that file's code. Service-worker code (`self.addEventListener`) belongs only in `client/public/sw.js`. If a page suddenly shows no content or a strange build error, open the file and compare its first and last lines with the delivered file.
4. [ ] Blank lines/line endings are irrelevant; what matters is that the live (uncommented) code matches. If you keep the old version commented out above the new code, make sure the new code is complete and the file ends properly.

## Part 0 — Environment and safety checklist [M]

- [ ] Use a staging database (a copy of production data) and Cashfree **sandbox** credentials.
- [ ] `server/.env`: `ZOHO_ENABLED=false`, `ZOHO_PUSH_ORDERS=false`. Confirm no outbound Zoho calls appear in server logs during every test below.
- [ ] Take a MongoDB backup (`mongodump`) before starting. Keep it until sign-off.
- [ ] Rotate any credential that was ever shared in a zip/chat (Cashfree, Resend, R2, Zoho, VAPID private key).
- [ ] Use two customer accounts (A, B), one admin, and two browsers (or one normal + one private window).
- [ ] Prepare: one product with a 5-piece set (e.g. M1 L1 XL2 XXL1), one with a 4-piece set, one legacy piece-based product, one Indian address (Rajasthan), one other-state address, one international address (e.g. Germany).

---

## Part 1 — Automated tests [A]

### 1.1 Server (Node 18+; MongoDB binary available to `mongodb-memory-server`)

```bash
cd server
npm ci
npx vitest run                      # all suites
npx vitest run tests/setInventory.test.js   # one suite
```

If your machine cannot download the MongoDB test binary, install MongoDB 6/7 locally and run:
`MONGOMS_SYSTEM_BINARY=/path/to/mongod MONGOMS_VERSION=7.0.34 npx vitest run`

Expected: **16 files, 210 tests, all passing.** Coverage map:

| Suite | Covers |
|---|---|
| `Gst.test.js`, `orderGst.test.js`, `paymentGst.test.js` | GST engine, invoice numbering, payment amount match |
| `quantityRules.test.js` | legacy piece rules (unchanged) |
| `addressBook.test.js`, `internationalCheckout.test.js` | addresses, countries, LUT export, webhook idempotency |
| `orderStock.test.js` | stock deducted once on repeated payment |
| `setInventory.test.js` | 4/5-piece sets, missing sizes, Excel preview/commit/rollback, colour stock, concurrency, cancellation restore, low-stock alert |
| `setInventoryRoutes.test.js` | admin-only endpoints, template download, multipart upload |
| `shippingGst.test.js` | GSTIN, shipping rates, chargeable weight, quote flow, GST on shipping, audit log immutability |
| `pushLogout.test.js` | login, logout with refresh cookie / without it (expired or valid token) / forged token, stale-session token, env-admin logout, account switching, expired endpoints, other users untouched, service-worker guard rules |
| `clientIntegrity.test.js` | **run this after pasting files.** Every named import in `client/src` must be exported by its target file (catches "Export X doesn't exist in target module"), no service-worker code may sit inside app files, and `sw.js` + `push-guard.js` must be wired together. Set `CLIENT_ROOT=/path/to/client` to check another copy |
| `shippingRoutes.test.js` | shipping endpoint access control, admin rate/settings management + audit, full quote flow over HTTP, admin/customer notifications, payable order amount, GST reconciliation with awkward paise |
| `stockReservation.test.js` | holds at order time, release on failure/cancel/expiry, retry re-hold, payment after expiry, legacy products unchanged |
| `inventoryConsistency.test.js` | size-wise/colour-wise/piece totals stay equal through import, order, pay, cancel, expiry, edit, overwrite, rollback and export; 12-way oversell race; duplicate confirmations; cancelled-then-paid; auto-cancel releases holds; low-stock alert rules and cooldown |
| `storefrontFeatures.test.js` | wishlist, cart sync, secure order link + email, inventory export round-trip, invoice PDF text |

Invoice PDF tests need `pdftotext` (poppler-utils); they are skipped automatically if it is missing — install it (`apt install poppler-utils`) so they run.

### 1.2 Client

```bash
cd client
npm ci
npx eslint .       # expected: 0 NEW errors. 4 pre-existing "Date.now() during render" errors exist in
                   # my-orders/page.js, ContactLogPanel.js, InquiryTable.js (files not changed by this work)
npx next build     # expected: "Compiled successfully", routes listed incl. /wishlist, /order-view/[token],
                   # /operations-center/shipping, /operations-center/audit
```

### 1.3 Regression guard [A]
- [ ] Re-run Part 1.1 after any later change. Never edit an existing test to make it pass; fix the code.

---

## Part 2 — Data migration and startup checks [M]

No destructive migration is required: all new fields are optional with defaults.

1. [ ] Start the server against the staging DB. Expect no schema errors in the log.
2. [ ] Open an OLD order (created before the update) in My Orders and in Admin → it renders; invoice downloads.
3. [ ] Open an OLD product page: it still uses the legacy piece-based quantity box.
4. [ ] `db.products.countDocuments({ "setConfigs.0": { $exists: true } })` = 0 before the first import.
5. [ ] Admin → Shipping: first visit seeds the rate rows (36 India states/UTs + countries). All rows show **Demo values** and are **not live**.

---

## Part 3 — Excel import / export [M][I]

### 3.1 Template
- [ ] Admin → Products → Colour-wise Inventory → *Import from Excel* → *Download template*. Opens with sheets **Set Composition**, **Colour Stock**, **Read Me**.

### 3.2 Valid import
1. Edit the template with a real SKU (the product must already exist): set A, sizes M1 L1 XL2 XXL1; colours Pink 20, Red 12, Black 8.
2. Upload → **Preview import**. Expect: no errors; rows show *New*; nothing saved yet.
3. **Confirm import**. Expect: product card shows composition chips `M × 1, L × 1, XL × 2, XXL × 1 (5 pieces per set)`, Pink 20 / Red 12 / Black 8, totals 100/60/40 pieces, Black = **Low Stock** (default level 10).
4. Check Mongo: `Product.stock` = 200 (derived), no second stock counter.

### 3.3 Invalid files (each must show row-level errors and block Confirm)
- [ ] Composition adds up to 3 or 6 pieces → "must contain 4 or 5 pieces".
- [ ] Unknown SKU → "SKU not found".
- [ ] Same size twice for one set; same colour twice.
- [ ] Available Sets = `abc`, `-1`, `2.5`, blank.
- [ ] Colour stock for a set with no composition.
- [ ] Image reference that matches no image of the product.
- [ ] File renamed `.xlsx` but not Excel; missing sheet; >5 MB.

### 3.4 No silent overwrite
- [ ] Re-upload with Pink = 99. Preview marks it **Changes stock** and shows the overwrite checkbox. Confirm WITHOUT ticking → Pink stays 20. Repeat WITH ticking → Pink = 99.

### 3.5 Rollback
- [ ] *Recent imports* → **Roll back** → previous values return. Place and pay a small order first, then roll back: the sold sets are NOT restored (expected).
- [ ] A second rollback of the same import is refused.

### 3.6 Export [I]
- [ ] Click **Download inventory (Excel)**. Sheets: Read Me, Set Composition, Colour Stock, Size-wise Stock (derived), Product Totals, Legacy Products.
- [ ] Numbers equal the admin screen. Product Totals counts each product once.
- [ ] Upload the exported file straight back into *Import from Excel*: every row shows **No change**.
- [ ] Log in as a customer and call `GET /api/inventory/export` → 403; without login → 401.

---

## Part 4 — Customer ordering [M][E]

### 4.1 Product page
- [ ] One listing per product (not per colour). Colour chips show sets available; sold-out colour is disabled.
- [ ] Choosing a colour shows ONLY that colour's images; switching back to a colour with no images shows the normal gallery.
- [ ] Composition card and "Sizes you will receive" update with the number of sets.
- [ ] Dispatch badge "Dispatch Within 24–48 Hours" shows on cards and page; it disappears when all colours are out of stock or when the admin unticks it on the product.
- [ ] Share: on mobile the native share sheet opens with `/products/<slug>`; on desktop the link is copied with a toast.
- [ ] Heart: logged-out click goes to login and returns; logged-in toggles; refresh keeps it; admin accounts get no wishlist.

### 4.2 Minimum order = 2 sets in total
- [ ] 1 set of product A (4 pcs) + 1 set of product B (5 pcs), different categories → cart shows **2 sets · 9 pieces**; checkout enabled.
- [ ] Only 1 set in the cart → checkout disabled with "Minimum order is 2 sets in total".
- [ ] Pink 1 + Red 1 of the same product → valid.
- [ ] Legacy product: 5 pieces alone is blocked; 5 + 1 set of a set-product is valid; 7 pieces rejected (multiples of 5).
- [ ] Buy Now with 1 set is refused (needs 2); with 2 sets works.

### 4.3 Stock limits
- [ ] Ask for more sets than available → inline error, Add disabled.
- [ ] Add 5, add 5 again when only 8 exist → "You already have 5 in your cart".
- [ ] **Stock hold:** open the product in two browsers; with only 2 sets of a colour left, browser 1 places the order (stops at the payment step), browser 2 then tries the same colour → message "no longer available / only N sets available". Closing the payment popup and waiting longer than `SET_RESERVATION_MINUTES` (default 30; set it to 1 on staging to test) returns the sets: browser 2 can now order them.
- [ ] Tamper test (browser dev tools / curl): send `pieces`, a different `colour`, a fake `setId`, or `pricePerPiece` to `POST /api/orders` → server ignores/rejects; order stores server values.

### 4.4 Cart refresh [M][I]
1. Put Red ×5 in the cart. In admin set Red to 2 sets and change the price.
2. Cart → **Refresh cart**. Expect messages for stock and price, nothing changed yet.
3. **Keep my cart as it is** → cart unchanged. Refresh again → **Apply updates** → qty becomes 2, price updated, composition refreshed.
4. Make a colour out of stock → message "no longer offered / out of stock"; applying removes the line only on request.
5. Press **Proceed to checkout** with a stale cart → the review panel appears instead of checkout.

### 4.5 Wishlist dashboard
- [ ] Dashboard → Wishlist tab (and `/wishlist`) lists saved items with current availability (In stock / Low stock / Out of stock), links to the product, **Remove** works.
- [ ] Account B never sees A's items. `POST /api/wishlist/<id>` with a body `userId` of another user still affects only the caller.

---

## Part 5 — Checkout, GST, shipping [M][I][E]

### 5.1 GSTIN
- [ ] Tick "I have a GSTIN", enter `27AAPFU0939F1ZV` (valid test number) → order places; invoice shows `GSTIN: 27AAPFU0939F1ZV`, name/address if entered.
- [ ] Enter `27AAPFU0939F1ZX` (bad check digit) → Pay button disabled client-side; direct API call returns 400.
- [ ] Leave unticked → invoice shows `GSTIN: URP`.
- [ ] Delivery address on the invoice/order is unchanged by the GST details. GST amounts identical with and without GSTIN.

### 5.2 Shipping (Admin → Shipping)
1. [ ] **Settings**: shipping OFF (default). Checkout behaves exactly as before (no shipping row).
2. [ ] **India rates**: pick Rajasthan, set *Fixed rate*, base ₹100 for 1 kg, ₹50 per extra kg, tick **Live**, Save.
3. [ ] Turn shipping ON. Checkout to Rajasthan with 4 kg of goods: summary shows **Product subtotal**, **Shipping ₹250**, **GST** (on goods + shipping), **Total** as separate rows.
4. [ ] Hand-check: GST = rate × (goods + shipping); total matches the order, invoice, Cashfree amount and the confirmation email.
5. [ ] A state whose row is not Live (still demo) → "Contact for Shipping Quote"; **Place order is disabled**; Total shows "Pending shipping quote".
6. [ ] Chargeable weight: a 1.2 kg cart is charged as 1.5 kg (0.5 kg slab).
7. [ ] International: configure Germany as Live → charges apply and GST stays zero-rated (LUT export). An unconfigured country → manual quote.

### 5.3 Manual quote flow
1. [ ] Customer (as A): **Request shipping quote** (add a note). Status: requested.
   - [ ] Admin sees a "Shipping quote requested" notification (bell, and push if enabled). Clicking the same cart again does NOT create a second notification.
2. [ ] Admin → Shipping → *Quote requests*: enter amount, currency (for non-INR also the INR amount), delivery estimate, validity → **Send quote**.
   - [ ] The customer receives a "Your shipping quote is ready" notification.
3. [ ] Customer: **Check for update** → sees amount, delivery estimate, validity; **Approve**.
4. [ ] Total now appears; pay normally. Order stores shipping method "quote" with the quote details.
5. [ ] Negative tests: change cart quantity or address after approval → "cart or address changed, request a new quote"; wait past validity (or set `validUntil` in the past) → "expired"; account B cannot read/approve A's quote; declined quote cannot be used; a paid/used quote cannot be reused.

### 5.3b Low-stock alerts
- [ ] Set a product's low-stock level (Colour-wise Inventory → "Low stock when a colour has N sets or fewer"). Place orders until one colour crosses it → ONE notification "Colour low in stock" naming product, SKU, colour and set, linking to Products.
- [ ] Cancel and re-order so it crosses again within 24 h → **no second alert** (cooldown `LOW_STOCK_ALERT_COOLDOWN_HOURS`, default 24; `0` = alert every crossing).
- [ ] Reaching 0 sends a separate "Colour out of stock" alert. A different colour of the same product alerts independently. An admin-typed stock change that crosses the level alerts too.
- [ ] Filter the admin screen by "Low stock" / "Out of stock" and by colour to see what needs replenishing.

### 5.4 Admin audit [I]
- [ ] Admin → Audit Log shows entries for: stock changes, colour add/delete, imports, product create/update/delete, order status updates, shipping settings/rate/quote changes. Details show before/after.
- [ ] No passwords, OTPs, tokens or payment secrets appear anywhere in the details.
- [ ] No API exists to edit/delete audit entries: `PUT/DELETE /api/audit/...` → 404; the model rejects updates (covered by automated test).

---

## Part 6 — Payments (Cashfree SANDBOX) [I][E]

Cannot be fully automated without credentials. Execute manually:

1. [ ] **Success**: pay with a sandbox success method. The payment popup opens **on the site** (popup mode). After payment: "Confirming your payment" → "Payment confirmed" → order page shows Paid. Check server log: paid status came from `/payments/verify` or the webhook, not from the browser.
2. [ ] **Failure**: use a sandbox failure card/UPI → modal shows "Payment failed" with *Try again*. Order remains unpaid; stock unchanged.
3. [ ] **Cancel**: close the popup → "Payment not completed", order saved, pay again from My Orders works.
4. [ ] **Pending**: simulate a delayed status → modal shows "Payment is still pending"; later webhook marks it paid; stock deducted once.
5. [ ] **Popup unsupported / blocked**: if Cashfree refuses `_modal` for your account, the flow falls back automatically to the redirect page (the safest supported experience). Note which happened.
6. [ ] **Webhook**: send a signed test webhook from the Cashfree dashboard → 200; send the same one twice → still one payment, one stock deduction; send with a wrong signature → rejected.
7. [ ] **Double stock deduction**: pay, then re-trigger verify/webhook → `StockMovement` shows ONE `order_sale` per line.
8. [ ] **Retry**: abandon a payment, pay again → same order, retry order id `-R<n>`, no duplicate order.
9. [ ] **Oversell race (new behaviour)**: two customers try to order the last 2 sets within seconds → the second is stopped at ORDER time with "no longer available" and is never sent to payment. A customer who pays AFTER their hold expired and after the sets were sold to someone else gets the order flagged "STOCK ALERT" (manual refund); stock never goes negative.
9b. [ ] **Hold lifecycle**: failed payment → sets return at once; cancelled popup → hold stays until it expires (default 30 min) then returns; paying after expiry re-takes the sets if still free; cancelling an unpaid order returns them; cancelling a paid order restores them once.
10. [ ] Amount check: the Cashfree amount equals order total (goods + shipping + GST).

Record in the report whether popup mode worked on your Cashfree account. The code does not assume it.

---

## Part 7 — Invoice and emails [M]

### 7.1 Invoice PDF (download from My Orders and Admin)
- [ ] Header: existing SANWARIYAS logo (round emblem, not stretched) with the wordmark **SANWARIYAS** in the logo's copper colour; no "Legal name" line anywhere.
- [ ] Mandatory GST particulars still present (seller GSTIN, invoice no/date, place of supply, HSN, tax split, totals, amount in words).
- [ ] Customer block shows GSTIN or **URP**. Shipping appears as its own row when charged.
- [ ] **Terms & Conditions** (4 points) present; a long order (30 lines) keeps them on a page without overlap.
- [ ] Legacy order (before GST) still renders.
- [ ] **Legal review needed** for: "We are not responsible for any damage to the goods after dispatch/delivery, subject to applicable law"; the "no returns/replacements" terms (consumer-law and e-commerce rules); the statement that shipping is taxed at the goods' rate (confirm with your CA); Jaipur jurisdiction wording.

### 7.2 Confirmation email (use a real inbox via staging Resend)
- [ ] After payment, the customer receives ONE email with order number, items, sets/pieces/sizes, shipping, GST, total and **View my order**.
- [ ] The link opens `/order-view/<long random token>` with order number/date, payment status, order status, items with composition, delivery, payment summary. No raw database id appears in the URL or page.
- [ ] Status on that page changes live (e.g. admin moves order to Shipped; refresh shows it).
- [ ] Tampered/short/expired token → "This link is not valid". Another customer's order cannot be reached by guessing.
- [ ] Admin notification email still arrives as before.

---

## Part 8 — Addresses and international [M]

- [ ] Address form → Country is a visible **dropdown** on desktop AND mobile (iOS Safari/Android Chrome).
- [ ] Choose Germany → labels change to Postleitzahl (PLZ) and "State / Province / Region"; phone country code not forced to +91; saves; the order shows Germany.
- [ ] Choose United States → "ZIP Code", "State". Choose India → state dropdown, PIN code, +91; existing Indian addresses still work.
- [ ] Changing country clears the previously chosen state.

---

## Part 9 — Push notifications (needs HTTPS or localhost) [M][I]

1. [ ] Browser 1: log in as customer A, allow notifications. Trigger an order notification (admin changes A's order status) → notification appears.
2. [ ] **Logout (normal)** in browser 1, then trigger another → **nothing appears**.
3. [ ] **Logout with cookies blocked** (the reported bug): in DevTools delete the `refreshToken` cookie, wait >10 min (or expire the access token), then click Logout → server log shows the device removed; trigger a notification → nothing appears.
4. [ ] **Offline logout**: go offline, log out, go online, open the site → pending release is retried; no notifications.
5. [ ] **Account switching**: log in as A (subscribe), log out, log in as B in the same browser. Notification for A → not shown; for B → shown once.
6. [ ] Admin notification (new inquiry) reaches the admin browser only.
7. [ ] Expired endpoint: unsubscribe the browser from site settings, trigger a notification → server log removes the dead endpoint; other users' subscriptions remain (`db.pushsubscriptions.count()` per user).
8. [ ] Service worker update: hard-reload once after deploy so the new `sw.js` and `push-guard.js` are active.

---

## Part 10 — Security checks [A][M]

- [ ] Admin endpoints without a token → 401; with a customer token → 403: `/api/inventory/sets*`, `/api/inventory/export`, `/api/shipping/admin/*`, `/api/audit`.
- [ ] Customer A requests B's order (`GET /api/orders/<B id>`) → denied. B's quote id → 404.
- [ ] Wishlist ownership as above.
- [ ] `GET /api/orders/view/<random>` → 404 and rate-limited after 60 requests/15 min.
- [ ] Modify the checkout request in dev tools: totals, shipping, GST, stock → server recomputes; mismatch warning shown.
- [ ] Search the repo and logs for secrets: `.env` must not be committed; audit log must not contain credentials.
- [ ] `ZOHO_ENABLED=false`; no requests to `zoho` hosts in server logs.

---

## Part 11 — Responsive and browser checks [M]

Viewports: 360×740, 768×1024, 1440×900. Browsers: Chrome, Safari (iOS), Firefox.
- [ ] No horizontal scroll on: product page (colour chips, composition), cart (+refresh panel), checkout (GST box, quote box, payment popup), admin Colour-wise Inventory (tables become cards on mobile), Shipping and Audit screens, `/wishlist`, `/order-view/<token>`.
- [ ] Open the browser console on each page above: no errors (warnings from existing code are acceptable).
- [ ] Keyboard: colour chips, qty inputs, heart/share buttons reachable with Tab and have visible focus; payment modal announces status.

---

## Part 12 — End-to-end acceptance scenarios [E]

**E2E-1: Wholesale order, mixed colours, India, no GSTIN**
Admin imports set + colours → customer adds Pink ×1 and Red ×1 of product A plus 1 set of product B (4 pcs) → refresh cart (no changes) → checkout (Rajasthan, shipping live) → pay in the popup → order confirmation → email link → invoice (URP, terms, logo). Verify stock: Pink −1, Red −1, B −1; Black untouched; audit log shows import and (later) any status change.

**E2E-2: International with manual quote**
Customer saves a German address → checkout shows *Contact for Shipping Quote* → requests quote → admin prices it (EUR with INR equivalent) → customer approves → pays → invoice shows export treatment (if LUT valid) and shipping row; order stores the quote.

**E2E-3: GST customer and cancellation**
Customer with GSTIN orders → pays → admin cancels the paid order → stock restored to the same colour once; audit log records the status change.

**E2E-4: Concurrency and retries**
Two browsers race for the last sets → exactly one order is created, the other is refused at order time; the winner's payment is retried and the webhook is replayed → no negative stock, no duplicate orders, one deduction (check `StockMovement`: one `order_reserve` per line, no extra `order_sale`).

**E2E-5: Logout privacy**
Customer subscribes to push, places order, logs out (cookies blocked) → admin updates the order → no notification on that browser; logging back in resumes notifications.

---

## Part 13 — Sign-off and rollback

- [ ] All Part 1 automated tests pass; build compiled; Parts 3–12 ticked or deviations recorded.
- [ ] Optional environment variables (defaults in brackets, none are secrets): `SET_RESERVATION_MINUTES` [30], `LOW_STOCK_ALERT_COOLDOWN_HOURS` [24], `ORDER_LINK_DAYS` [14], `SET_PIECES_ALLOWED` [4,5].
- [ ] Deployment order: backup → deploy server → deploy client (hard-refresh once for the service worker) → run Part 2 smoke steps on production → switch shipping ON only after reviewing every rate you want live.
- [ ] Rollback plan: redeploy previous server/client builds. New data is additive; set-based products can be returned to legacy by rolling back the import batch (Admin → Recent imports). Shipping can be switched OFF instantly (Admin → Shipping → Settings) to restore the old no-shipping checkout.