// FIle :- server/conrollers/lookbookProductController.js 
import {
  searchLookbookProducts,
  getLookbookProductPreview,
  linkLookbookImageToProduct,
} from "../services/lookbookProductService.js";

const handleError = (res, error) => {
  const status =
    Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
      ? error.status
      : 500;

  if (status >= 500) {
    console.error("[lookbook-product] Operation failed");
  }

  return res.status(status).json({
    success: false,
    message:
      status >= 500 ? "Product operation failed. Please retry." : error.message,
  });
};

export const searchProductsForLookbook = async (req, res) => {
  try {
    const products = await searchLookbookProducts({
      query: req.query.q,
      limit: req.query.limit,
    });

    return res.json({
      success: true,
      products,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

export const previewLookbookProduct = async (req, res) => {
  try {
    const result = await getLookbookProductPreview({
      catalogueId: req.params.id,
      itemId: req.params.itemId,
      productId: req.query.productId,
    });

    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

export const linkLookbookProduct = async (req, res) => {
  try {
    const body = req.body || {};

    const result = await linkLookbookImageToProduct({
      catalogueId: req.params.id,
      itemId: req.params.itemId,
      productId: body.productId,
      confirmed: body.confirmed,
      updateDescription: body.updateDescription,
      description: body.description,
      expectedUpdatedAt: body.expectedUpdatedAt,
    });

    return res.json(result);
  } catch (error) {
    return handleError(res, error);
  }
};
