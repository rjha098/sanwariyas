import path from "node:path";
import { constants as flags } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { fileTypeFromBuffer } from "file-type";
import Inquiry from "../models/Inquiry.js";
import { MAX_INQUIRY_IMAGE_SIZE } from "../middlewares/inquiryUpload.js";
import { isPrivateSample } from "./mediaStorage.js";
import { readPrivateSample } from "./r2Service.js";

const objectId = /^[a-f0-9]{24}$/i;
const name = /^(?!con\.|prn\.|aux\.|nul\.|com\d\.|lpt\d\.)(?:[a-z0-9_-]+\.)+(?:jpe?g|png|gif|webp)$/i;
const mime = new Set(["image/jpeg","image/png","image/webp"]);

async function openLegacy(root, parts) {
  // No path joins on arbitrary request input. Reject junctions and hard links too.
  if (!name.test(parts.at(-1)) || parts.at(-1).length > 255) throw new Error();
  let dir = root;
  for (const segment of ["", ...parts.slice(0,-1)]) {
    dir = path.join(dir,segment);
    const s = await lstat(dir);
    if (!s.isDirectory() || s.isSymbolicLink()) throw new Error();
  }
  const target = path.join(dir,parts.at(-1));
  const s = await lstat(target);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1) throw new Error();
  const handle = await open(target,flags.O_RDONLY | (flags.O_NOFOLLOW || 0));
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.dev !== s.dev || actual.ino !== s.ino || actual.nlink !== 1)
      throw new Error();
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

// Do not expose the upload tree through express.static. Only old public image
// paths are routable. The private namespace is never mounted here.
export const legacyPublicImages = (root = path.resolve("uploads")) => async (req,res) => {
  let handle;
  try {
    const parts = decodeURIComponent(req.path).split("/").slice(1);
    const flat = parts.length === 2 && ["blogs","products","lookbook"].includes(parts[0]);
    const page = parts.length === 4 && parts[0] === "lookbook" && parts[1] === "catalogues" &&
      objectId.test(parts[2]);
    if (!["GET","HEAD"].includes(req.method) || !(flat || page)) throw new Error();
    handle = await openLegacy(root,parts);
    res.set("X-Content-Type-Options","nosniff").type(path.extname(parts.at(-1)));
    if (req.method === "HEAD") { await handle.close(); return res.end(); }
    const stream = handle.createReadStream();
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch {
    await handle?.close().catch(()=>{});
    res.sendStatus(404);
  }
};

export const sampleHandler = (root = path.resolve("uploads")) => async (req,res) => {
  res.set({"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"});
  res.vary("Authorization");
  const { id,index } = req.params;
  const deny = () => res.sendStatus(404);
  const actor = req.authUser;
  if (!objectId.test(id) || !/^[01]$/.test(index) ||
      !(actor.role === "admin" || (actor.role === "customer" && objectId.test(actor.id)))) return deny();
  try {
    const filter = { _id:id };
    if (actor.role !== "admin") filter.userId = actor.id;
    const row = await Inquiry.findOne(filter).select("sampleImages").read("primary").lean();
    const key = row?.sampleImages?.[Number(index)];
    if (typeof key !== "string") return deny();
    let bytes;
    if (isPrivateSample(String(row._id),key)) {
      bytes = await readPrivateSample(key,MAX_INQUIRY_IMAGE_SIZE);
    } else {
      const match = /^\/?uploads\/inquiries\/([a-z0-9_-]+\.(?:jpe?g|png|webp))$/i.exec(key);
      if (!match) return deny();
      const file = await openLegacy(root,["inquiries",match[1]]);
      try {
        const {size} = await file.stat();
        if (!size || size > MAX_INQUIRY_IMAGE_SIZE) return deny();
        bytes = Buffer.alloc(size);
        if ((await file.read(bytes,0,size,0)).bytesRead !== size) return deny();
      } finally { await file.close(); }
    }
    const type = await fileTypeFromBuffer(bytes);
    if (!mime.has(type?.mime)) return deny();
    res.set("Content-Disposition", 'inline; filename="sample-' + (Number(index)+1) + '.' + type.ext + '"');
    return res.type(type.mime).send(bytes);
  } catch { return deny(); }
};
