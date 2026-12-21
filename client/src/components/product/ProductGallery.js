//file  client/src/components/product/productgallery.js
"use client";

import { useState } from "react";
import { getImageUrl } from "@/lib/imageUrl";
import { imagesForColour } from "@/lib/setRules";
import { useProductVariant } from "./ProductVariantContext";
import "@/app/products/shop-catalog.css";

export default function ProductGallery({ product }) {
  const variant = useProductVariant();

  // 1. remove  the dublicate
  const galleryImages = (product.images || []).filter(
    (img) => img !== product.image,
  );

  // 2. Selected colour with its own images: show ONLY that colour's images (never mixed).
  //    Otherwise the usual main + gallery images (strict limit of 5).
  const colourImages = variant?.colour
    ? imagesForColour(product, variant.colour).slice(0, 8)
    : [];
  const displayImages = colourImages.length
    ? colourImages
    : [product.image, ...galleryImages].filter(Boolean).slice(0, 5);

  // 3. State for Click-to-Change functionality
  const [chosenImage, setActiveImage] = useState(displayImages[0]);
  const activeImage = displayImages.includes(chosenImage)
    ? chosenImage
    : displayImages[0];

  const rawIndex = displayImages.indexOf(activeImage);
  const activeIndex = rawIndex === -1 ? 0 : rawIndex;
  const hasMany = displayImages.length > 1;

  const go = (delta) => {
    const next =
      (activeIndex + delta + displayImages.length) % displayImages.length;
    setActiveImage(displayImages[next]);
  };

  return (
    <div className="sw-gal">
      <div className="sw-gal__main">
        {/* key forces a fresh node so the CSS fade-in replays on every change */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={activeImage}
          src={getImageUrl(activeImage)}
          alt={`${product.name} view`}
          className="sw-gal__img sw-img-swap"
          decoding="async"
          fetchPriority="high"
        />
        {product.isFeatured && (
          <div className="sw-gal__feat">
            <span className="sw-badge sw-badge--gold">Featured</span>
          </div>
        )}

        {hasMany && (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              aria-label="Previous image"
              className="sw-gal__nav sw-gal__nav--prev"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              aria-label="Next image"
              className="sw-gal__nav sw-gal__nav--next"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
            <span className="sw-gal__count" aria-hidden="true">
              {activeIndex + 1} / {displayImages.length}
            </span>
          </>
        )}
      </div>

      {/* small  image  for  the  thumbnail */}
      {hasMany && (
        <div className="sw-gal__thumbs">
          {displayImages.map((img, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setActiveImage(img)}
              aria-label={`View image ${i + 1}`}
              aria-current={activeImage === img ? "true" : undefined}
              className={`sw-gal__thumb ${activeImage === img ? "is-active" : ""}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={getImageUrl(img)}
                alt={`Thumbnail ${i + 1}`}
                loading="lazy"
                decoding="async"
              />{" "}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
