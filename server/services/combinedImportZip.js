// FILE: server/services/combinedImportZip.js
// ACTION: NEW
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { crc32, createInflateRaw } from "node:zlib";
import { normalizeImageName } from "../utils/bulkImportRules.js";
import { cleanText } from "../utils/combinedImportRules.js";

const MB = 1024 ** 2;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const u16 = (b, i) => b.readUInt16LE(i);
const u32 = (b, i) => b.readUInt32LE(i);

export class ZipError extends Error {}
function check(ok, message = "Corrupt or incomplete images ZIP.") {
  if (!ok) throw new ZipError(message);
}

export function zipLimits(env = process.env) {
  function limit(name, fallback, max) {
    const key = `COMBINED_IMPORT_${name}`;
    const n = Number(env[key] ?? fallback);
    check(Number.isSafeInteger(n) && n > 0 && n <= max, `Invalid ${key}.`);
    return n;
  }
  return {
    bytes: limit("MAX_ZIP_MB", 2048, 4095) * MB,
    expanded: limit("MAX_UNCOMPRESSED_MB", 8192, 32768) * MB,
    image: limit("MAX_IMAGE_MB", 30, 30) * MB,
    entries: limit("MAX_ZIP_ENTRIES", 30000, 65534),
    ratio: limit("MAX_ZIP_RATIO", 100, 500),
    directory: limit("MAX_DIRECTORY_MB", 16, 32) * MB,
    name: limit("MAX_PATH_BYTES", 512, 1024),
  };
}

async function read(file, position, size) {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; ) {
    const { bytesRead } = await file.read(b, i, size - i, position + i);
    check(bytesRead > 0);
    i += bytesRead;
  }
  return b;
}

// Read the bounded directory only. Reject split archives and ZIP64 sentinels.
async function index(file, limits) {
  const stat = await file.stat();
  const size = stat.size;
  check(
    stat.isFile() && size >= 22 && size <= limits.bytes,
    "Invalid ZIP size.",
  );
  const tail = await read(
    file,
    Math.max(0, size - 65557),
    Math.min(size, 65557),
  );
  let end = tail.length - 22;
  while (
    end >= 0 &&
    (u32(tail, end) !== 0x06054b50 ||
      end + 22 + u16(tail, end + 20) !== tail.length)
  )
    end--;
  check(end >= 0);
  const count = u16(tail, end + 10);
  const length = u32(tail, end + 12);
  const offset = u32(tail, end + 16);
  check(
    !u32(tail, end + 4) &&
      u16(tail, end + 8) === count &&
      count !== 65535 &&
      offset + length === size - tail.length + end,
    "Use a single standard ZIP without ZIP64.",
  );
  check(
    count <= limits.entries && length <= limits.directory,
    "ZIP directory limit exceeded.",
  );
  const b = await read(file, offset, length);
  const list = [];
  let at = 0,
    expanded = 0,
    compressed = 0;
  for (let i = 0; i < count; i++) {
    check(at + 46 <= length && u32(b, at) === 0x02014b50 && !u16(b, at + 34));
    const flags = u16(b, at + 8);
    const method = u16(b, at + 10);
    const packed = u32(b, at + 20);
    const bytes = u32(b, at + 24);
    const n = u16(b, at + 28);
    const attributes = u32(b, at + 38);
    const kind = (attributes >>> 16) & 0xf000;
    const next = at + 46 + n + u16(b, at + 30) + u16(b, at + 32);
    check(n && n <= limits.name && next <= length);
    check(!(flags & 0x2041), "Encrypted ZIP entries are unsupported.");
    check(
      !(flags & ~0x080e) && [0, 8].includes(method),
      "Unsupported ZIP compression.",
    );
    const raw = b.subarray(at + 46, at + 46 + n);
    const path = decoder.decode(raw);
    const directory = path.endsWith("/");
    const parts = (directory ? path.slice(0, -1) : path).split("/");
    check(
      !/[\\:]/.test(path) &&
        parts.every((p) => !["", ".", ".."].includes(cleanText(p))),
      "Unsafe ZIP entry path.",
    );
    check(
      (!kind || kind === (directory ? 0x4000 : 0x8000)) &&
        !(attributes & 0x408) &&
        (directory ? !bytes : !(attributes & 16)),
      "Only regular files and directories are allowed in the ZIP.",
    );
    check(
      directory ||
        !/\.(zip|[jxw]ar|rar|7z|tar|gz|xz|bz2|xlsx|docx|pptx)$/i.test(
          cleanText(path),
        ),
      "Nested archives are unsupported.",
    );
    expanded += bytes;
    compressed += packed;
    check(
      bytes <= limits.image &&
        expanded <= limits.expanded &&
        bytes <= packed * limits.ratio,
      "ZIP size or compression ratio limit exceeded.",
    );
    check(method !== 0 || bytes === packed);
    list.push({
      path,
      name: normalizeImageName(cleanText(path)),
      uncompressedSize: bytes,
      type: directory ? "Directory" : "File",
      raw,
      flags,
      method,
      packed,
      crc: u32(b, at + 16),
      start: u32(b, at + 42),
    });
    at = next;
  }
  check(at === length && expanded <= compressed * limits.ratio);
  list.sort((a, b) => a.start - b.start);
  check((list[0]?.start ?? offset) === 0);
  return { list, offset };
}

async function streamEntry(file, entry, end, keep) {
  const {
    start,
    raw,
    flags,
    method,
    packed,
    crc,
    uncompressedSize: bytes,
  } = entry;
  check(start + 30 <= end);
  const h = await read(file, start, 30);
  check(
    u32(h, 0) === 0x04034b50 &&
      u16(h, 6) === flags &&
      u16(h, 8) === method &&
      u16(h, 26) === raw.length,
  );
  const data = start + 30 + raw.length + u16(h, 28);
  check(
    data + packed <= end &&
      raw.equals(await read(file, start + 30, raw.length)),
  );
  const matches = (b, i) =>
    u32(b, i) === crc && u32(b, i + 4) === packed && u32(b, i + 8) === bytes;
  if (flags & 8) {
    const n = end - data - packed;
    check(n === 12 || n === 16);
    const desc = await read(file, data + packed, n);
    check((n === 12 || u32(desc, 0) === 0x08074b50) && matches(desc, n - 12));
  } else check(data + packed === end && matches(h, 14));

  const output = keep ? Buffer.alloc(bytes) : null;
  let actual = 0,
    sum = 0;
  if (packed) {
    async function* input() {
      for (let i = 0; i < packed; i += 65536) {
        yield await read(file, data + i, Math.min(65536, packed - i));
      }
    }
    const prefix = Buffer.alloc(6);
    const inflate = method === 8 ? createInflateRaw() : null;
    await pipeline(input, ...(inflate ? [inflate] : []), async (chunks) => {
      for await (const chunk of chunks) {
        check(
          actual + chunk.length <= bytes,
          "ZIP entry exceeds its declared size.",
        );
        if (actual < 6) chunk.copy(prefix, actual, 0, 6 - actual);
        if (output) chunk.copy(output, actual);
        sum = crc32(chunk, sum);
        actual += chunk.length;
      }
    });
    if (inflate) check(inflate.bytesWritten === packed);
    check(
      !/^(504b0304|504b0506|377abcaf271c|52617221|1f8b|fd377a585a00)/.test(
        prefix.toString("hex"),
      ),
      "Nested archives are unsupported.",
    );
  } else check(method === 0);
  check(
    actual === bytes && sum === crc,
    "ZIP entry size or checksum mismatch.",
  );
  return output;
}

// Verify even unused entries. Never extract paths or pick a duplicate by order.
// The visitor may stage private results only, until the whole ZIP is verified.
export async function scanImageZip(path, wanted, visit, env = process.env) {
  const limits = zipLimits(env);
  let file;
  try {
    file = await open(path, "r");
    const { list, offset } = await index(file, limits);
    const counts = new Map();
    const entries = [];
    for (const { name, type, path, uncompressedSize } of list) {
      if (type !== "File") continue;
      entries.push({ type, path, uncompressedSize });
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    for (const [i, entry] of list.entries()) {
      const { name, type, uncompressedSize } = entry;
      const keep =
        type === "File" &&
        uncompressedSize > 0 &&
        counts.get(name) === 1 &&
        wanted.has(name);
      const buffer = await streamEntry(
        file,
        entry,
        list[i + 1]?.start ?? offset,
        keep,
      );
      if (buffer) await visit(name, buffer);
    }
    return entries;
  } catch (error) {
    if (error instanceof ZipError) throw error;
    if (error.code === "ENOSPC")
      throw new ZipError("Insufficient temporary disk space.");
    throw new ZipError(
      "Cannot verify or stage the images ZIP. Check the archive and retry.",
    );
  } finally {
    await file?.close().catch(() => {});
  }
}
