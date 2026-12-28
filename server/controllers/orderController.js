// // FILE: server/controllers/orderController.js

// import * as orderService from "../services/orderService.js";
// import Order from "../models/Order.js";
// import { logAudit } from "../services/auditService.js";
// import { viewOrderByToken } from "../services/orderAccessService.js";
// import User from "../models/User.js";
// import { buildInvoicePdf } from "../services/invoiceService.js";
// import { validateAddressInput } from "../utils/addressRules.js";
// import {
//   checkDeliverable,
//   toCashfreePhone,
// } from "../utils/internationalRules.js";
// import { getCompanyDetails } from "../config/company.js";

// export const createOrder = async (req, res) => {
//   try {
//     const { items } = req.body;
//     const userObj = req.authUser;

//     if (userObj.role === "admin" || userObj.role === "staff") {
//       return res.status(403).json({
//         success: false,
//         message: "Admins or staff members cannot place orders.",
//       });
//     }

//     const buyer = {
//       name: req.body.buyerName || userObj.name || "",
//       email: userObj.email,
//       phone: "",
//       company: req.body.buyerCompany || "",
//     };

//     if (!items || !items.length) {
//       return res
//         .status(400)
//         .json({ success: false, message: "Cart is empty." });
//     }

//     // NEW: shipping address is mandatory — validated here too (not just in
//     // the Mongoose schema) so we can return a clean 400 error instead of a
//     // raw Mongoose ValidationError if the frontend is ever bypassed.
//     // Phone comes from the signed-in customer's own record, never from the request body.
//     const owner = await User.findById(userObj.id)
//       .select("addresses phone")
//       .lean();
//     buyer.phone = owner?.phone || "";

//     let { shippingAddress } = req.body;

//     // A SAVED address: the id is looked up ONLY inside the signed-in user's own
//     // address list (never trusting any user id from the request), then copied into
//     // the order as a snapshot so later edits/deletes never change this order.
//     const { shippingAddressId } = req.body;
//     if (
//       shippingAddressId !== undefined &&
//       shippingAddressId !== null &&
//       shippingAddressId !== ""
//     ) {
//       if (typeof shippingAddressId !== "string") {
//         return res
//           .status(400)
//           .json({ success: false, message: "Invalid delivery address." });
//       }
//       const saved = (owner?.addresses || []).find(
//         (a) => String(a._id) === shippingAddressId,
//       );
//       if (!saved) {
//         return res.status(400).json({
//           success: false,
//           message:
//             "The selected delivery address was not found. Please choose an address again.",
//         });
//       }
//       shippingAddress = {
//         addressLine1: saved.addressLine1,
//         addressLine2: saved.addressLine2 || "",
//         city: saved.city,
//         state: saved.state,
//         pincode: saved.pincode,
//         country: saved.country || "India",
//         alternatePhone: saved.alternatePhone || "",
//       };
//     }

//     if (
//       !shippingAddress ||
//       !shippingAddress.addressLine1 ||
//       !shippingAddress.city ||
//       !shippingAddress.state ||
//       !shippingAddress.pincode
//     ) {
//       return res.status(400).json({
//         success: false,
//         message: "Complete shipping address is required.",
//       });
//     }
//     const textFields = [
//       "addressLine1",
//       "addressLine2",
//       "city",
//       "state",
//       "pincode",
//       "country",
//       "alternatePhone",
//     ];
//     for (const f of textFields) {
//       const v = shippingAddress[f];
//       if (
//         v !== undefined &&
//         v !== null &&
//         typeof v !== "string" &&
//         typeof v !== "number"
//       ) {
//         return res
//           .status(400)
//           .json({ success: false, message: "Invalid shipping address." });
//       }
//       if (v !== undefined && String(v).length > 200) {
//         return res.status(400).json({
//           success: false,
//           message: "Shipping address field is too long.",
//         });
//       }
//     }

//     // Postal code rule depends on the country (checkout lets customers pick any country).
//     const checked = validateAddressInput(shippingAddress);
//     if (checked.error) {
//       return res
//         .status(400)
//         .json({ success: false, message: checked.error, field: checked.field });
//     }
//     shippingAddress = checked.value;

//     const delivery = checkDeliverable(shippingAddress.country);
//     if (delivery.error) {
//       return res.status(400).json({ success: false, code:delivery.code, message: delivery.error });
//     }
//     if (delivery.international && !toCashfreePhone(buyer.phone)) {
//       return res.status(400).json({
//         success: false,
//         message:
//           "Please add a valid phone number with country code to your account before placing an international order.",
//       });
//     }

//     const shippingQuoteId =
//       typeof req.body.shippingQuoteId === "string" && req.body.shippingQuoteId
//         ? req.body.shippingQuoteId
//         : undefined;

//     if (req.quoteOnly) {
//       const quote = await orderService.quoteOrder(items, shippingAddress, {
//         userId: userObj.id,
//         shippingQuoteId, shippingAddressId, checkoutId: req.body.checkoutId,
//       });
//       return res.json({ success: true, quote });
//     }

//     const order = await orderService.createOrder(
//       userObj.id,
//       buyer,
//       items,
//       shippingAddress,
//       { forReview:true, replaces:req.body.replaces, shippingQuoteId, shippingAddressId, checkoutId: req.body.checkoutId, customerGst: req.body.customerGst },
//     );

//     return res.status(order.reused ? 200 : 201).json({ success: true, order: orderService.customerOrder(order) });
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: orderService.customerOrderError(error, "Failed to place order."),
//       ...(error.statusCode < 500 && typeof error.code === "string" ? { code: error.code } : {}),
//     });
//   }
// };

// export const getMyOrders = async (req, res) => {
//   try {
//     const orders = await orderService.getUserOrders(req.authUser.id);
//     return res.json({ success: true, orders: orders.map(orderService.customerOrder) });
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: "Failed to fetch orders.",
//     });
//   }
// };

// export const getOrderDetail = async (req, res) => {
//   try {
//     const order = await orderService.getOrderById(req.params.id, req.authUser);
//     if (order.cancellation && req.authUser.role === "staff")
//       order.cancellation = { state:order.cancellation.state };
//     return res.json({ success: true, order: req.authUser.role === "customer"
//       ? orderService.customerOrder(order) : order });
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: orderService.customerOrderError(error, "Server error."),
//     });
//   }
// };

// // Resolve old links to the same authenticated detail page.
// export const viewOrderByLink = async (req, res) => {
//   try {
//     const view = await viewOrderByToken(req.params.token, req.authUser);
//     if (!view) {
//       return res
//         .status(404)
//         .json({
//           success: false,
//           message: "This link is invalid or has expired.",
//         });
//     }
//     res.set("Cache-Control", "no-store");
//     return res.json({ success: true, orderId: view._id });
//   } catch (error) {
//     return res
//       .status(500)
//       .json({ success: false, message: "Could not load this order." });
//   }
// };

// export const downloadInvoice = async (req, res) => {
//   try {
//     let order = await orderService.getOrderById(req.params.id, req.authUser);
//     if (order.paymentStatus !== "paid") {
//       return res.status(409).json({
//         success: false,
//         message: "An invoice is available only after payment is confirmed.",
//       });
//     }
//     if (order.tax?.treatment && !order.taxInvoiceNumber?.trim()) {
//       await orderService.ensureTaxInvoiceNumber(order._id);
//       order = await orderService.getOrderById(req.params.id, req.authUser);
//       // The conditional number assignment can be declined (e.g. cancellation).
//       if (order.paymentStatus !== "paid" || !order.taxInvoiceNumber?.trim()) {
//         return res.status(409).json({
//           success: false,
//           message: "A numbered tax invoice is not available for this order.",
//         });
//       }
//     }
//     const pdf = await buildInvoicePdf(order, getCompanyDetails());
//     const fileId = String(
//       order.taxInvoiceNumber ||
//         order.invoiceNumber ||
//         order.orderNumber ||
//         "invoice",
//     ).replace(/[^A-Za-z0-9._-]/g, "_");

//     res.set({
//       "Content-Type": "application/pdf",
//       "Content-Disposition": `attachment; filename="Invoice-${fileId}.pdf"`,
//       "Content-Length": pdf.length,
//       "Cache-Control": "private, no-store",
//     });
//     return res.send(pdf);
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: error.statusCode === 404 ? "Order not found" : "Could not generate the invoice.",
//     });
//   }
// };

// export const getAllOrdersAdmin = async (req, res) => {
//   try {
//     const { page, limit, status, search, payment } = req.query;
//     const result = await orderService.getAllOrdersAdmin({
//       page,
//       limit,
//       status,
//       search,
//       payment,
//     });

//     return res.json({ success: true, ...result });
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: error.message || "Failed to fetch admin orders.",
//     });
//   }
// };

// export const updateOrderStatusAdmin = async (req, res) => {
//   try {
//     const prior = await Order.findById(req.params.id)
//       .select("orderNumber status awbNumber courierPartner")
//       .lean();
//     if (["confirmed","cancelled"].includes(req.body.status) && req.authUser.role !== "admin")
//       return res.status(403).json({ success: false, message: "Administrator confirmation required." });
//     if (req.body.status === "cancelled")
//       return res.status(409).json({ success:false, message:"Record and approve a reasoned support request to cancel." });
//     const order = await orderService.updateOrderStatus(req.params.id, req.body, req.authUser);
//     await logAudit({
//       req,
//       action: req.body.status === "confirmed" ? "order.confirmed" : "order.updated",
//       entityType: "order",
//       entityId: req.params.id,
//       entityLabel: prior?.orderNumber || "",
//       before: {
//         status: prior?.status,
//         awbNumber: prior?.awbNumber,
//         courierPartner: prior?.courierPartner,
//       },
//       after: {
//         status: order.status,
//         awbNumber: order.awbNumber,
//         courierPartner: order.courierPartner,
//       },
//     });
//     return res.json({ success: true, order });
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: error.message || "Failed to update order.",
//     });
//   }
// };

// export async function confirmAmount(req,res) {
//   try {
//     const result=await orderService.decideAmount(req.params.id,req.authUser,req.body || {});
//     if (result.revision) await logAudit({req,action:"order.amount-confirmed",entityType:"order",entityId:req.params.id,after:result});
//     return res.json({success:true,...result});
//   } catch(e) {
//     return res.status(e.statusCode||500).json({success:false,
//       message:e.statusCode && e.statusCode<500 ? e.message : "Refresh the order and review availability."});
//   }
// }

// export const cancellation = async (req,res) => {
//   try {
//     const action = req.body?.action;
//     const result = await orderService.reviewCancellation(req.params.id,req.authUser,req.body || {});
//     await logAudit({req, action:"order.cancellation."+action, entityType:"order",
//       entityId:req.params.id, after:result});
//     return res.json({success:true, ...result});
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({success:false,
//       message:orderService.customerOrderError(error,"Check the order status before retrying.")});
//   }
// };

// export const getAnalytics = async (req, res) => {
//   try {
//     const stats = await orderService.getOrderAnalytics();
//     return res.json({ success: true, stats });
//   } catch (error) {
//     return res.status(error.statusCode || 500).json({
//       success: false,
//       message: error.message || "Failed to fetch analytics.",
//     });
//   }
// };

// FILE: server/controllers/orderController.js

import * as orderService from "../services/orderService.js";
import Order from "../models/Order.js";
import { logAudit } from "../services/auditService.js";
import { viewOrderByToken } from "../services/orderAccessService.js";
import User from "../models/User.js";
import { buildInvoicePdf } from "../services/invoiceService.js";
import { validateAddressInput } from "../utils/addressRules.js";
import {
  checkDeliverable,
  toCashfreePhone,
} from "../utils/internationalRules.js";
import { resolvePaymentMethods } from "../utils/paymentMethodPolicy.js";
import { getCompanyDetails } from "../config/company.js";

export const createOrder = async (req, res) => {
  try {
    const { items } = req.body;
    const userObj = req.authUser;

    if (userObj.role === "admin" || userObj.role === "staff") {
      return res.status(403).json({
        success: false,
        message: "Admins or staff members cannot place orders.",
      });
    }

    const buyer = {
      name: req.body.buyerName || userObj.name || "",
      email: userObj.email,
      phone: "",
      company: req.body.buyerCompany || "",
    };

    if (!items || !items.length) {
      return res
        .status(400)
        .json({ success: false, message: "Cart is empty." });
    }

    // Phone comes from the signed-in customer's own record, never from the request body.
    const owner = await User.findById(userObj.id)
      .select("addresses phone")
      .lean();
    buyer.phone = owner?.phone || "";

    let { shippingAddress } = req.body;

    // A SAVED address: the id is looked up ONLY inside the signed-in user's own
    // address list, then copied into the order as a snapshot.
    const { shippingAddressId } = req.body;
    if (
      shippingAddressId !== undefined &&
      shippingAddressId !== null &&
      shippingAddressId !== ""
    ) {
      if (typeof shippingAddressId !== "string") {
        return res
          .status(400)
          .json({ success: false, message: "Invalid delivery address." });
      }
      const saved = (owner?.addresses || []).find(
        (a) => String(a._id) === shippingAddressId,
      );
      if (!saved) {
        return res.status(400).json({
          success: false,
          message:
            "The selected delivery address was not found. Please choose an address again.",
        });
      }
      shippingAddress = {
        addressLine1: saved.addressLine1,
        addressLine2: saved.addressLine2 || "",
        city: saved.city,
        state: saved.state,
        pincode: saved.pincode,
        country: saved.country || "India",
        alternatePhone: saved.alternatePhone || "",
      };
    }

    if (
      !shippingAddress ||
      !shippingAddress.addressLine1 ||
      !shippingAddress.city ||
      !shippingAddress.state ||
      !shippingAddress.pincode
    ) {
      return res.status(400).json({
        success: false,
        message: "Complete shipping address is required.",
      });
    }
    const textFields = [
      "addressLine1",
      "addressLine2",
      "city",
      "state",
      "pincode",
      "country",
      "alternatePhone",
    ];
    for (const f of textFields) {
      const v = shippingAddress[f];
      if (
        v !== undefined &&
        v !== null &&
        typeof v !== "string" &&
        typeof v !== "number"
      ) {
        return res
          .status(400)
          .json({ success: false, message: "Invalid shipping address." });
      }
      if (v !== undefined && String(v).length > 200) {
        return res.status(400).json({
          success: false,
          message: "Shipping address field is too long.",
        });
      }
    }

    // Postal code rule depends on the country (checkout lets customers pick any country).
    const checked = validateAddressInput(shippingAddress);
    if (checked.error) {
      return res
        .status(400)
        .json({ success: false, message: checked.error, field: checked.field });
    }
    shippingAddress = checked.value;

    const delivery = checkDeliverable(shippingAddress.country);
    if (delivery.error) {
      return res.status(400).json({ success: false, code:delivery.code, message: delivery.error });
    }

    // R49/R50: Block international orders before creation/stock-hold if no approved payment methods exist.
    const paymentPolicy = resolvePaymentMethods({
      country: shippingAddress.country,
      clientHints:{applePaySupported:req.body?.applePaySupported===true},
      currency: "INR",
    });
    if (!paymentPolicy.ok) {
      return res.status(paymentPolicy.statusCode).json({
        success: false,
        message: paymentPolicy.error,
        code: paymentPolicy.code,
      });
    }

    if (delivery.international && !toCashfreePhone(buyer.phone)) {
      return res.status(400).json({
        success: false,
        message:
          "Please add a valid phone number with country code to your account before placing an international order.",
      });
    }

    const shippingQuoteId =
      typeof req.body.shippingQuoteId === "string" && req.body.shippingQuoteId
        ? req.body.shippingQuoteId
        : undefined;

    if (req.quoteOnly) {
      const quote = await orderService.quoteOrder(items, shippingAddress, {
        userId: userObj.id,
        shippingQuoteId,
        shippingAddressId,
        checkoutId: req.body.checkoutId,
      });
      return res.json({ success: true, quote });
    }

    const order = await orderService.createOrder(
      userObj.id,
      buyer,
      items,
      shippingAddress,
      {
        forReview: true,
        newPurchase:req.body.newPurchase===true,
        replaces: req.body.replaces,
        shippingQuoteId,
        shippingAddressId,
        checkoutId: req.body.checkoutId,
        customerGst: req.body.customerGst,
      },
    );

    return res
      .status(order.reused ? 200 : 201)
      .json({ success: true, order: orderService.customerOrder(order) });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: orderService.customerOrderError(error, "Failed to place order."),
      ...(error.statusCode < 500 && typeof error.code === "string"
        ? { code: error.code }
        : {}),
    });
  }
};

export const getMyOrders = async (req, res) => {
  try {
    const orders = await orderService.getUserOrders(req.authUser.id);
    return res.json({
      success: true,
      orders: orders.map(orderService.customerOrder),
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: "Failed to fetch orders.",
    });
  }
};

export const getOrderDetail = async (req, res) => {
  try {
    const order = await orderService.getOrderById(req.params.id, req.authUser);
    if (order.cancellation && req.authUser.role === "staff")
      order.cancellation = { state: order.cancellation.state };
    return res.json({
      success: true,
      order:
        req.authUser.role === "customer"
          ? orderService.customerOrder(order)
          : order,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: orderService.customerOrderError(error, "Server error."),
    });
  }
};

// Resolve old links to the same authenticated detail page.
export const viewOrderByLink = async (req, res) => {
  try {
    const view = await viewOrderByToken(req.params.token, req.authUser);
    if (!view) {
      return res.status(404).json({
        success: false,
        message: "This link is invalid or has expired.",
      });
    }
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, orderId: view._id });
  } catch (error) {
    return res
      .status(500)
      .json({ success: false, message: "Could not load this order." });
  }
};

export const downloadInvoice = async (req, res) => {
  try {
    let order = await orderService.getOrderById(req.params.id, req.authUser);
    if (order.paymentStatus !== "paid") {
      return res.status(409).json({
        success: false,
        message: "An invoice is available only after payment is confirmed.",
      });
    }
    if (order.tax?.treatment && !order.taxInvoiceNumber?.trim()) {
      await orderService.ensureTaxInvoiceNumber(order._id);
      order = await orderService.getOrderById(req.params.id, req.authUser);
      if (order.paymentStatus !== "paid" || !order.taxInvoiceNumber?.trim()) {
        return res.status(409).json({
          success: false,
          message: "A numbered tax invoice is not available for this order.",
        });
      }
    }
    const pdf = await buildInvoicePdf(order, getCompanyDetails());
    const fileId = String(
      order.taxInvoiceNumber ||
        order.invoiceNumber ||
        order.orderNumber ||
        "invoice",
    ).replace(/[^A-Za-z0-9._-]/g, "_");

    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="Invoice-${fileId}.pdf"`,
      "Content-Length": pdf.length,
      "Cache-Control": "private, no-store",
    });
    return res.send(pdf);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message:
        error.statusCode === 404
          ? "Order not found"
          : "Could not generate the invoice.",
    });
  }
};

export const getAllOrdersAdmin = async (req, res) => {
  try {
    const { page, limit, status, search, payment } = req.query;
    const result = await orderService.getAllOrdersAdmin({
      page,
      limit,
      status,
      search,
      payment,
    });

    return res.json({ success: true, ...result });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to fetch admin orders.",
    });
  }
};

export const updateOrderStatusAdmin = async (req, res) => {
  try {
    const prior = await Order.findById(req.params.id)
      .select("orderNumber status awbNumber courierPartner")
      .lean();
    if (
      ["confirmed", "cancelled"].includes(req.body.status) &&
      req.authUser.role !== "admin"
    )
      return res
        .status(403)
        .json({
          success: false,
          message: "Administrator confirmation required.",
        });
    if (req.body.status === "cancelled")
      return res.status(409).json({
        success: false,
        message: "Record and approve a reasoned support request to cancel.",
      });
    const order = await orderService.updateOrderStatus(
      req.params.id,
      req.body,
      req.authUser,
    );
    await logAudit({
      req,
      action:
        req.body.status === "confirmed" ? "order.confirmed" : "order.updated",
      entityType: "order",
      entityId: req.params.id,
      entityLabel: prior?.orderNumber || "",
      before: {
        status: prior?.status,
        awbNumber: prior?.awbNumber,
        courierPartner: prior?.courierPartner,
      },
      after: {
        status: order.status,
        awbNumber: order.awbNumber,
        courierPartner: order.courierPartner,
      },
    });
    return res.json({ success: true, order });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to update order.",
    });
  }
};

export async function confirmAmount(req, res) {
  try {
    const result = await orderService.decideAmount(
      req.params.id,
      req.authUser,
      req.body || {},
    );
    if (result.revision)
      await logAudit({
        req,
        action: "order.amount-confirmed",
        entityType: "order",
        entityId: req.params.id,
        after: result,
      });
    return res.json({ success: true, ...result });
  } catch (e) {
    return res.status(e.statusCode || 500).json({
      success: false,
      message:
        e.statusCode && e.statusCode < 500
          ? e.message
          : "Refresh the order and review availability.",
    });
  }
}

export const cancellation = async (req, res) => {
  try {
    const action = req.body?.action;
    const result = await orderService.reviewCancellation(
      req.params.id,
      req.authUser,
      req.body || {},
    );
    await logAudit({
      req,
      action: "order.cancellation." + action,
      entityType: "order",
      entityId: req.params.id,
      after: result,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: orderService.customerOrderError(
        error,
        "Check the order status before retrying.",
      ),
    });
  }
};

export const getAnalytics = async (req, res) => {
  try {
    const stats = await orderService.getOrderAnalytics();
    return res.json({ success: true, stats });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to fetch analytics.",
    });
  }
};
