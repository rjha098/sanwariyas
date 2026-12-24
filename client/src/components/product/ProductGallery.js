//file  client/src/components/product/productgallery.js
"use client";

import NextImage from "next/image";
import { canResizePublicImage } from "@/lib/imageUrl";
import { useState, useRef } from "react";
import { getImageUrl, productPhotos } from "@/lib/imageUrl";
import { useProductVariant } from "./ProductVariantContext";
import "@/app/products/shop-catalog.css";

export default function ProductGallery({ product }) {
  const variant = useProductVariant();
  const zoom = useRef(null);
  const [enlarge, setEnlarge] = useState(false);
  const [direct, setDirect] = useState([]);

  const [failed,setFailed]=useState([]);
  const displayImages=productPhotos(variant?.product||product,variant?.colour).filter(p=>!failed.includes(p)).slice(0,variant?.colour?8:5);
  const [chosenImage, setActiveImage] = useState(displayImages[0]);
  const activeImage = displayImages.includes(chosenImage)
    ? chosenImage
    : displayImages[0];

  if(!activeImage)return <p>Image unavailable for this selection.</p>;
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
        <NextImage fill unoptimized loading="eager"
          key={activeImage}
          src={getImageUrl(activeImage)} onError={()=>setFailed(old=>old.includes(activeImage)?old:[...old,activeImage])}
          alt={`${product.name} view`}
          className="sw-gal__img sw-img-swap"
          decoding="async"
          fetchPriority="high"
        />
        <button type="button" className="sw-gal__zoom" aria-haspopup="dialog"
          onClick={() => {setEnlarge(true); zoom.current.showModal();}}>
          View full size
        </button>
        <dialog className="sw-gal__dialog" ref={zoom} aria-label="Full size product image"
          onClose={() => setEnlarge(false)}>
          <button type="button" onClick={() => zoom.current.close()}>Close</button>
          {enlarge && <div className="sw-gal__pan" tabIndex={0} role="region" aria-label="Scroll to inspect fabric">
            {/* Native dimensions allow keyboard and touch panning without a second encoding. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img key={activeImage} src={getImageUrl(activeImage)} alt={product.name + " full size"} />
          </div>}
        </dialog>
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
              <NextImage fill sizes="(max-width: 767px) 18vw, 120px" unoptimized={direct.includes(img) || !canResizePublicImage(getImageUrl(img))}
                src={getImageUrl(img)} onError={()=>{
                  if (!direct.includes(img) && canResizePublicImage(getImageUrl(img))) setDirect(old=>[...old,img]);
                  else setFailed(old=>old.includes(img)?old:[...old,img]);
                }}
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
