// One immutable key per upload. No client-supplied filename or directory.
import { randomUUID } from "node:crypto";
import Lookbook from "../models/Lookbook.js";
import { flagStorageReview, uploadVerifiedFile, keyFromPublicUrl, deleteR2Keys, publicUrlForKey } from "./r2Service.js";
import { retainImportImage } from "./importGuard.js";
import { images } from "../utils/localImages.js";
import Inquiry from "../models/Inquiry.js";

const photoName = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\.(?:jpg|webp|png|gif)$/;
export function isPrivateSample(id, key) {
  const prefix = "inquiries/" + id + "/";
  return typeof key === "string" && key.startsWith(prefix) &&
    photoName.test(key.slice(prefix.length)) && !key.endsWith(".gif");
}

async function removeKey(key, privateObject) {
  for (let i=0; i<3; i++) {
    try {
      if (await deleteR2Keys([key], {privateObject}) === 1) return;
    } catch { /* retry an idempotent deletion */ }
  }
  await flagStorageReview(key,"asset cleanup");
}

export async function retireSamples(id, keys) {
  for (const key of new Set(keys)) {
    if (!isPrivateSample(id, key)) continue; // legacy uploads require a separate inventory
    try {
      if (!await Inquiry.exists({sampleImages:key}).read("primary")) await removeKey(key,true);
    } catch { await flagStorageReview(key,"sample reference check"); }
  }
}

export async function retirePhotos(area, values) {
  for (const url of new Set(values)) {
    if (!url || typeof url !== "string") continue;
    const key = keyFromPublicUrl(url);
    const prefix = area + "/";
    const local = url.startsWith("/uploads/" + prefix) || url.startsWith("uploads/" + prefix);
    if (!local && (!key?.startsWith(prefix) || !photoName.test(key.slice(prefix.length)))) continue;
    try {
      if (await retainImportImage(url)) continue;
      if (local) {
        const alias = url.startsWith("/") ? url.slice(1) : "/" + url;
        if (!await retainImportImage(alias)) images.remove(area,url);
      } else await removeKey(key,false);
    } catch { console.warn("[storage] Photo reference check pending"); }
  }
}

// Existing catalogue keys belong to a separate lifecycle. Protect snapshots
// (including old Lookbook inquiries) even after the source row has gone.
export async function retirePages(keys) {
  for (const key of new Set(keys)) {
    if (!/^lookbooks\/pages\/[a-f0-9]{24}\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.webp$/i.test(key)) continue;
    if (!await retainImportImage(publicUrlForKey(key))) await deleteR2Keys([key]);
  }
}

// Detach the exact preview version before deletion. Recheck surviving readers.
export async function retirePreviews(catalogueId,keys) {
  for (const key of new Set(keys)) {
    if (typeof key !== "string" || !key.startsWith("lookbooks/previews/" + catalogueId + "/")) continue;
    const used = await Lookbook.exists({ $or: ["full","display","thumb"].map(f=>({
      [`sourceAssets.${f}`]:key,
    })) }).read("primary");
    if (!used) await deleteR2Keys([key],{privateObject:true});
  }
}

export async function detachApprovedPreviews(item) {
  const refs = item.sourceAssets || {};
  const fields = ["full","display","thumb"];
  if (!fields.some(field => refs[field])) return;
  const filter = { _id:item._id, catalogueId:item.catalogueId, cropStatus:"approved" };
  for (const field of fields) filter["sourceAssets."+field] = refs[field] || {$in:[null,""]};
  const changed = await Lookbook.updateOne(filter,{$set:{sourceAssets:{full:"",display:"",thumb:""}}});
  if (!changed.matchedCount) return;
  try { await retirePreviews(item.catalogueId,fields.map(f=>refs[f])); }
  catch {
    for (const f of new Set(fields.map(f=>refs[f]))) await flagStorageReview(f,"preview cleanup");
  }
}

export async function storePhotos(area, files, id = "") {
  const privateObject = area === "inquiries";
  const saved = [];
  for (const file of files) {
    const key = (privateObject ? "inquiries/" + id : area) + "/" + randomUUID() + file.extension;
    try {
      const result = await uploadVerifiedFile(key,file.buffer,file.mimetype,{privateObject});
      saved.push(privateObject ? key : result.url);
    } catch (error) {
      // PUT may have succeeded even if the reply was lost. Never claim a pre-existing key.
      if (![409,412].includes(error.$metadata?.httpStatusCode) && error.name !== "PreconditionFailed")
        await removeKey(key,privateObject);
      for (const value of saved) await removeKey(privateObject ? value : keyFromPublicUrl(value),privateObject);
      throw Object.assign(new Error("Image storage unavailable. Please try again."), {status:503});
    }
  }
  return saved;
}
