// // file ->   server/models/Lookbook.js

import mongoose from "mongoose";

const lookbookSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },

    styleNumber: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "",
    },

    detailText: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: "",
    },

    image: {
      type: String,
      required: true,
    },

    category: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },

    badge: {
      type: String,
      enum: ["None", "Bestseller", "Trending", "New Arrival"],
      default: "None",
    },

    isFeatured: {
      type: Boolean,
      default: false,
    },

    catalogueId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LookbookCatalogue",
      default: null,
    },

    sourceType: {
      type: String,
      enum: ["legacy", "page", "embedded"],
      default: "legacy",
    },

    pageNumber: {
      type: Number,
      default: null,
    },

    sourceKey: {
      type: String,
    },

    contentHash: {
      type: String,
      default: "",
    },

    // Private R2 source images.
    sourceAssets: {
      full: {
        type: String,
        default: "",
      },
      display: {
        type: String,
        default: "",
      },
      thumb: {
        type: String,
        default: "",
      },
    },

    cropRequired: {
      type: Boolean,
      default: false,
    },

    cropStatus: {
      type: String,
      enum: ["pending", "approved"],
      default: "pending",
    },

    cropRect: {
      x: {
        type: Number,
        default: 0,
        min: 0,
        max: 1,
      },
      y: {
        type: Number,
        default: 0,
        min: 0,
        max: 1,
      },
      width: {
        type: Number,
        default: 1,
        min: 0,
        max: 1,
      },
      height: {
        type: Number,
        default: 1,
        min: 0,
        max: 1,
      },
    },

    pageType: {
      type: String,
      enum: ["product", "cover", "thank-you"],
      default: "product",
    },

    extractedDetails: {
      productCode: {
        type: String,
        default: "",
        maxlength: 40,
      },

      fabric: {
        type: String,
        default: "",
        maxlength: 150,
      },

      sizes: {
        type: [String],
        default: [],
      },

      colour: {
        type: String,
        default: "",
        maxlength: 100,
      },

      description: {
        type: String,
        default: "",
        maxlength: 2000,
      },
    },

    cropApprovedAt: {
      type: Date,
      default: null,
    },

    thumb: {
      type: String,
      default: "",
    },

    display: {
      type: String,
      default: "",
    },

    full: {
      type: String,
      default: "",
    },

    width: {
      type: Number,
      default: null,
    },

    height: {
      type: Number,
      default: null,
    },

    sortOrder: {
      type: Number,
      default: 0,
    },

    isPublished: {
      type: Boolean,
      default: true,
    },
  },

  {
    timestamps: true,
  },
);

// Existing indexes preserved.
lookbookSchema.index({
  isFeatured: -1,
  createdAt: -1,
});

lookbookSchema.index({
  styleNumber: 1,
});

lookbookSchema.index(
  {
    sourceKey: 1,
  },
  {
    unique: true,
    sparse: true,
  },
);

lookbookSchema.index({
  catalogueId: 1,
  isPublished: 1,
  sortOrder: 1,
});

export default mongoose.model("Lookbook", lookbookSchema);
