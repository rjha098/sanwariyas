// FILE: server/utils/addressBook.js
// PURPOSE: Pure operations on a customer's saved-address list (plain objects, no DB).
// The controller loads the authenticated user's list, calls one of these, then saves.
// Every function returns { list } on success or { error, status } on failure.

import { MAX_ADDRESSES } from "./addressRules.js";

const norm = (v) => String(v ?? "").toLowerCase().replace(/\s+/g, " ").trim();

// Two addresses are "the same" when these fields match (case/space-insensitive).
export const addressKey = (a) =>
  [a.addressLine1, a.addressLine2, a.city, a.state, a.pincode, a.country]
    .map(norm)
    .join("|");

const sameId = (a, id) => String(a._id) === String(id);

export const addToBook = (list, value) => {
  if (list.length >= MAX_ADDRESSES) {
    return {
      error: `You can save up to ${MAX_ADDRESSES} addresses. Delete one to add another.`,
      status: 400,
    };
  }
  const dup = list.find((a) => addressKey(a) === addressKey(value));
  if (dup) {
    return { error: "This address is already saved.", status: 409, existingId: String(dup._id) };
  }
  // The very first saved address becomes the default.
  return { list: [...list, { ...value, isDefault: list.length === 0 }] };
};

export const updateInBook = (list, id, value) => {
  const current = list.find((a) => sameId(a, id));
  if (!current) return { error: "Address not found.", status: 404 };
  const dup = list.find((a) => !sameId(a, id) && addressKey(a) === addressKey(value));
  if (dup) {
    return { error: "This address is already saved.", status: 409, existingId: String(dup._id) };
  }
  return {
    list: list.map((a) =>
      sameId(a, id) ? { ...a, ...value, _id: a._id, isDefault: a.isDefault } : a,
    ),
  };
};

export const removeFromBook = (list, id) => {
  const target = list.find((a) => sameId(a, id));
  if (!target) return { error: "Address not found.", status: 404 };
  let next = list.filter((a) => !sameId(a, id));
  // If the default was deleted, the first remaining address becomes the default.
  if (target.isDefault && next.length > 0) {
    next = next.map((a, i) => ({ ...a, isDefault: i === 0 }));
  }
  return { list: next };
};

export const setDefaultInBook = (list, id) => {
  if (!list.some((a) => sameId(a, id))) return { error: "Address not found.", status: 404 };
  return { list: list.map((a) => ({ ...a, isDefault: sameId(a, id) })) };
};