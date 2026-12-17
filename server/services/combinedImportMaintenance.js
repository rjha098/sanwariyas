// FILE: server/services/combinedImportMaintenance.js
// ACTION: NEW
import { lstat, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { combinedImportService } from "./combinedImportService.js";

const hour = 3600000;
const startedAt = Date.now() - process.uptime() * 1000;
const legacyName = /^\d{13}-\d{1,9}\.(csv|xlsx|zip)$/;

async function entries(root) {
  try {
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return [];
    if (process.getuid && info.uid !== process.getuid()) return [];
    return await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

// The legacy uploader runs in a single PM2 fork. Never touch this process's files.
export async function sweepOldBulkUploads(root, boot = startedAt) {
  const cutoff = Math.min(boot, Date.now() - 24 * hour);
  for (const item of await entries(root)) {
    if (!item.isFile() || !legacyName.test(item.name)) continue;
    if (Number(item.name.slice(0, 13)) >= cutoff) continue;
    const path = join(root, item.name);
    const s = await lstat(path);
    if (
      !s.isFile() ||
      s.nlink !== 1 ||
      s.mtimeMs >= cutoff ||
      s.ctimeMs >= cutoff
    )
      continue;
    if (process.getuid && s.uid !== process.getuid()) continue;
    await unlink(path);
  }
}

export function startImportMaintenance() {
  const root = join(tmpdir(), "sanwariyas-combined");
  const service = combinedImportService({ root });
  let running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try {
      await sweepOldBulkUploads(join(process.cwd(), "storage", "bulk-tmp"));
      const files = await entries(root);
      if (files.some((f) => f.isDirectory() && /^[a-f0-9]{64}$/.test(f.name))) {
        await service.cleanup("system:expired-staging", false);
      }
    } catch (error) {
      if (error.message !== "Another import or recovery is running.") {
        console.warn(
          "[combined-import] Temporary cleanup deferred until the next check.",
        );
      }
    } finally {
      running = false;
    }
  }
  setTimeout(sweep, 60000).unref();
  setInterval(sweep, hour).unref();
}
