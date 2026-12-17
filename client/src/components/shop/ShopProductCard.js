// FILE: client/src/components/shop/ShopProductCard.js
// PURPOSE: Shop-only product card (listing + "You May Also Like"). A visual
// variant of components/ui/ProductCard.js — the original stays untouched so
// the homepage Featured section is not affected. Same props, same login
// redirect, same JSON-LD / microdata, same Inquire behaviour.
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { getImageUrl } from "@/lib/imageUrl";
import { useAuth } from "@/hooks/useAuth";
import WishlistButton from "@/components/wishlist/WishlistButton";
import DispatchBadge from "@/components/product/DispatchBadge";
import "@/components/wishlist/wishlist.css";
import "@/app/products/shop-catalog.css";

export default function ShopProductCard({ product }) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();

  const discount =
    product.originalPrice && product.originalPrice > product.price
      ? Math.round(
          ((product.originalPrice - product.price) / product.originalPrice) *
            100,
        )
      : null;

  // Explicitly handle Inquire to prevent nested <a> tag bugs
  const handleInquire = (e) => {
    e.preventDefault();
    e.stopPropagation();
    router.push(`/products/${product.slug}#inquiry-heading`);
  };

  const safeImageUrl = getImageUrl(product.image || product.images?.[0]);
  // Optional second photo: cross-fades in on hover (purely visual).
  const altImage = (product.images || []).find(
    (img) => img && img !== product.image && img !== product.images?.[0],
  );
  const altImageUrl = altImage ? getImageUrl(altImage) : null;

  return (
    <article itemScope itemType="https://schema.org/Product" className="h-full">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org/",
            "@type": "Product",
            name: product.name,
            description: product.shortDescription || product.description,
            image: safeImageUrl.startsWith("http")
              ? safeImageUrl
              : `https://sanwariyas.com${safeImageUrl}`,
            brand: { "@type": "Brand", name: "SANWARIYAS" },
            offers: {
              "@type": "Offer",
              priceCurrency: "INR",
              price: Number(product.price),
              availability: "https://schema.org/InStock",
              itemCondition: "https://schema.org/NewCondition",
              url: product.slug
                ? `https://sanwariyas.com/products/${product.slug}`
                : undefined,
              seller: {
                "@type": "Organization",
                name: "SANWARIYAS",
              },
            },
          }).replace(/</g, "\\u003c"),
        }}
      />
      <Link
        href={
          isAuthenticated
            ? `/products/${product.slug}`
            : `/login?mode=signin&redirect=/products/${product.slug}`
        }
        className="sw-pcard-link group"
        aria-label={`View wholesale details for ${product.name} - Ethnic Wear Manufacturer`}
      >
        <div className="sw-pcard">
          {/* Image */}
          <div className="sw-pcard__media">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={safeImageUrl}
              alt={`Wholesale ${product.name} - Jaipur Ethnic Wear`}
              className="sw-pcard__img"
              loading="lazy"
              itemProp="image"
            />
            {altImageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={altImageUrl}
                alt=""
                aria-hidden="true"
                className="sw-pcard__img sw-pcard__img--alt"
                loading="lazy"
              />
            )}

            <div className="sw-pcard__badges">
              <span className="sw-badge sw-badge--dark">
                <span className="sr-only">Requirement: </span>Min: 2 Sets
              </span>
              {discount && (
                <span className="sw-badge sw-badge--gold">
                  <span className="sr-only">Discount: </span>
                  {discount}% Off
                </span>
              )}
            </div>

            {product.isFeatured && (
              <div className="sw-pcard__feat">
                <span className="sw-badge sw-badge--gold">
                  <span className="sr-only">Status: </span>Featured
                </span>
              </div>
            )}

            <div className="wl-card-pos">
              <WishlistButton productId={product._id} slug={product.slug} />
            </div>

            <span aria-hidden="true" className="sw-pcard__cta">
              View Export Lot
            </span>
          </div>

          {/* Details */}
          <div className="sw-pcard__body">
            <div className="sw-pcard__meta">
              {product.category ? (
                <p className="sw-pcard__cat">
                  <span className="sr-only">Category: </span>
                  {product.category}
                </p>
              ) : (
                <span />
              )}
              {product.fabric && (
                <span className="sw-pcard__fabric">{product.fabric}</span>
              )}
            </div>

            <h3 itemProp="name" className="sw-pcard__title">
              {product.name}
            </h3>
            <DispatchBadge product={product} />

            <p itemProp="description" className="sw-pcard__desc">
              {product.shortDescription || product.description}
            </p>

            <div className="sw-pcard__foot">
              <p className="sw-pcard__label">Wholesale Price</p>
              <div className="sw-pcard__row">
                <div
                  itemProp="offers"
                  itemScope
                  itemType="https://schema.org/Offer"
                  className="sw-pcard__price"
                >
                  <strong>
                    <span className="sr-only">Current Price: </span>
                    <span itemProp="price" content={String(product.price)}>
                      ₹{(product.price || 0).toLocaleString("en-IN")}
                    </span>
                    <span
                      itemProp="priceCurrency"
                      content="INR"
                      className="sr-only"
                    >
                      INR
                    </span>
                  </strong>
                  <span className="sw-pcard__per">/ piece</span>

                  {product.originalPrice &&
                    product.originalPrice > product.price && (
                      <span className="sw-pcard__was">
                        <span className="sr-only">Original Price: </span>₹
                        {product.originalPrice.toLocaleString("en-IN")}
                      </span>
                    )}
                </div>

                <button
                  type="button"
                  onClick={handleInquire}
                  className="sw-pcard__inquire"
                >
                  Inquire
                </button>
              </div>
            </div>
          </div>
        </div>
      </Link>
    </article>
  );
}
