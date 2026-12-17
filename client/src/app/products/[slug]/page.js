// FILE: client/src/app/products/[slug]/page.js
// PURPOSE: INDIVIDUAL PRODUCT PAGE — /products/[slug]

import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
// import Navbar from "@/components/layout/Navbar";
import ProductGallery from "@/components/product/ProductGallery";
import Footer from "@/components/layout/Footer";
import InquiryForm from "@/components/ui/InquiryForm";
import AddToCartBox from "@/components/product/AddToCartBox";
import { ProductVariantProvider } from "@/components/product/ProductVariantContext";
import ShopProductCard from "@/components/shop/ShopProductCard";
import { fetchProductBySlug, fetchProducts } from "@/lib/api";
import { getImageUrl } from "@/lib/imageUrl";
import WishlistButton from "@/components/wishlist/WishlistButton";
import ShareButton from "@/components/wishlist/ShareButton";
import DispatchBadge from "@/components/product/DispatchBadge";
import "@/components/wishlist/wishlist.css";
import "../shop-catalog.css";

const BASE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://sanwariyas.com";

export async function generateMetadata({ params }) {
  try {
    const resolvedParams = await params;
    const { product } = await fetchProductBySlug(resolvedParams.slug);

    const rawDesc = product.shortDescription || product.description || "";
    const cleanDesc = rawDesc
      ? rawDesc.slice(0, 110) + "..."
      : "Premium wholesale ethnic wear.";
    const enhancedDesc = `Source wholesale ${product.name} direct from our Jaipur manufacturing facility. ${cleanDesc}`;

    const ogImage = product.image
      ? getImageUrl(product.image)
      : "/images/og-products.png";

    return {
      title:
        product.metaTitle ||
        `${product.name} | Wholesale Ethnic Wear Manufacturer`,
      description: product.metaDescription || enhancedDesc,
      alternates: { canonical: `${BASE_URL}/products/${product.slug}` },
      openGraph: {
        title: `${product.name} | SANWARIYAS Wholesale Export`,
        description: product.metaDescription || enhancedDesc,
        url: `${BASE_URL}/products/${product.slug}`,
        siteName: "SANWARIYAS Ethnic Luxury",
        images: [
          {
            url: ogImage,
            width: 800,
            height: 1067,
            alt: `Wholesale ${product.name} Manufacturer`,
          },
        ],
        locale: "en_IN",
        type: "website",
      },
      twitter: {
        card: "summary_large_image",
        title: `${product.name} | B2B Wholesale`,
        description: product.metaDescription || enhancedDesc,
        images: [ogImage],
      },
      robots: { index: true, follow: true, "max-image-preview": "large" },
    };
  } catch {
    return { title: "Product Not Found | SANWARIYAS" };
  }
}

export async function generateStaticParams() {
  try {
    const data = await fetchProducts({ limit: 100 });
    return (data.products || []).map((p) => ({ slug: p.slug }));
  } catch {
    return [];
  }
}

export default async function ProductDetailPage({ params }) {
  let product;
  try {
    const resolvedParams = await params;
    const data = await fetchProductBySlug(resolvedParams.slug);
    product = data.product;
  } catch (err) {
    if (err.response?.status === 404) notFound();
    return (
      <>
        {/* <Navbar /> */}
        <main className="min-h-screen bg-[#FAF7F0] flex items-center justify-center px-4 pt-32 pb-20">
          <div className="text-center max-w-md">
            <h1 className="font-display text-2xl text-[#392A21] mb-3">
              Unable to load this product
            </h1>
            <p className="font-sans text-sm text-[#76543E]">
              Network Error. Please check your internet connection and try
              again.
            </p>
          </div>
        </main>
        <Footer />
      </>
    );
  }

  const combinedSchema = [
    {
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.name,
      description: product.description,
      image: [product.image, ...(product.images || [])],
      sku: product.slug,
      category: product.category,
      url: `${BASE_URL}/products/${product.slug}`,
      brand: { "@type": "Brand", name: "SANWARIYAS" },
      offers: {
        "@type": "Offer",
        url: `${BASE_URL}/products/${product.slug}`,
        price: product.price,
        priceCurrency: "INR",
        availability: product.isAvailable
          ? "https://schema.org/InStock"
          : "https://schema.org/OutOfStock",
        seller: { "@type": "Organization", name: "SANWARIYAS Ethnic Luxury" },
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: `${BASE_URL}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Wholesale Catalog",
          item: `${BASE_URL}/products`,
        },
        ...(product.category
          ? [
              {
                "@type": "ListItem",
                position: 3,
                name: product.category,
                item: `${BASE_URL}/products?category=${encodeURIComponent(product.category)}`,
              },
            ]
          : []),
        {
          "@type": "ListItem",
          position: product.category ? 4 : 3,
          name: product.name,
          item: `${BASE_URL}/products/${product.slug}`,
        },
      ],
    },
  ];

  const discount = product.originalPrice
    ? Math.round(
        ((product.originalPrice - product.price) / product.originalPrice) * 100,
      )
    : null;

  // Related products — same category first, filled up with other
  // available products if the category doesn't have enough on its own.
  // Fetched server-side so this shows up immediately, no client loading
  // spinner, and it's part of the same SEO-friendly page render.
  let relatedProducts = [];
  try {
    const relatedData = await fetchProducts({
      category: product.category,
      limit: 9,
    });
    relatedProducts = (relatedData.products || []).filter(
      (p) => p._id !== product._id,
    );

    if (relatedProducts.length < 4) {
      const fallbackData = await fetchProducts({ limit: 12 });
      const alreadyShown = new Set([
        product._id,
        ...relatedProducts.map((p) => p._id),
      ]);
      const extras = (fallbackData.products || []).filter(
        (p) => !alreadyShown.has(p._id),
      );
      relatedProducts = [...relatedProducts, ...extras];
    }

    relatedProducts = relatedProducts.slice(0, 8);
  } catch {
    // Related products are a nice-to-have — if this fetch fails for any
    // reason, the main product page should still render fine without it.
    relatedProducts = [];
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(combinedSchema).replace(/</g, "\\u003c"),
        }}
      />
      {/* <Navbar /> */}

      {/* ── Breadcrumb bar ── */}
      <div className="sw-crumbs pt-24 pb-3">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <nav
            aria-label="Breadcrumb"
            className="font-sans text-xs text-[#FAF7F0]/60"
          >
            <ol className="flex items-center gap-2 list-none p-0 m-0 flex-wrap">
              <li>
                <Link href="/">Home</Link>
              </li>
              <li aria-hidden="true">›</li>
              <li>
                <Link href="/products">Wholesale Catalog</Link>
              </li>
              <li aria-hidden="true">›</li>
              {product.category && (
                <>
                  <li>
                    <Link href={`/products?category=${product.category}`}>
                      {product.category}
                    </Link>
                  </li>
                  <li aria-hidden="true">›</li>
                </>
              )}
              <li>
                <span aria-current="page" className="text-[#FAF7F0]">
                  {product.name}
                </span>
              </li>
            </ol>
          </nav>
        </div>
      </div>

      {/* ── Main content ── */}
      <main id="main-content" className="sw-page sw-page-enter">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
          {/* ── Top 2-column grid ── */}
          <ProductVariantProvider product={product}>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14">
              {/* LEFT — Image gallery */}
              <div className="lg:col-span-5 relative">
                <ProductGallery product={product} />
              </div>

              {/* RIGHT — Product info */}
              <div className="lg:col-span-7 flex flex-col space-y-6">
                <div>
                  {/* Category link */}
                  {product.category && (
                    <Link
                      href={`/products?category=${product.category}`}
                      className="inline-block mb-3 sw-pdp-cat"
                    >
                      <span className="sr-only">Category: </span>
                      {product.category}
                    </Link>
                  )}

                  {/* Product name */}
                  <h1 className="sw-pdp-title">{product.name}</h1>
                  <div
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "center",
                      flexWrap: "wrap",
                      marginTop: 12,
                    }}
                  >
                    <DispatchBadge product={product} />
                    <span
                      style={{
                        marginLeft: "auto",
                        display: "inline-flex",
                        gap: 8,
                      }}
                    >
                      <WishlistButton
                        productId={product._id}
                        slug={product.slug}
                      />
                      <ShareButton name={product.name} slug={product.slug} />
                    </span>
                  </div>
                </div>

                {/* MOQ + Price block */}
                <div className="sw-panel sw-panel--pad space-y-4">
                  {/* MOQ badge */}
                  <div className="sw-badge" style={{ padding: "6px 14px" }}>
                    <span>Minimum Order:&nbsp;</span>
                    <strong className="text-[#392A21]">2 Sets</strong>
                  </div>

                  {/* Price row */}
                  <div className="flex items-baseline gap-3 flex-wrap">
                    <span className="sw-eyebrow">Wholesale Price:</span>
                    <span className="sw-pdp-price">
                      <span className="sr-only">Current Price: </span>₹
                      {product.price.toLocaleString("en-IN")}
                      <span className="text-sm font-sans text-[#76543E] font-medium ml-1">
                        / piece
                      </span>
                    </span>
                    {product.originalPrice && (
                      <div className="flex items-center gap-2 ml-2">
                        <span className="font-sans text-lg text-[#76543E]/60 line-through">
                          ₹{product.originalPrice.toLocaleString("en-IN")}
                        </span>
                        <span className="sw-badge sw-badge--gold">
                          {discount}% OFF
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Smart Set Calculator */}
                <div className="w-full">
                  <AddToCartBox product={product} />
                </div>

                {/* Short description */}
                {product.shortDescription && (
                  <p className="sw-pdp-quote">{product.shortDescription}</p>
                )}

                {/* Fabric + Occasion */}
                {(product.fabric || product.occasion) && (
                  <dl className="sw-panel sw-panel--pad sw-spec">
                    {product.fabric && (
                      <div>
                        <dt>Fabric Spec</dt>
                        <dd>{product.fabric}</dd>
                      </div>
                    )}
                    {product.occasion && (
                      <div>
                        <dt>Target Market</dt>
                        <dd>{product.occasion}</dd>
                      </div>
                    )}
                  </dl>
                )}

                {/* Tags */}
                {product.tags?.length > 0 && (
                  <ul
                    aria-label="Product Characteristics"
                    className="sw-tagrow"
                  >
                    {product.tags.map((tag) => (
                      <li key={tag}>{tag}</li>
                    ))}
                  </ul>
                )}

                {/* Divider */}
                <div aria-hidden="true" className="sw-orn my-2">
                  ✦
                </div>

                {/* Inquiry form */}
                <section
                  aria-labelledby="inquiry-heading"
                  className="sw-panel sw-panel--pad"
                  style={{ boxShadow: "var(--sw-shadow-md)" }}
                >
                  <h2
                    id="inquiry-heading"
                    className="sw-heading sw-heading--lg mb-1"
                  >
                    Request Wholesale Quote
                  </h2>
                  <p className="sw-muted text-xs mb-6">
                    Submit your bulk requirements below. Our export desk replies
                    within 24 hours.
                  </p>
                  <InquiryForm
                    productId={product._id}
                    productName={product.name}
                  />
                </section>

                {/* ── Manufacturing Details / Main Description ── */}
                <section
                  aria-labelledby="description-heading"
                  className="sw-panel sw-panel--pad mt-4"
                  style={{ boxShadow: "none" }}
                >
                  <h2
                    id="description-heading"
                    className="sw-heading sw-heading--md mb-3"
                  >
                    Manufacturing Details
                  </h2>
                  <hr className="sw-rule mb-4" />

                  <div className="font-sans text-sm text-[#392A21] leading-relaxed whitespace-pre-wrap break-words">
                    {product.description}
                  </div>
                </section>
              </div>
            </div>
          </ProductVariantProvider>

          {/* ── Related Products ── */}
          {relatedProducts.length > 0 && (
            <section
              aria-labelledby="related-products-heading"
              className="mt-16 lg:mt-20"
            >
              <div className="flex items-center gap-4 mb-8">
                <hr className="sw-rule flex-1" />
                <h2
                  id="related-products-heading"
                  className="sw-heading sw-heading--lg text-center whitespace-nowrap"
                >
                  You May Also Like
                </h2>
                <hr className="sw-rule flex-1" />
              </div>
              <div className="sw-grid">
                {relatedProducts.map((relatedProduct) => (
                  <ShopProductCard
                    key={relatedProduct._id}
                    product={relatedProduct}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      </main>

      <Footer />
    </>
  );
}
