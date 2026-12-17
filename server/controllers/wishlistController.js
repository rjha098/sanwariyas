// FILE: server/controllers/wishlistController.js
import * as wishlist from "../services/wishlistService.js";

const wrap = (fn) => async (req, res) => {
  try {
    // The owner is ALWAYS the signed-in customer; no request field can name another user.
    if (["admin", "staff"].includes(req.authUser.role)) {
      return res
        .status(403)
        .json({
          success: false,
          message: "Wishlists are for customer accounts.",
        });
    }
    await fn(req, res, req.authUser.id);
  } catch (error) {
    res
      .status(error.statusCode || 500)
      .json({
        success: false,
        message: error.statusCode ? error.message : "Wishlist request failed.",
      });
  }
};

export const getWishlist = wrap(async (req, res, userId) => {
  res.json({ success: true, items: await wishlist.listWishlist(userId) });
});
export const getWishlistIds = wrap(async (req, res, userId) => {
  res.json({ success: true, ids: await wishlist.listWishlistIds(userId) });
});
export const addItem = wrap(async (req, res, userId) => {
  res
    .status(201)
    .json({
      success: true,
      ...(await wishlist.addToWishlist(userId, req.params.productId)),
    });
});
export const removeItem = wrap(async (req, res, userId) => {
  res.json({
    success: true,
    ...(await wishlist.removeFromWishlist(userId, req.params.productId)),
  });
});
