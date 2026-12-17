// FILE: server/scripts/cleanupLookbookStorage.js
// Run only with all application writers stopped. Default is read-only.
import "dotenv/config";
import mongoose from "mongoose";
import Lookbook from "../models/Lookbook.js";
import LookbookCatalogue from "../models/LookbookCatalogue.js";
import {
  listLookbookR2Keys,
  keyFromPublicUrl,
  publicUrlForKey,
  r2ObjectExists,
  deleteR2Keys,
} from "../services/r2Service.js";

const id = process.argv[2];
const apply = process.argv.includes("--apply");
if (!/^[a-f0-9]{24}$/i.test(id || "") || !process.env.MONGODB_URI) {
  throw new Error("Provide catalogue ID and configure MONGODB_URI.");
}
const fields = ["image", "full", "display", "thumb"];
const refs = (keys) =>
  fields.map((field) => ({ [field]: { $in: keys.map(publicUrlForKey) } }));
try {
  await mongoose.connect(process.env.MONGODB_URI);
  const catalogue = await LookbookCatalogue.findById(id).lean();
  if (
    !catalogue ||
    catalogue.storageProvider !== "r2" ||
    catalogue.status === "processing"
  )
    throw new Error("Catalogue unavailable for maintenance.");
  if (
    !catalogue.pdfObjectKey?.startsWith(`lookbooks/originals/${id}/`) ||
    !(await r2ObjectExists(catalogue.pdfObjectKey, { privateObject: true }))
  )
    throw new Error("Original PDF not verified.");
  const items = await Lookbook.find({
    catalogueId: id,
    sourceType: "page",
    cropStatus: "approved",
  }).lean();
  for (const item of items) {
    const prefix = `lookbooks/pages/${id}/${item._id}/`;
    const keys = await listLookbookR2Keys(prefix);
    const current = keyFromPublicUrl(item.full || item.image);
    if (!current?.startsWith(prefix)) {
      console.log("SKIP unsafe URL", String(item._id));
      continue;
    }
    const match = current
      .slice(prefix.length)
      .match(/^([a-f0-9-]{36})-(full|display|thumb)\.webp$/i);
    const full = match ? `${prefix}${match[1]}-full.webp` : current;
    if (!keys.includes(full) || !(await r2ObjectExists(full))) {
      console.log("SKIP missing full", String(item._id));
      continue;
    }
    const old = keys.filter(
      (k) =>
        k !== full &&
        /^[a-f0-9-]{36}-(full|display|thumb)\.webp$/i.test(
          k.slice(prefix.length),
        ),
    );
    const previews = [
      ...new Set(
        Object.values(item.sourceAssets || {}).filter(
          (k) =>
            typeof k === "string" && k.startsWith(`lookbooks/previews/${id}/`),
        ),
      ),
    ];
    console.log(
      JSON.stringify({
        item: String(item._id),
        keep: full,
        publicCandidates: old,
        privateCandidates: previews,
        apply,
      }),
    );
    if (!apply) continue;
    const url = publicUrlForKey(full);
    const filter = {
      _id: item._id,
      catalogueId: id,
      cropStatus: "approved",
      updatedAt: item.updatedAt,
    };
    const result = await Lookbook.updateOne(
      filter,
      { $set: Object.fromEntries(fields.map((f) => [f, url])) },
      { runValidators: true },
    );
    if (!result.matchedCount)
      throw new Error("Item changed; stop maintenance.");
    const saved = await Lookbook.findById(item._id).read("primary").lean();
    if (!saved || !fields.every((f) => saved[f] === url))
      throw new Error("Database verification failed.");
    for (const key of old) {
      if (!(await Lookbook.exists({ $or: refs([key]) })))
        await deleteR2Keys([key]);
    }
    for (const key of previews) {
      if (
        !(await Lookbook.exists({
          _id: { $ne: item._id },
          $or: ["full", "display", "thumb"].map((f) => ({
            [`sourceAssets.${f}`]: key,
          })),
        }))
      ) {
        await deleteR2Keys([key], { privateObject: true });
      }
    }
    await Lookbook.updateOne(
      { _id: item._id, cropStatus: "approved", full: url },
      { $set: { sourceAssets: { full: "", display: "", thumb: "" } } },
    );
  }
} finally {
  await mongoose.disconnect();
}
