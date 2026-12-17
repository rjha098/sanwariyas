// FILE: server/tests/combinedImportScale.test.js
// ACTION: NEW
import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { stageImages } from "../services/combinedImportImages.js";
import { settings } from "../services/combinedImportStage.js";
import { uploadSession } from "../services/combinedImportStorage.js";
import { buildCombinedPlan } from "../utils/combinedImportPlan.js";

const stats = vi.hoisted(() => ({
  chunk: 32768,
  live: 0,
  peak: 0,
  calls: 0,
  buffers: 0,
}));

// Produce one input at a time, just as the ZIP visitor does.
vi.mock("../services/combinedImportZip.js", async (original) => ({
  ...(await original()),
  scanImageZip: async (_path, wanted, visit) => {
    const entries = [];
    for (const name of wanted.keys()) {
      const bytes = Buffer.alloc(stats.chunk);
      bytes.writeUInt32LE(entries.length);
      await visit(name, bytes);
      entries.push(name);
      if (entries.length % 32 === 0) {
        stats.buffers = Math.max(
          stats.buffers,
          process.memoryUsage().arrayBuffers,
        );
      }
    }
    return entries;
  },
}));

// 12,000 distinct source buffers produce 16 distinct outputs for deduplication.
vi.mock("node:worker_threads", async (original) => {
  const { EventEmitter } = await import("node:events");
  class FakeWorker extends EventEmitter {
    postMessage(bytes) {
      stats.calls++;
      stats.peak = Math.max(stats.peak, ++stats.live);
      setImmediate(() => {
        const buffer = Buffer.from([bytes.readUInt32LE(0) % 16]);
        stats.live--;
        this.emit("message", { buffer, extensions: ["jpg"] });
      });
    }
    async terminate() {}
  }
  return { ...(await original()), Worker: FakeWorker };
});

it("bounds concurrency and sampled input memory across 3000 SKUs and 12000 simulated photos", async () => {
  const dir = await mkdtemp(join(tmpdir(), "combined-scale-"));
  try {
    const rows = Array.from({ length: 12000 }, (_, i) => {
      const sku = "LOAD-" + Math.floor(i / 4);
      const details =
        i % 4
          ? {}
          : {
              name: "Suit " + sku,
              category: "Suits",
              price: "749",
              description: "Printed cotton suit",
            };
      return {
        row: i + 2,
        errors: [],
        warnings: [],
        values: {
          ...details,
          sku,
          colour: ["Red", "Blue", "Green", "Pink"][i % 4],
          pattern: "M1-L1-XL1-XXL1",
          sets: "2",
          imageFile: "img-" + i + ".jpg",
        },
      };
    });
    const sheet = { rows, warnings: [], info: [], hiddenRows: [] };
    const env = {
      COMBINED_IMPORT_SHARP_CONCURRENCY: "2",
      COMBINED_IMPORT_UPLOAD_CONCURRENCY: "2",
      COMBINED_IMPORT_FREE_SPACE_MB: "1",
    };
    const config = settings(env);
    Object.assign(stats, { live: 0, peak: 0, calls: 0, buffers: 0 });
    const baseline = process.memoryUsage().arrayBuffers;
    const stage = await stageImages(sheet, dir, config, env);
    const growth = Math.max(0, stats.buffers - baseline);
    expect(stage.processed).toBe(12000);
    expect(stage.images).toHaveLength(12000);
    expect(stats.calls).toBe(12000);
    expect(stats.live).toBe(0);
    expect(stats.peak).toBe(2);
    expect(growth).toBeLessThan((rows.length * stats.chunk) / 2);
    const plan = buildCombinedPlan(sheet, { entries: stage.entries });
    expect(plan.imageIssues).toEqual([]);
    expect(plan.groups.every((g) => g.status === "will-create")).toBe(true);
    expect(plan.totals).toEqual({
      products: 3000,
      newConfigurations: 3000,
      colourRows: 12000,
      sets: 24000,
      pieces: 96000,
      imageReferences: 12000,
    });

    let uploads = 0,
      active = 0,
      peak = 0;
    const publicUrlForKey = (key) => "https://images.example.test/" + key;
    const r2 = {
      publicUrlForKey,
      r2ObjectExists: async () => false,
      uploadBuffer: async (key) => {
        uploads++;
        peak = Math.max(peak, ++active);
        // Simulate an asynchronous upload even when the file reads finish apart.
        await pause(15);
        active--;
        return publicUrlForKey(key);
      },
    };
    const store = { images: { updateOne: async () => {} } };
    const upload = uploadSession(
      store,
      { _id: "a".repeat(64) },
      { ...stage, dir },
      [],
      r2,
      config,
      async () => {},
    );
    let references = 0;
    for (const group of plan.groups)
      references += (await upload(group.changes)).size;
    expect(references).toBe(12000);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(config.uploads);
    expect(active).toBe(0);
    expect(uploads).toBe(16);
    console.info("Simulated photos", {
      processed: stage.processed,
      workers: stats.peak,
      concurrentUploads: peak,
      uploads,
      sampledArrayBufferGrowthBytes: growth,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
