//File:- client\src\library\lookbookProductApi.js 

import api from "@/lib/api";

const auth = (token) => ({
  headers: {
    Authorization: `Bearer ${token}`,
  },
});

export const searchLookbookProducts = (token, query, signal) =>
  api
    .get("/lookbook/products/search", {
      ...auth(token),
      params: {
        q: query,
        limit: 30,
      },
      signal,
    })
    .then((response) => response.data);

export const previewLookbookProduct = (
  token,
  catalogueId,
  itemId,
  productId,
  signal,
) =>
  api
    .get(
      `/lookbook/catalogues/${catalogueId}/items/${itemId}/product-preview`,
      {
        ...auth(token),
        params: { productId },
        signal,
      },
    )
    .then((response) => response.data);

export const linkLookbookProduct = (token, catalogueId, itemId, body) =>
  api
    .post(
      `/lookbook/catalogues/${catalogueId}/items/${itemId}/link-product`,
      body,
      {
        ...auth(token),
        timeout: 360000,
      },
    )
    .then((response) => response.data);
