// FILE: server/controllers/addressController.js
// Saved addresses live inside the User document (users.addresses). Every handler works
// ONLY on req.authUser.id — an id from the request body/URL is never used to pick a user,
// and an address id is only ever looked up inside that user's own list.

import User from "../models/User.js";
import { validateAddressInput } from "../utils/addressRules.js";
import {
  addToBook,
  updateInBook,
  removeFromBook,
  setDefaultInBook,
} from "../utils/addressBook.js";

const toPlain = (a) =>
  a && typeof a.toObject === "function" ? a.toObject() : a;

const serialize = (a) => ({
  _id: String(a._id),
  label: a.label || "Home",
  addressLine1: a.addressLine1,
  addressLine2: a.addressLine2 || "",
  city: a.city,
  state: a.state,
  pincode: a.pincode,
  country: a.country || "India",
  alternatePhone: a.alternatePhone || "",
  isDefault: Boolean(a.isDefault),
});

const sortedList = (addresses) =>
  addresses
    .map(toPlain)
    .map(serialize)
    .sort((x, y) => Number(y.isDefault) - Number(x.isDefault));

const loadUser = async (req) => {
  const where = { isActive: true, currentSessionId: req.authUser.sessionId ?? null };
  const user = await User.findOne({ _id: req.authUser.id, ...where }).select("addresses");
  if (user) user.$where = where;
  return user;
};

const fail = (res, status, message, extra = {}) =>
  res.status(status).json({ success: false, message, ...extra });

// Saves a new list and returns the fresh, serialized addresses.
const persist = async (user, list) => {
  user.addresses = list;
  // validateModifiedOnly: older accounts must not fail on unrelated legacy fields.
  await user.save({ validateModifiedOnly: true });
  return sortedList(user.addresses);
};

export const listAddresses = async (req, res) => {
  try {
    const user = await loadUser(req);
    if (!user) return fail(res, 404, "User not found.");
    return res.json({ success: true, addresses: sortedList(user.addresses) });
  } catch {
    return fail(res, 500, "Failed to load addresses.");
  }
};

export const createAddress = async (req, res) => {
  try {
    const checked = validateAddressInput(req.body);
    if (checked.error) {
      return fail(res, 400, checked.error, {
        fieldErrors: { [checked.field]: checked.error },
      });
    }
    const user = await loadUser(req);
    if (!user) return fail(res, 404, "User not found.");

    const before = new Set(user.addresses.map((a) => String(a._id)));
    const result = addToBook(user.addresses.map(toPlain), checked.value);
    if (result.error) {
      return fail(res, result.status, result.error, {
        existingId: result.existingId,
      });
    }
    const addresses = await persist(user, result.list);
    // The new address is the one whose id did not exist before saving.
    const created = addresses.find((a) => !before.has(a._id));
    return res
      .status(201)
      .json({ success: true, addresses, createdId: created?._id });
  } catch {
    return fail(res, 500, "Failed to save address.");
  }
};

export const updateAddress = async (req, res) => {
  try {
    const checked = validateAddressInput(req.body);
    if (checked.error) {
      return fail(res, 400, checked.error, {
        fieldErrors: { [checked.field]: checked.error },
      });
    }
    const user = await loadUser(req);
    if (!user) return fail(res, 404, "User not found.");

    const result = updateInBook(
      user.addresses.map(toPlain),
      req.params.addressId,
      checked.value,
    );
    if (result.error) {
      return fail(res, result.status, result.error, {
        existingId: result.existingId,
      });
    }
    return res.json({
      success: true,
      addresses: await persist(user, result.list),
    });
  } catch {
    return fail(res, 500, "Failed to update address.");
  }
};

export const deleteAddress = async (req, res) => {
  try {
    const user = await loadUser(req);
    if (!user) return fail(res, 404, "User not found.");
    const result = removeFromBook(
      user.addresses.map(toPlain),
      req.params.addressId,
    );
    if (result.error) return fail(res, result.status, result.error);
    return res.json({
      success: true,
      addresses: await persist(user, result.list),
    });
  } catch {
    return fail(res, 500, "Failed to delete address.");
  }
};

export const makeDefaultAddress = async (req, res) => {
  try {
    const user = await loadUser(req);
    if (!user) return fail(res, 404, "User not found.");
    const result = setDefaultInBook(
      user.addresses.map(toPlain),
      req.params.addressId,
    );
    if (result.error) return fail(res, result.status, result.error);
    return res.json({
      success: true,
      addresses: await persist(user, result.list),
    });
  } catch {
    return fail(res, 500, "Failed to set default address.");
  }
};
