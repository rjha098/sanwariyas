// FILE: server/services/combinedImportImages.js
// ACTION: NEW
import { Worker, parentPort, workerData } from "node:worker_threads";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import { fileTypeFromBuffer } from "file-type";
import { optimizeImage } from "./imageService.js";
import { parseImageNames } from "../utils/combinedImportRules.js";
import { checkSpace, sha } from "./combinedImportStage.js";
import { scanImageZip } from "./combinedImportZip.js";

const task = "combined-image";
const formats = new Map([
  ["image/jpeg", ["jpg", "jpeg"]],
  ["image/png", ["png"]],
  ["image/gif", ["gif"]],
  ["image/webp", ["webp"]],
  ["image/tiff", ["tif", "tiff"]],
  ["image/avif", ["avif"]],
  ["image/heic", ["heic", "heif"]],
  ["image/heif", ["heic", "heif"]],
]);

async function convert(bytes, config) {
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = await fileTypeFromBuffer(input);
  const extensions = formats.get(type?.mime);
  if (!extensions) return null;
  const { pixels, side } = config;
  const safe = (w, h) =>
    w > 0 && h > 0 && w <= side && h <= side && w * h <= pixels;
  // Check HEIF spatial extents before the separate HEIC decoder allocates RGBA.
  if (extensions.includes("heic")) {
    let count = 0;
    for (
      let p = input.indexOf("ispe");
      p >= 0;
      p = input.indexOf("ispe", p + 4)
    ) {
      if (
        ++count > 128 ||
        p + 16 > input.length ||
        !safe(input.readUInt32BE(p + 8), input.readUInt32BE(p + 12))
      )
        return null;
    }
    if (!count) return null;
  }
  const meta = await sharp(input, {
    limitInputPixels: pixels,
    failOn: "warning",
  }).metadata();
  if (
    !safe(meta.width, meta.height) ||
    (meta.pages ?? 1) * meta.width * meta.height > pixels
  ) {
    return null;
  }
  const result = await optimizeImage(input);
  return { buffer: result.buffer, legacy: result.hash, extensions };
}

if (workerData?.task === task) {
  sharp.concurrency(1);
  parentPort.on("message", async (input) => {
    try {
      parentPort.postMessage(await convert(input, workerData.config));
    } catch {
      parentPort.postMessage(null);
    }
  });
}

function converter(config) {
  let worker;
  async function close() {
    const old = worker;
    worker = null;
    if (old) await old.terminate();
  }
  async function run(buffer) {
    worker ??= new Worker(new URL(import.meta.url), {
      workerData: { task, config },
      execArgv: [],
      env: { SHARP_CONCURRENCY: "1" },
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
      },
    });
    const result = await new Promise((resolve) => {
      const timeout = setTimeout(failed, config.timeout);
      function failed() {
        finish(null);
      }
      function finish(value) {
        clearTimeout(timeout);
        worker.off("error", failed).off("exit", failed).off("message", finish);
        resolve(value);
      }
      worker.once("error", failed).once("exit", failed).once("message", finish);
      worker.postMessage(buffer);
    });
    if (!result) await close();
    return result;
  }
  return { run, close };
}

export async function stageImages(sheet, dir, config, env) {
  const wanted = new Map();
  for (const line of sheet.rows) {
    let names;
    try {
      names = parseImageNames(line.values.imageFile);
    } catch {
      continue;
    } // The planner reports malformed cells with their row numbers.
    for (const name of names) {
      if (!wanted.has(name)) wanted.set(name, []);
      wanted.get(name).push(line);
    }
  }
  const cache = new Map();
  const outputs = new Set();
  const images = [];
  const slots = Array.from({ length: config.sharp }, () => ({
    worker: converter(config),
  }));
  async function processOne(worker, bytes) {
    const result = await worker.run(bytes);
    if (!result) return null;
    const { buffer, legacy, extensions } = result;
    const hash = sha(buffer);
    if (!outputs.has(hash)) {
      outputs.add(hash);
      await checkSpace(dir, config.reserve + buffer.length * slots.length);
      await writeFile(join(dir, hash), buffer, { flag: "wx", mode: 0o600 });
    }
    return { hash, legacy, extensions };
  }
  let failure;
  async function visit(name, bytes) {
    if (failure) throw failure;
    const source = sha(bytes);
    let slot = slots.find((s) => !s.pending);
    if (!slot) {
      await Promise.race(slots.map((s) => s.pending));
      if (failure) throw failure;
      slot = slots.find((s) => !s.pending);
    }
    if (!cache.has(source)) cache.set(source, processOne(slot.worker, bytes));
    slot.pending = cache
      .get(source)
      .then((result) => {
        if (!result?.extensions.includes(name.split(".").pop())) {
          for (const line of wanted.get(name)) {
            line.errors.push(
              `Invalid, oversized or mismatched image: ${name}.`,
            );
          }
        } else
          images.push({
            name,
            source,
            hash: result.hash,
            legacy: result.legacy,
          });
      })
      .catch((error) => {
        failure = error;
      })
      .finally(() => {
        slot.pending = null;
      });
  }
  let entries;
  try {
    entries = await scanImageZip(join(dir, "images.zip"), wanted, visit, env);
  } finally {
    await Promise.all(slots.map((s) => s.pending));
    await Promise.all(slots.map((s) => s.worker.close()));
  }
  if (failure) throw failure;
  return { entries, images, processed: cache.size };
}
