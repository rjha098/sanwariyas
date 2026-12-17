// FILE: server/services/combinedImportStage.js
// ACTION: NEW
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  statfs,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { zipLimits } from "./combinedImportZip.js";

const MB = 1024 ** 2;
const hour = 3600000;
const active = new Set();
export const sha = (data) => createHash("sha256").update(data).digest("hex");
export const randomId = () => randomBytes(32).toString("hex");
export const validId = (id) =>
  typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
export class ImportError extends Error {}
export function requireImport(condition, message) {
  if (!condition) throw new ImportError(message);
}

export function settings(env) {
  function get(suffix, fallback, max) {
    const key = "COMBINED_IMPORT_" + suffix;
    const n = Number(env[key] ?? fallback);
    requireImport(
      Number.isSafeInteger(n) && n > 0 && n <= max,
      `Invalid ${key}.`,
    );
    return n;
  }
  return {
    zip: zipLimits(env),
    workbook: get("MAX_XLSX_MB", 20, 40) * MB,
    sharp: get("SHARP_CONCURRENCY", 1, 2),
    uploads: get("UPLOAD_CONCURRENCY", 2, 4),
    pixels: get("MAX_PIXELS", 24000000, 40000000),
    side: get("MAX_DIMENSION", 10000, 16000),
    timeout: get("IMAGE_TIMEOUT_MS", 45000, 90000),
    reserve: get("FREE_SPACE_MB", 1024, 16384) * MB,
    ttl: get("PREVIEW_MINUTES", 60, 120) * 60000,
  };
}

export async function checkSpace(root, required) {
  const { bavail, bsize } = await statfs(root);
  requireImport(
    bavail * bsize >= required,
    "Insufficient temporary disk space.",
  );
}

async function fileSize(path, limit) {
  const s = await lstat(path);
  requireImport(
    s.isFile() && s.size > 0 && s.size <= limit,
    "Invalid staged file or size.",
  );
  return s.size;
}

export async function fileHash(path, limit, destination) {
  const hash = createHash("sha256");
  const size = await fileSize(path, limit);
  let bytes = 0;
  async function* checked(chunks) {
    for await (const chunk of chunks) {
      bytes += chunk.length;
      requireImport(bytes <= size, "File changed while reading.");
      hash.update(chunk);
      yield chunk;
    }
  }
  const source = createReadStream(path);
  if (destination) {
    await pipeline(
      source,
      checked,
      createWriteStream(destination, { mode: 0o600, flags: "wx" }),
    );
  } else {
    for await (const chunk of checked(source)) void chunk;
  }
  requireImport(bytes === size, "File changed while reading.");
  return hash.digest("hex");
}

async function hasPrivateWindowsAcl(root) {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const system = process.env.SystemRoot || process.env.SYSTEMROOT;
  if (!system) return false;

  // Ask Windows for numeric IDs only. The path is data, never command text.
  const exe = join(
    system,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const query = [
    '$ErrorActionPreference = "Stop"',
    "$acl = Get-Acl -LiteralPath $env:STAGE_ROOT",
    "$sid = [System.Security.Principal.SecurityIdentifier]",
    "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$acl.GetOwner($sid).Value",
    '$acl.GetAccessRules($true, $true, $sid) | Where-Object { $_.AccessControlType -eq "Allow" } | ForEach-Object { $_.IdentityReference.Value }',
  ].join("\n");

  const { stdout } = await promisify(execFile)(
    exe,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", query],
    {
      env: { SystemRoot: system, windir: system, STAGE_ROOT: root },
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 65536,
    },
  ).catch(() => {
    throw new ImportError("Unable to verify Windows staging permissions.");
  });

  const [user, owner, ...grants] = stdout.trim().split(/\r?\n/);
  const trusted = new Set([user, "S-1-5-18", "S-1-5-32-544"]);
  return (
    /^S-1-\d+(-\d+)+$/.test(user) &&
    trusted.has(owner) &&
    grants.includes(user) &&
    grants.every((id) => trusted.has(id) || id === "S-1-3-0")
  );
}

async function protectNewWindowsFolder(root) {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const system = process.env.SystemRoot || process.env.SYSTEMROOT;
  const run = (tool, args) =>
    promisify(execFile)(join(system, "System32", tool), args, {
      windowsHide: true,
      timeout: 10000,
    });
  try {
    const { stdout } = await run("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
    const sid = stdout.match(/"(S-1-\d+(?:-\d+)+)"\s*$/)?.[1];
    if (!sid) throw new Error();
    await run("icacls.exe", [root, "/grant:r", "*" + sid + ":(OI)(CI)F", "/L"]);
    await run("icacls.exe", [root, "/inheritance:r", "/L"]);
  } catch {
    throw new ImportError("Private staging directory required.");
  }
}

async function verifyFolder(root, created = false) {
  const stat = await lstat(root);
  const message = "Private staging directory required.";
  requireImport(stat.isDirectory() && !stat.isSymbolicLink(), message);
  if (process.platform === "win32") {
    if (created) await protectNewWindowsFolder(root);
    requireImport(await hasPrivateWindowsAcl(root), message);
  } else {
    requireImport(
      !(stat.mode & 0o077) &&
        (!process.getuid || stat.uid === process.getuid()),
      message,
    );
  }
}

async function prepareRoot(root) {
  const created = await mkdir(root, { recursive: true, mode: 0o700 });
  await verifyFolder(root, created !== undefined);
}

// Uploads and previews share the same expiry sweep. Keep live uploads active.
export async function withUploadDirectory(root, work) {
  await prepareRoot(root);
  const id = randomId();
  const dir = join(root, id);
  await mkdir(dir, { mode: 0o700 });
  active.add(id);
  const pulse = setInterval(() => {
    const now = new Date();
    void utimes(dir, now, now).catch(() => {});
  }, 30000).unref();
  try {
    if (process.platform === "win32") await verifyFolder(dir);
    return await work(dir);
  } finally {
    clearInterval(pulse);
    active.delete(id);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("[combined-import] Temporary upload cleanup deferred.");
    });
  }
}

export async function createStage(root, paths, config, build) {
  await prepareRoot(root);

  const xlsx = await fileSize(paths.xlsx, config.workbook);
  const zip = paths.zip ? await fileSize(paths.zip, config.zip.bytes) : 0;
  await checkSpace(root, config.reserve + xlsx + zip);
  const secret = randomId();
  const id = sha(secret);
  const dir = join(root, id);
  await mkdir(dir, { mode: 0o700 });
  active.add(id);
  const pulse = setInterval(() => {
    const now = new Date();
    void utimes(dir, now, now).catch(() => {});
  }, 30000).unref();
  try {
    if (process.platform === "win32") await verifyFolder(dir);
    const hashes = {
      xlsx: await fileHash(
        paths.xlsx,
        config.workbook,
        join(dir, "input.xlsx"),
      ),
      zip: zip
        ? await fileHash(paths.zip, config.zip.bytes, join(dir, "images.zip"))
        : null,
    };
    const { plan, ...privateData } = await build(dir);
    const expiresAt = Date.now() + config.ttl;
    const manifest = JSON.stringify({
      ...privateData,
      hashes,
      expiresAt,
      plan,
    });
    requireImport(
      Buffer.byteLength(manifest) <= 96 * MB,
      "Split this preview into smaller batches.",
    );
    await writeFile(join(dir, "preview.json"), manifest, {
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(join(dir, "expires"), String(expiresAt), {
      mode: 0o600,
      flag: "wx",
    });
    return { plan, previewToken: secret + sha(manifest), hashes, expiresAt };
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    clearInterval(pulse);
    active.delete(id);
  }
}

export function tokenParts(token) {
  requireImport(
    typeof token === "string" && /^[a-f0-9]{128}$/.test(token),
    "Invalid preview.",
  );
  return { id: sha(token.slice(0, 64)), seal: token.slice(64) };
}

export async function readStage(
  root,
  id,
  seal,
  actor,
  options,
  config,
  resume = false,
) {
  requireImport(validId(id) && validId(seal), "Invalid preview.");
  const dir = join(root, id);
  await verifyFolder(root);
  await verifyFolder(dir);
  const path = join(dir, "preview.json");
  await fileSize(path, 96 * MB);
  const data = await readFile(path);
  requireImport(sha(data) === seal, "Invalid preview.");
  const m = JSON.parse(data);
  requireImport(
    actor === m.actor &&
      JSON.stringify(options) === JSON.stringify(m.plan.options),
    "Preview owner or settings do not match.",
  );
  if (!resume)
    requireImport(
      m.expiresAt > Date.now(),
      "Preview expired. Check the files again.",
    );
  const { hashes } = m;
  requireImport(
    (await fileHash(join(dir, "input.xlsx"), config.workbook)) ===
      hashes.xlsx &&
      (!hashes.zip ||
        (await fileHash(join(dir, "images.zip"), config.zip.bytes)) ===
          hashes.zip),
    "Files changed after preview. Check the files again.",
  );
  return { ...m, dir };
}

// Run under the import lease. Preserve unfinished jobs even beyond preview expiry.
export async function sweepStages(root, jobs, guard) {
  try { await verifyFolder(root); }
  catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
  const entries = await readdir(root, { withFileTypes: true }).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  let removed = 0;
  for (const entry of entries) {
    const id = entry.name;
    if (!entry.isDirectory() || !validId(id) || active.has(id)) continue;
    const dir = join(root, id);
    if (Date.now() - (await lstat(dir)).mtimeMs < 3 * hour) continue;
    const expires = await readFile(join(dir, "expires"), "utf8").catch((e) => {
      if (e.code === "ENOENT") return "0";
      throw e;
    });
    if (Number(expires) > Date.now()) continue;
    const job = await jobs.findOne({ _id: id });
    if (job && !job.finished) continue;
    await guard();
    await rm(dir, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
