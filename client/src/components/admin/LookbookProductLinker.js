//File :- client\src\components\admin\LookbookProductLinker.js

"use client";

import NextImage from "next/image";
import { useEffect, useRef, useState } from "react";

import { fetchAdminCatalogues, fetchAdminCatalogue } from "@/lib/lookbookApi";

import {
  searchLookbookProducts,
  previewLookbookProduct,
  linkLookbookProduct,
} from "@/lib/lookbookProductApi";

const FIELD =
  "w-full rounded-lg border border-[#DCCBB2] bg-white px-3 py-2 text-sm text-brand-coffee outline-none focus:border-[#B89B65] disabled:opacity-60";

const PANEL = "rounded-xl border border-[#DCCBB2] bg-brand-cream p-4";

const errorMessage = (error) =>
  error?.response?.data?.message || error?.message || "Something went wrong.";

const verifyResponse = (response) => {
  if (!response?.success) {
    throw new Error(response?.message || "Request failed.");
  }

  return response;
};

export default function LookbookProductLinker({ token }) {
  const [catalogues, setCatalogues] = useState([]);
  const [catalogueId, setCatalogueId] = useState("");
  const [items, setItems] = useState([]);
  const [itemId, setItemId] = useState("");

  const [query, setQuery] = useState("");
  const [products, setProducts] = useState([]);
  const [productId, setProductId] = useState("");

  const [preview, setPreview] = useState(null);

  const [description, setDescription] = useState("");
  const [updateDescription, setUpdateDescription] = useState(false);

  const [confirmed, setConfirmed] = useState(false);

  const [loadingCatalogues, setLoadingCatalogues] = useState(Boolean(token));

  const [loadingItems, setLoadingItems] = useState(false);

  const [searching, setSearching] = useState(false);

  const [loadingPreview, setLoadingPreview] = useState(false);

  const [saving, setSaving] = useState(false);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [refreshKey, setRefreshKey] = useState(0);

  const saveLock = useRef(false);
  const mounted = useRef(false);

  const [session, setSession] = useState(token);
  if (session !== token) {
    setSession(token);
    setCatalogues([]);
    setLoadingCatalogues(Boolean(token));
    setItems([]);
    setLoadingItems(Boolean(token && catalogueId));
    setItemId("");
    setProductId("");
    setQuery("");
    setProducts([]);
    setSearching(false);
    setPreview(null);
    setConfirmed(false);
    setDescription("");
    setUpdateDescription(false);
    setLoadingPreview(false);
  }

  const selectedItem = items.find((item) => item._id === itemId);

  const selectedProduct = products.find((product) => product._id === productId);

  const previewMatches =
    preview?.product?._id === productId && preview?.lookbook?._id === itemId;

  const canSave =
    Boolean(token) &&
    Boolean(catalogueId) &&
    Boolean(itemId) &&
    Boolean(productId) &&
    previewMatches &&
    !preview?.alreadyLinked &&
    confirmed &&
    !saving &&
    !loadingPreview &&
    !loadingItems &&
    !searching &&
    (!updateDescription || Boolean(description.trim()));

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  // LOAD CATALOGUES

  useEffect(() => {
    if (!token) return;

    let active = true;

    fetchAdminCatalogues(token)
      .then(verifyResponse)
      .then((response) => {
        if (!active) return;

        setCatalogues(response.catalogues || []);
      })
      .catch((error) => {
        if (active) {
          setError(errorMessage(error));
        }
      })
      .finally(() => {
        if (active) {
          setLoadingCatalogues(false);
        }
      });

    return () => {
      active = false;
    };
  }, [token, refreshKey]);

  // LOAD APPROVED CATALOGUE IMAGES

  useEffect(() => {
    let active = true;

    if (!token || !catalogueId) return;

    fetchAdminCatalogue(token, catalogueId)
      .then(verifyResponse)
      .then((response) => {
        if (!active) return;

        const approved = (response.items || []).filter(
          (item) =>
            item.cropRequired &&
            item.pageType === "product" &&
            item.cropStatus === "approved" &&
            Boolean(item.full),
        );

        setItems(approved);
      })
      .catch((error) => {
        if (active) {
          setError(errorMessage(error));
        }
      })
      .finally(() => {
        if (active) {
          setLoadingItems(false);
        }
      });

    return () => {
      active = false;
    };
  }, [token, catalogueId, refreshKey]);

  // PRODUCT SEARCH

  useEffect(() => {
    const controller = new AbortController();

    const value = query.trim();

    if (!token || !value) return;

    const timer = setTimeout(async () => {
      try {
        const response = verifyResponse(
          await searchLookbookProducts(token, value, controller.signal),
        );

        if (controller.signal.aborted) return;

        setProducts(response.products || []);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(errorMessage(error));
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 400);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, query]);

  // LOAD LINKING PREVIEW

  useEffect(() => {
    const controller = new AbortController();

    if (!token || !catalogueId || !itemId || !productId) {
      return;
    }

    previewLookbookProduct(
      token,
      catalogueId,
      itemId,
      productId,
      controller.signal,
    )
      .then(verifyResponse)
      .then((response) => {
        if (controller.signal.aborted) return;

        setPreview(response);

        setDescription(response.lookbook?.description || "");
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(error));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingPreview(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [token, catalogueId, itemId, productId, refreshKey]);

  const resetReview = () => {
    setConfirmed(false);
    setPreview(null);
    setDescription("");
    setUpdateDescription(false);
    setLoadingPreview(false);
    setError("");
    setNotice("");
  };

  const startSearch = (value) => {
    if (query === value) return;
    setProducts([]);
    setSearching(Boolean(token && value.trim()));
    setQuery(value);
  };

  const changeCatalogue = (id) => {
    if (saveLock.current) return;

    resetReview();
    setCatalogueId(id);
    setLoadingItems(Boolean(token && id));
    setItems([]);
    setItemId("");
    setProductId("");
    startSearch("");
  };

  const changeItem = (id) => {
    if (saveLock.current) return;

    resetReview();
    setItemId(id);
    setProductId("");

    const item = items.find((entry) => entry._id === id);

    startSearch(item?.extractedDetails?.productCode || item?.styleNumber || "");
  };

  const changeQuery = (value) => {
    if (saveLock.current) return;

    resetReview();
    setProductId("");
    startSearch(value);
  };

  const changeProduct = (id) => {
    if (saveLock.current) return;

    if (id === productId) return;

    resetReview();
    setProductId(id);
    setLoadingPreview(Boolean(token && catalogueId && itemId && id));
  };

  const refresh = () => {
    if (saveLock.current) return;

    resetReview();
    setItemId("");
    setProductId("");
    startSearch("");
    setLoadingCatalogues(Boolean(token));
    setLoadingItems(Boolean(token && catalogueId));
    setItems([]);
    setRefreshKey((previous) => previous + 1);
  };

  const save = async () => {
    if (!canSave || saveLock.current) return;

    saveLock.current = true;

    setSaving(true);
    setError("");
    setNotice("");

    try {
      const response = verifyResponse(
        await linkLookbookProduct(token, catalogueId, itemId, {
          productId,
          confirmed: true,
          updateDescription,
          description,
          expectedUpdatedAt: preview.product.updatedAt,
        }),
      );

      if (!mounted.current) return;

      setConfirmed(false);

      setNotice(response.message || "Product image saved successfully.");

      setPreview((previous) => ({
        ...previous,
        alreadyLinked: true,
        linkedImage: response.image,
        product: {
          ...previous.product,
          ...(response.product || {}),
        },
      }));
    } catch (error) {
      if (mounted.current) {
        setError(errorMessage(error));
        setConfirmed(false);
      }
    } finally {
      saveLock.current = false;

      if (mounted.current) {
        setSaving(false);
      }
    }
  };

  if (!token) return null;

  return (
    <section
      className="lb-panel"
      aria-label="Lookbook product gallery integration"
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-brand-coffee">
            Add Lookbook Image to Product
          </h3>

          <p className="mt-1 text-sm text-[#96795F]">
            Transfer approved catalogue images into your existing product
            gallery.
          </p>
        </div>

        <button
          type="button"
          disabled={saving || loadingCatalogues}
          onClick={refresh}
          className="lb-btn lb-btn--sm"
        >
          Refresh Catalogues
        </button>
      </div>

      <div className={`${PANEL} grid gap-4 sm:grid-cols-2`}>
        <label>
          <span className="mb-2 block text-sm font-medium">
            Select Catalogue
          </span>

          <select
            value={catalogueId}
            disabled={saving || loadingCatalogues}
            onChange={(event) => changeCatalogue(event.target.value)}
            className={FIELD}
          >
            <option value="">
              {loadingCatalogues ? "Loading catalogues..." : "Select catalogue"}
            </option>

            {catalogues.map((catalogue) => (
              <option key={catalogue._id} value={catalogue._id}>
                {catalogue.title || catalogue.name || catalogue._id}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span className="mb-2 block text-sm font-medium">
            Select Approved Image
          </span>

          <select
            value={itemId}
            disabled={saving || loadingItems || !catalogueId}
            onChange={(event) => changeItem(event.target.value)}
            className={FIELD}
          >
            <option value="">
              {loadingItems ? "Loading images..." : "Select approved image"}
            </option>

            {items.map((item, index) => (
              <option key={item._id} value={item._id}>
                Page {item.pageNumber || index + 1}
                {" - "}
                {item.extractedDetails?.productCode ||
                  item.styleNumber ||
                  item.title ||
                  "Approved image"}
              </option>
            ))}
          </select>
        </label>
      </div>

      {catalogueId && !loadingItems && !items.length && (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          No approved images available. Approve catalogue images first.
        </p>
      )}

      {selectedItem && (
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <div className={PANEL}>
            <h4 className="mb-3 font-semibold text-brand-coffee">
              Approved Lookbook Image
            </h4>

            <NextImage width={320} height={420} unoptimized
              src={selectedItem.display || selectedItem.image}
              alt="Approved garment"
              className="mx-auto max-h-[420px] max-w-full rounded-lg object-contain"
            />

            <p className="mt-3 text-center text-sm font-medium">
              {selectedItem.extractedDetails?.productCode ||
                selectedItem.styleNumber}
            </p>
          </div>

          <div className={PANEL}>
            <h4 className="mb-3 font-semibold text-brand-coffee">
              Find Existing Product
            </h4>

            <input
              type="search"
              value={query}
              maxLength={100}
              disabled={saving}
              placeholder="Search by SKU or product name"
              onChange={(event) => changeQuery(event.target.value)}
              className={FIELD}
            />

            {searching && <p className="mt-3 text-sm">Searching products...</p>}

            {!searching && query.trim() && !products.length && (
              <p className="mt-3 text-sm text-[#96795F]">
                No matching products found.
              </p>
            )}

            <div className="mt-3 max-h-[360px] space-y-2 overflow-y-auto">
              {products.map((product) => (
                <button
                  key={product._id}
                  type="button"
                  disabled={saving}
                  aria-pressed={productId === product._id}
                  onClick={() => changeProduct(product._id)}
                  className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left ${
                    productId === product._id
                      ? "border-[#B89B65] bg-[#F1E7D6]"
                      : "border-[#DCCBB2] bg-white"
                  }`}
                >
                  {product.image && (
                    <NextImage width={56} height={64} unoptimized
                      src={product.image}
                      alt=""
                      className="h-16 w-14 rounded object-contain"
                    />
                  )}

                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-semibold">
                      {product.name}
                    </p>

                    <p className="text-xs text-[#96795F]">
                      SKU: {product.sku || "Not assigned"}
                    </p>
                  </div>

                  {productId === product._id && (
                    <span className="text-xs font-medium text-green-700">
                      Selected
                    </span>
                  )}
                </button>
              ))}
            </div>

            {selectedProduct && (
              <p className="mt-3 text-sm font-medium text-brand-coffee">
                Selected: {selectedProduct.name}
              </p>
            )}
          </div>
        </div>
      )}

      {loadingPreview && (
        <p className="mt-4 text-sm">Loading product preview...</p>
      )}

      {previewMatches && (
        <div className={`${PANEL} mt-5`}>
          <h4 className="mb-4 font-semibold text-brand-coffee">
            Review Product Gallery
          </h4>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="mb-2 text-sm font-medium">
                Existing Product Images
              </p>

              <div className="grid grid-cols-3 gap-2">
                {[
                  ...new Set(
                    [
                      preview.product.image,
                      ...(preview.product.images || []),
                    ].filter(Boolean),
                  ),
                ].map((url) => (
                  <NextImage width={112} height={112} unoptimized
                    key={url}
                    src={url}
                    alt="Existing product image"
                    className="h-28 w-full rounded-lg bg-white object-contain"
                  />
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2 text-sm font-medium">Image to Add</p>

              <NextImage width={225} height={300} unoptimized
                src={preview.linkedImage || preview.lookbook.image}
                alt="New gallery image"
                className="mx-auto max-h-[300px] max-w-full rounded-lg object-contain"
              />
            </div>
          </div>

          <div className="mt-4 rounded-lg border border-[#DCCBB2] bg-white p-3">
            <p className="font-medium text-brand-coffee">
              {preview.product.name}
            </p>

            <p className="mt-1 text-sm">
              SKU: {preview.product.sku || "Not assigned"}
            </p>

            <p className="mt-2 text-sm text-green-700">
              Existing selling price, stock, SKU and variants will remain
              unchanged.
            </p>
          </div>

          {preview.alreadyLinked ? (
            <p className="mt-4 rounded-lg bg-green-100 p-3 text-sm text-green-800">
              This image is already linked to the selected product.
            </p>
          ) : (
            <>
              <div className="mt-5">
                <p className="mb-2 text-sm font-medium">
                  Existing Product Description
                </p>

                <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white p-3 text-sm">
                  {preview.product.description || "No description"}
                </div>
              </div>

              <label className="mt-5 flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={updateDescription}
                  disabled={saving}
                  onChange={(event) => {
                    setUpdateDescription(event.target.checked);
                    setConfirmed(false);
                  }}
                  className="mt-1 accent-[#B89B65]"
                />
                Replace existing description with reviewed Lookbook description.
              </label>

              {updateDescription && (
                <textarea
                  value={description}
                  rows={5}
                  maxLength={2000}
                  disabled={saving}
                  onChange={(event) => {
                    setDescription(event.target.value);
                    setConfirmed(false);
                  }}
                  className={`${FIELD} mt-3 resize-y`}
                />
              )}

              <label className="mt-5 flex items-start gap-3 border-t border-[#DCCBB2] pt-4 text-sm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={saving}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  className="mt-1 accent-[#B89B65]"
                />
                I have verified the selected product, garment image and
                description option. I confirm this gallery update.
              </label>

              <button
                type="button"
                disabled={!canSave}
                onClick={save}
                className="lb-btn lb-btn--accent mt-4"
              >
                {saving
                  ? "Saving Product Image..."
                  : "Confirm & Add to Product Gallery"}
              </button>
            </>
          )}
        </div>
      )}

      {notice && (
        <p
          role="status"
          className="mt-4 rounded-lg bg-green-50 p-3 text-sm text-green-800"
        >
          {notice}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}
    </section>
  );
}
