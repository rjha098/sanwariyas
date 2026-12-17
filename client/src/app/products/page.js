// FILE: client/src/app/products/page.js
// PURPOSE: PRODUCTS LISTING PAGE — shown at URL "/products"

"use client";

import { Suspense, useState, useEffect, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
// import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import ShopProductCard from "@/components/shop/ShopProductCard";
import { ProductGridSkeleton } from "@/components/ui/LoadingSkeleton";
import { fetchProducts, fetchProductCategories } from "@/lib/api";
import { redirect } from "next/navigation";
import { SHOP_ENABLED } from "@/lib/shopConfig";
import "./shop-catalog.css";

const FABRICS = ["Cotton", "Georgette", "Silk", "Rayon", "Mixed"];

function ProductsContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [pagination, setPagination] = useState({});
  const [loading, setLoading] = useState(true);

  const [activeCategory, setActiveCategory] = useState(
    searchParams.get("category") || "",
  );
  const [activeFabric, setActiveFabric] = useState(
    searchParams.get("fabric") || "",
  );
  // Uses the existing `search` query parameter of GET /products.
  const [activeSearch, setActiveSearch] = useState(
    searchParams.get("search") || "",
  );
  const [searchInput, setSearchInput] = useState(
    searchParams.get("search") || "",
  );
  const [page, setPage] = useState(1);

  const loadCategories = useCallback(async () => {
    try {
      const data = await fetchProductCategories();
      setCategories(data.categories || []);
    } catch {}
  }, []);

  const loadProducts = useCallback(async (cat, fab, pg, q) => {
    setLoading(true);
    try {
      const data = await fetchProducts({
        category: cat || undefined,
        fabric: fab || undefined,
        search: q || undefined,
        page: pg,
        limit: 12,
      });
      setProducts(data.products || []);
      setPagination(data.pagination || {});
    } catch {
      setProducts([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    const cat = searchParams.get("category") || "";
    const fab = searchParams.get("fabric") || "";
    const q = searchParams.get("search") || "";
    setActiveCategory(cat);
    setActiveFabric(fab);
    setActiveSearch(q);
    setSearchInput(q);
    setPage(1);
    loadProducts(cat, fab, 1, q);
  }, [searchParams, loadProducts]);

  const updateFilters = (cat, fab, q = activeSearch) => {
    const params = new URLSearchParams();
    if (cat) params.set("category", cat);
    if (fab) params.set("fabric", fab);
    if (q) params.set("search", q);
    router.push("/products?" + params.toString());
  };

  const handleCategoryChange = (cat) => updateFilters(cat, activeFabric);
  const handleFabricChange = (fab) => updateFilters(activeCategory, fab);
  const handleSearchSubmit = (e) => {
    e.preventDefault();
    updateFilters(activeCategory, activeFabric, searchInput.trim());
  };
  const handleSearchClear = () => {
    setSearchInput("");
    updateFilters(activeCategory, activeFabric, "");
  };

  const handlePageChange = (newPage) => {
    setPage(newPage);
    loadProducts(activeCategory, activeFabric, newPage, activeSearch);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const hasFilters = Boolean(activeCategory || activeFabric || activeSearch);

  return (
    <>
      <div className="sw-page sw-page-enter pt-[72px] md:pt-[80px]">
        <header className="sw-hero">
          <div className="sw-container">
            <p className="sw-eyebrow">Wholesale Export Catalogue</p>

            {/*  SEO FIX: Enhanced B2B intent on fallback H1 */}
            <h1 className="sw-heading sw-hero__title">
              {activeCategory
                ? `Wholesale ${activeCategory}`
                : "Wholesale Ethnic Wear Manufacturer Catalog"}
            </h1>

            {pagination.total > 0 && (
              <p aria-live="polite" className="sw-hero__count">
                {pagination.total} wholesale export lots available
              </p>
            )}
            <hr className="sw-rule sw-hero__rule" />
          </div>
        </header>

        <main id="main-content" className="min-h-screen">
          <div className="sw-container pb-16">
            {/* Search + filters */}
            <div className="sw-toolbar">
              <form
                role="search"
                aria-label="Search wholesale products"
                onSubmit={handleSearchSubmit}
                className="sw-search"
              >
                <svg
                  className="sw-search__icon"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search by name or category"
                  aria-label="Search wholesale products"
                  maxLength={80}
                  className="sw-input"
                />
                <button type="submit" className="sw-btn sw-btn--primary">
                  Search
                </button>
              </form>

              {/* Categories */}
              <nav
                aria-label="Wholesale Product Categories"
                role="group"
                className="sw-chiprow"
              >
                <button
                  type="button"
                  onClick={() => handleCategoryChange("")}
                  aria-pressed={!activeCategory}
                  title="View All Wholesale Ethnic Wear"
                  className={`sw-chip ${!activeCategory ? "is-active" : ""}`}
                >
                  All Categories
                </button>
                {categories.map((cat) => (
                  <button
                    type="button"
                    key={cat}
                    onClick={() => handleCategoryChange(cat)}
                    aria-pressed={activeCategory === cat}
                    title={`Filter by Wholesale ${cat}`}
                    className={`sw-chip ${activeCategory === cat ? "is-active" : ""}`}
                  >
                    {cat}
                  </button>
                ))}
              </nav>

              {/* Fabrics */}
              <nav
                aria-label="Wholesale Fabric Filters"
                role="group"
                className="sw-chiprow"
              >
                <span className="sw-filter-label">Filter by Fabric:</span>
                <button
                  type="button"
                  onClick={() => handleFabricChange("")}
                  aria-pressed={!activeFabric}
                  title="Any Fabric"
                  className={`sw-chip sw-chip--sm ${!activeFabric ? "is-active" : ""}`}
                >
                  Any
                </button>
                {FABRICS.map((fab) => (
                  <button
                    type="button"
                    key={fab}
                    onClick={() => handleFabricChange(fab)}
                    aria-pressed={activeFabric === fab}
                    title={`Filter wholesale products by ${fab} fabric`}
                    className={`sw-chip sw-chip--sm ${activeFabric === fab ? "is-active" : ""}`}
                  >
                    {fab}
                  </button>
                ))}
              </nav>

              {hasFilters && (
                <div className="sw-active-filters">
                  <span>Showing results for</span>
                  {activeSearch && (
                    <button
                      type="button"
                      onClick={handleSearchClear}
                      className="sw-badge"
                      aria-label={`Remove search filter ${activeSearch}`}
                    >
                      “{activeSearch}” ✕
                    </button>
                  )}
                  {activeCategory && (
                    <button
                      type="button"
                      onClick={() => handleCategoryChange("")}
                      className="sw-badge"
                      aria-label={`Remove category filter ${activeCategory}`}
                    >
                      {activeCategory} ✕
                    </button>
                  )}
                  {activeFabric && (
                    <button
                      type="button"
                      onClick={() => handleFabricChange("")}
                      className="sw-badge"
                      aria-label={`Remove fabric filter ${activeFabric}`}
                    >
                      {activeFabric} ✕
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Product Grid */}
            <section
              aria-label="Wholesale Products Grid"
              aria-live="polite"
              aria-busy={loading}
            >
              {loading ? (
                <ProductGridSkeleton count={12} />
              ) : products.length === 0 ? (
                <div role="status" className="sw-empty sw-fade-in">
                  <div className="sw-empty__icon" aria-hidden="true">
                    <svg
                      width="26"
                      height="26"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    >
                      <circle cx="11" cy="11" r="7" />
                      <path d="M20 20l-3.5-3.5" />
                    </svg>
                  </div>
                  <p className="sw-heading sw-heading--lg mb-2">
                    No matching wholesale lots found
                  </p>
                  <p className="sw-muted text-sm mb-6">
                    Try a different search or remove a filter to see more
                    designs.
                  </p>
                  <button
                    type="button"
                    onClick={() => updateFilters("", "", "")}
                    aria-label="Clear all product filters"
                    title="Clear Filters"
                    className="sw-btn sw-btn--outline"
                  >
                    Clear Filters
                  </button>
                </div>
              ) : (
                <div className="sw-grid sw-stagger">
                  {products.map((product) => (
                    <ShopProductCard key={product._id} product={product} />
                  ))}
                </div>
              )}
            </section>

            {/* Pagination */}
            {pagination.pages > 1 && (
              <nav
                aria-label="Wholesale Catalog Pagination"
                className="sw-pager"
              >
                {Array.from({ length: pagination.pages }, (_, i) => i + 1).map(
                  (pg) => (
                    <button
                      type="button"
                      key={pg}
                      onClick={() => handlePageChange(pg)}
                      aria-current={pg === page ? "page" : undefined}
                      aria-label={`Go to wholesale catalog page ${pg}`}
                      title={`Page ${pg}`}
                      className="sw-pager__btn"
                    >
                      {pg}
                    </button>
                  ),
                )}
              </nav>
            )}
          </div>
        </main>
      </div>
    </>
  );
}

export default function ProductsPage() {
  // Shop is hidden until NEXT_PUBLIC_ENABLE_SHOP=true (client/.env.local).
  if (!SHOP_ENABLED) redirect("/");

  return (
    <>
      {/* <Navbar /> */}
      <Suspense
        fallback={
          <div
            className="sw-page pt-32"
            aria-live="polite"
            aria-busy="true"
          >
            <div className="sw-container py-12">
              <ProductGridSkeleton count={12} />
            </div>
          </div>
        }
      >
        <ProductsContent />
      </Suspense>
      <Footer />
    </>
  );
}
