import { validEndpoint } from "../utils/browserPush.js";
// FILE: server/controllers/pushController.js

import PushSubscription from "../models/PushSubscription.js";
import User from "../models/User.js";
import { getAdminSession } from "../utils/authUtils.js";
import { getPublicKey } from "../utils/pushService.js";

export const publicKey = (_req, res) => {
  const key = getPublicKey();
  if (!key) {
    return res.status(503).json({
      success: false,
      message: "Push notifications are not configured on the server.",
    });
  }
  res.json({ success: true, publicKey: key });
};

// Works out who owns this device, but only while the token's session is still
// the account's live session. Returns null when it is not.
//   • database account  -> checked against User.currentSessionId
//   • pure-ENV admin    -> has NO User row (token id is null); checked against
//                          the AdminSession record for that email
const resolveOwner = async (authUser) => {
  const { id: userId, sessionId, email, role } = authUser || {};
  if (!sessionId) return null;

  if (userId) {
    const owner = await User.findById(userId)
      .select("role currentSessionId isActive")
      .lean();
    if (
      !owner ||
      owner.isActive === false ||
      owner.currentSessionId !== sessionId
    ) {
      return null;
    }
    return { userId: owner._id, role: owner.role, sessionId };
  }

  if (role === "admin" && email) {
    const ownerEmail = String(email).trim().toLowerCase();
    const active = await getAdminSession(ownerEmail);
    if (!active || active !== sessionId) return null;
    return { ownerEmail, role: "admin", sessionId };
  }

  return null;
};

export const subscribe = async (req, res) => {
  try {
    const { subscription, userAgent } = req.body || {};
    const endpoint = subscription?.endpoint;
    const p256dh = subscription?.keys?.p256dh;
    const auth = subscription?.keys?.auth;
    if (
      typeof endpoint !== "string" ||
      !validEndpoint(endpoint) ||
      typeof p256dh !== "string" || !p256dh || p256dh.length > 256 ||
      typeof auth !== "string" || !auth || auth.length > 128
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid subscription." });
    }

    const owner = await resolveOwner(req.authUser);
    if (!owner) {
      return res.status(401).json({
        success: false,
        message: "Session is not active. Please log in again.",
      });
    }

    // Same device can switch accounts: the endpoint is unique, so this
    // re-assigns it to the account that is logged in now (and clears the
    // previous owner's identity field).
    const set = {
      role: owner.role,
      sessionId: owner.sessionId,
      endpoint,
      keys: { p256dh, auth },
      userAgent: String(userAgent || req.headers["user-agent"] || "").slice(
        0,
        300,
      ),
    };
    const unset = {};
    if (owner.userId) {
      set.userId = owner.userId;
      unset.ownerEmail = "";
    } else {
      set.ownerEmail = owner.ownerEmail;
      unset.userId = "";
    }

    await PushSubscription.findOneAndUpdate(
      { endpoint },
      { $set: set, $unset: unset },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    res.status(201).json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Called by the service worker of a browser that has NO logged-in user: it removes that
// device's subscription. The endpoint address is an unguessable per-device secret, and a
// device that is still signed in never calls this (the worker only calls it after the page
// recorded an explicit logout).
export const dropEndpoint = async (req, res) => {
  try {
    const endpoint = req.body?.endpoint;
    if (
      typeof endpoint === "string" &&
      endpoint.startsWith("https://") &&
      endpoint.length < 1000
    ) {
      // A delayed anonymous cleanup cannot unlink a live or reassigned device.
      const row = await PushSubscription.findOne({ endpoint }).lean();
      if (row && !await resolveOwner({ id: row.userId, email: row.ownerEmail,
          role: row.role, sessionId: row.sessionId })) {
        await PushSubscription.deleteOne({ _id: row._id, endpoint, sessionId: row.sessionId ?? null,
          userId: row.userId ?? null, ownerEmail: row.ownerEmail ?? null });
      }
    }
    res.json({ success: true });
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Could not remove the device." });
  }
};

export const unsubscribe = async (req, res) => {
  try {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint === "string") {
      const { id, email, sessionId } = req.authUser || {};
      if (id && sessionId) {
        await PushSubscription.deleteOne({ endpoint, userId: id, sessionId });
      } else if (email && sessionId) {
        await PushSubscription.deleteOne({
          endpoint, sessionId,
          ownerEmail: String(email).trim().toLowerCase(),
        });
      }
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
