// Only the two legacy local image stores. Catalogue assets have their own R2 lifecycle.
import fs from "node:fs";
import path from "node:path";

const image = /^(?:[a-z0-9_-]+\.)+(?:jpe?g|png|gif|webp)$/i;
const device = /^(?:con|prn|aux|nul|com\d|lpt\d)\./i;

function directory(dir, create) {
  if (create) {
    try { fs.mkdirSync(dir); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error("Unsafe image directory.");
}

// Resolve once, like express.static("uploads") in index.js. Never use a DB path as a root.
export function localImages(root) {
  function folder(area, create = false) {
    if (area !== "blogs" && area !== "lookbook") throw new Error("Invalid image area.");
    directory(root, create);
    const dir = path.join(root, area);
    directory(dir, create);
    return dir;
  }

  function remove(area, value, temporary = false) {
    if (typeof value !== "string") return false;
    const prefix = "uploads/" + area + "/";
    const relative = value.startsWith("/") ? value.slice(1) : value;
    if (!relative.startsWith(prefix)) return false;
    const name = relative.slice(prefix.length);
    if (name.length > 255 || device.test(name) ||
        !(image.test(name) || (temporary && /^\d+-\d+\.tmp$/.test(name)))) return false;

    let parent, fd;
    try {
      const dir = folder(area);
      let target = path.join(dir, name);
      // Pin the checked directory across unlink on Linux. Windows junctions
      // are rejected by lstat above. Only the service should own these directories.
      if (process.platform === "linux") {
        const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
        parent = fs.openSync(root, flags);
        fd = fs.openSync(path.join("/proc/self/fd", String(parent), area), flags);
        target = path.join("/proc/self/fd", String(fd), name);
      }
      const file = fs.lstatSync(target);
      if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1) return false;
      fs.unlinkSync(target);
      return true;
    } catch (error) {
      if (error.code !== "ENOENT") console.warn("Local image cleanup skipped.");
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (parent !== undefined) fs.closeSync(parent);
    }
  }

  return {
    folder,
    remove: (area, value) => remove(area, value),
    discard(area, file) {
      if (file?.destination !== path.join(root, area) || typeof file.filename !== "string")
        return false;
      return remove(area, "/uploads/" + area + "/" + file.filename, true);
    },
  };
}

export const images = localImages(path.resolve("uploads"));
