// FILE: client/src/components/shop/ShopProductCard.js
// PURPOSE: Shop-only product card (listing + "You May Also Like"). A visual
// variant of components/ui/ProductCard.js — the original stays untouched so
// the homepage Featured section is not affected. Same props, same login
// redirect, same JSON-LD / microdata, same Inquire behaviour.
"use client";

import NextImage from "next/image";
import { canResizePublicImage } from "@/lib/imageUrl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { getImageUrl, productPhotos } from "@/lib/imageUrl";
import { useProductPrice } from "@/hooks/useProductPrices";
import { useAuth } from "@/hooks/useAuth";
import WishlistButton from "@/components/wishlist/WishlistButton";
import DispatchBadge from "@/components/product/DispatchBadge";
import "@/components/wishlist/wishlist.css";
import "@/app/products/shop-catalog.css";

export default function ShopProductCard({ product }) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();

  const { price: pricing, message } = useProductPrice(product);
  const discount =
    pricing?.originalPrice && pricing?.originalPrice > pricing.price
      ? Math.round(
          ((pricing?.originalPrice - pricing.price) / pricing?.originalPrice) *
            100,
        )
      : null;

  // Explicitly handle Inquire to prevent nested <a> tag bugs
  const handleInquire = (e) => {
    e.preventDefault();
    e.stopPropagation();
    router.push(`/products/${product.slug}#inquiry-heading`);
  };

  const [broken,setBroken]=useState([]);
  const [loaded,setLoaded]=useState("");
  const [primary,altImageUrl]=productPhotos(product).map(u=>getImageUrl(u)).filter(u=>u&&!broken.includes(u));
  const safeImageUrl=primary||"/images/logooo.png";
  const failed=url=>setBroken(old=>old.includes(url)?old:[...old,url]);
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
            <NextImage fill sizes="(max-width: 767px) 50vw, (max-width: 1200px) 33vw, 320px" unoptimized={!canResizePublicImage(safeImageUrl)}
              src={safeImageUrl} key={safeImageUrl} onError={()=>primary&&failed(primary)}
              alt={`Wholesale ${product.name} - Jaipur Ethnic Wear`}
              className="sw-pcard__img"
              loading="lazy"
              itemProp="image"
            />
            {altImageUrl && (
              <NextImage fill sizes="(max-width: 767px) 50vw, (max-width: 1200px) 33vw, 320px" unoptimized={!canResizePublicImage(altImageUrl)}
                src={altImageUrl} key={altImageUrl} onLoad={()=>setLoaded(altImageUrl)} onError={()=>failed(altImageUrl)}
                alt=""
                aria-hidden="true"
                className={"sw-pcard__img sw-pcard__img--alt"+(loaded===altImageUrl?" is-loaded":"")}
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
                {pricing ? <div
                  className="sw-pcard__price"
                >
                  <strong>
                    <span className="sr-only">Current Price: </span>
                    <span>₹{pricing.price.toLocaleString("en-IN")}</span>
                  </strong>
                  <span className="sw-pcard__per">/ piece</span>

                  {pricing?.originalPrice &&
                    pricing?.originalPrice > pricing.price && (
                      <span className="sw-pcard__was">
                        <span className="sr-only">Original Price: </span>₹
                        {pricing?.originalPrice.toLocaleString("en-IN")}
                      </span>
                    )}
                </div> : <span className="text-sm font-semibold text-brand-rust">{message}</span>}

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
