// // FILE: server/utils/pageLabel.js
// // Reads the design label printed on a catalogue page, e.g.
// //   "S - 761(A) / Pure Cotton Fabric / M To 3XL / 335 /-"
// // and returns { code: "S-761(A)", details: "Pure Cotton Fabric / M To 3XL / 335 /-" }.
// //
// // Order: 1) real PDF text (pdftotext - fast, exact)
// //        2) OCR with Tesseract on the rendered page (only if installed)
// // Anything missing or unreadable returns null and the caller keeps the
// // automatic SW-xxxx style number.
// import { execFile } from "child_process";
// import fsp from "fs/promises";
// import path from "path";

// const run = (bin, args, timeout) =>
//   new Promise((resolve, reject) => {
//     execFile(
//       bin,
//       args,
//       { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
//       (err, stdout) => (err ? reject(err) : resolve(stdout)),
//     );
//   });

// const CODE_RE = /^[A-Z][A-Z0-9 .'()&_-]{0,30}$|^\d[A-Z0-9 .'()&_-]{1,30}$/;

// const cleanCode = (raw) =>
//   String(raw)
//     .toUpperCase()
//     .replace(/[\u2010-\u2015\u2212]/g, "-")
//     .replace(/[`’‘]/g, "'")
//     .replace(/\s*-\s*/g, "-")
//     .replace(/\s*\(\s*/g, "(")
//     .replace(/\s*\)\s*/g, ")")
//     .replace(/\s+/g, " ")
//     .replace(/^[^A-Z0-9]+|[^A-Z0-9)]+$/g, "")
//     .trim();

// export const removePrintedPrice = (value = "") => {
//   return String(value)
//     .replace(
//       /\b(?:price|rate|mrp|cost|wholesale\s+price)\s*[:=-]?\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:\/-)?/gi,
//       "",
//     )
//     .replace(/(?:₹|rs\.?\s*|inr\s*)\d[\d,]*(?:\.\d{1,2})?\s*(?:\/-)?/gi, "")
//     .replace(/\b\d[\d,]*(?:\.\d{1,2})?\s*\/\s*-/g, "")
//     .split("/")
//     .map((part) => part.trim())
//     .filter(
//       (part) => part && !/^\d[\d,]*(?:\.\d{1,2})?$/.test(part) && part !== "-",
//     )
//     .join(" / ")
//     .replace(/\s+/g, " ")
//     .trim();
// };

// const SIZE_ORDER = [
//   "XS",
//   "S",
//   "M",
//   "L",
//   "XL",
//   "XXL",
//   "3XL",
//   "4XL",
//   "5XL",
//   "6XL",
//   "7XL",
// ];

// const normalizeSize = (value) => {
//   const size = String(value).toUpperCase();

//   if (size === "2XL") return "XXL";
//   if (size === "XXXL") return "3XL";
//   if (size === "XXXXL") return "4XL";

//   return size;
// };

// export const extractStructuredDetails = (code = "", rawDetails = "") => {
//   const description = removePrintedPrice(rawDetails);

//   const parts = description
//     .split("/")
//     .map((part) => part.trim())
//     .filter(Boolean);

//   const fabric =
//     parts.find((part) =>
//       /\b(cotton|rayon|silk|linen|viscose|georgette|chiffon|crepe|muslin|organza|polyester|fabric)\b/i.test(
//         part,
//       ),
//     ) || "";

//   const sizePattern = "(?:XXXXL|XXXL|XXL|[2-7]XL|XL|XS|S|M|L)";

//   const rangePattern = new RegExp(
//     `\\b(${sizePattern})\\s*(?:TO|[-–—])\\s*(${sizePattern})\\b`,
//     "i",
//   );

//   const range = description.match(rangePattern);

//   let sizes = [];

//   if (range) {
//     const start = SIZE_ORDER.indexOf(normalizeSize(range[1]));

//     const end = SIZE_ORDER.indexOf(normalizeSize(range[2]));

//     if (start >= 0 && end >= start) {
//       sizes = SIZE_ORDER.slice(start, end + 1);
//     }
//   }

//   if (!sizes.length) {
//     const matches = description.match(new RegExp(`\\b${sizePattern}\\b`, "gi"));

//     sizes = [...new Set((matches || []).map(normalizeSize))];
//   }

//   const colourMatch = description.match(
//     /\b(?:colour|color)\s*[:=-]\s*([^/]+)/i,
//   );

//   return {
//     productCode: String(code).trim().slice(0, 40),
//     fabric: fabric.slice(0, 150),
//     sizes,
//     colour: colourMatch ? colourMatch[1].trim().slice(0, 100) : "",
//     description: description.slice(0, 2000),
//   };
// };
// // Pure function: picks the first "CODE / detail / detail ..." line.
// export const parsePageLabel = (text) => {
//   const lines = String(text || "")
//     .replace(/[|\\]/g, "/")
//     .split(/\r?\n/)
//     .map((l) => l.replace(/\s+/g, " ").trim())
//     .filter(Boolean);

//   for (const line of lines) {
//     const parts = line
//       .split("/")
//       .map((p) => p.trim())
//       .filter(Boolean);
//     if (parts.length < 3) continue; // a real label has code + at least two details
//     const code = cleanCode(parts[0]);
//     if (code.length < 3 || code.length > 30) continue;
//     // a real design code has letters AND digits (S-761(A), SU'B-31); bare
//     // numbers are usually OCR noise such as page furniture or prices
//     if (!/\d/.test(code) || !/[A-Z]/.test(code) || !CODE_RE.test(code))
//       continue;
//     // and the rest of the line must read like words (fabric / size / rate)
//     if (!/[A-Za-z]{3,}/.test(parts.slice(1).join(" "))) continue;
//     const details = parts
//       .slice(1)
//       .join(" / ")
//       .replace(/ \/ -$/, " /-")
//       .slice(0, 200);
//     const extractedDetails = extractStructuredDetails(code, details);

//     return {
//       code: code.slice(0, 40),
//       details: extractedDetails.description,
//       extractedDetails,
//     };
//   }
//   return null;
// };

// let ocrAvailable = null; // cached after the first check
// const hasTesseract = async (cfg) => {
//   if (cfg.ocrMode === "off") return false;
//   if (ocrAvailable !== null) return ocrAvailable;
//   try {
//     await run(cfg.tesseract, ["--version"], 10000);
//     ocrAvailable = true;
//   } catch {
//     ocrAvailable = false;
//     console.warn(
//       "[lookbook-pdf] Tesseract not found - style numbers from images are skipped. Set TESSERACT_PATH or install Tesseract to enable OCR.",
//     );
//   }
//   return ocrAvailable;
// };

// // Small label text on a photo only OCRs reliably after upscaling + a hard
// // black/white threshold. `invert` handles light text on a dark label.
// const ocrImage = async (cfg, sharp, pngPath, workDir, tag, region, invert) => {
//   const prepared = path.join(workDir, `ocr-${tag}.png`);
//   try {
//     const opts = { limitInputPixels: cfg.maxInputPixels };
//     const meta = await sharp(pngPath, opts).metadata();
//     let img = sharp(pngPath, opts);
//     if (region === "bottom") {
//       const top = Math.floor(meta.height * 0.68);
//       img = img.extract({
//         left: 0,
//         top,
//         width: meta.width,
//         height: meta.height - top,
//       });
//     }
//     img = img.grayscale().resize({ width: 2400 }).normalise();
//     if (invert) img = img.negate();
//     await img.threshold(120).png().toFile(prepared);
//     return await run(
//       cfg.tesseract,
//       [prepared, "stdout", "-l", "eng", "--psm", "6"],
//       cfg.ocrTimeoutMs,
//     );
//   } finally {
//     await fsp.rm(prepared, { force: true });
//   }
// };

// const OCR_PASSES = [
//   { region: "bottom", invert: false },
//   { region: "bottom", invert: true },
//   { region: "full", invert: false },
// ];

// // Never throws: label reading must not be able to fail a catalogue.
// export const readPageLabel = async ({
//   cfg,
//   sharp,
//   pdfPath,
//   page,
//   pngPath,
//   workDir,
// }) => {
//   try {
//     const text = await run(
//       cfg.pdftotext,
//       ["-f", String(page), "-l", String(page), "-layout", pdfPath, "-"],
//       cfg.toolTimeoutMs,
//     ).catch(() => "");
//     const fromText = parsePageLabel(text);
//     if (fromText) return { ...fromText, source: "pdf-text" };

//     if (!(await hasTesseract(cfg))) return null;
//     for (const [i, pass] of OCR_PASSES.entries()) {
//       const out = await ocrImage(
//         cfg,
//         sharp,
//         pngPath,
//         workDir,
//         `${page}-${i}`,
//         pass.region,
//         pass.invert,
//       ).catch(() => "");
//       const found = parsePageLabel(out);
//       if (found) return { ...found, source: "ocr" };
//     }
//     return null;
//   } catch {
//     return null;
//   }
// };

// FILE: server/utils/pageLabel.js

import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";

const run = (bin, args, timeout) =>
  new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

const CODE_RE = /^[A-Z][A-Z0-9 .'()&_-]{0,38}$|^\d[A-Z0-9 .'()&_-]{1,38}$/;

const cleanCode = (raw) =>
  String(raw || "")
    .toUpperCase()
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[`’‘]/g, "'")
    .replace(/\s*-\s*/g, "-")
    .replace(/\s*\(\s*/g, "(")
    .replace(/\s*\)\s*/g, ")")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Z0-9]+|[^A-Z0-9)]+$/g, "")
    .trim();

const validCode = (code) =>
  code.length >= 3 &&
  code.length <= 40 &&
  /\d/.test(code) &&
  /[A-Z]/.test(code) &&
  CODE_RE.test(code);

const cleanText = (value) =>
  String(value || "")
    .replace(/[|\\]/g, "/")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/[^\S\r\n]+/g, " ")
    .trim();

export const removePrintedPrice = (value = "") =>
  cleanText(value)
    .replace(
      /\b(?:wholesale\s+price|selling\s+price|price|rate|mrp|cost)\s*[:=-]?\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:\/\s*-)?/gi,
      "",
    )
    .replace(
      /(?:₹|\brs\.?\s*|\binr\s*)\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:\/\s*-)?/gi,
      "",
    )
    .replace(/\b\d[\d,]*(?:\.\d{1,2})?\s*\/\s*-/g, "")
    .split(/[\/\r\n]+/)
    .map((part) => part.trim())
    .filter(
      (part) => part && part !== "-" && !/^\d[\d,]*(?:\.\d{1,2})?$/.test(part),
    )
    .join(" / ")
    .replace(/\s+/g, " ")
    .trim();

const SIZE_ORDER = [
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "3XL",
  "4XL",
  "5XL",
  "6XL",
  "7XL",
];

const SIZE_PATTERN = "(?:XXXXL|XXXL|XXL|[2-7]XL|XL|XS|S|M|L)";

const FABRIC_PATTERN =
  /\b(cotton|rayon|silk|linen|viscose|georgette|chiffon|crepe|muslin|organza|polyester|modal|chanderi|cambric|mulmul|fabric)\b/i;

const normalizeSize = (value) => {
  const size = String(value).toUpperCase();

  if (size === "2XL") return "XXL";
  if (size === "XXXL") return "3XL";
  if (size === "XXXXL") return "4XL";

  return size;
};

const extractSizes = (description) => {
  const found = new Set();

  const rangePattern = new RegExp(
    `\\b(${SIZE_PATTERN})\\s*(?:TO|-)\\s*(${SIZE_PATTERN})\\b`,
    "gi",
  );

  for (const match of description.matchAll(rangePattern)) {
    const start = SIZE_ORDER.indexOf(normalizeSize(match[1]));

    const end = SIZE_ORDER.indexOf(normalizeSize(match[2]));

    if (start >= 0 && end >= start) {
      for (const size of SIZE_ORDER.slice(start, end + 1)) {
        found.add(size);
      }
    }
  }

  const sizePattern = new RegExp(`\\b${SIZE_PATTERN}\\b`, "gi");

  for (const size of description.match(sizePattern) || []) {
    found.add(normalizeSize(size));
  }

  return SIZE_ORDER.filter((size) => found.has(size));
};

export const extractStructuredDetails = (code = "", rawDetails = "") => {
  const description = removePrintedPrice(rawDetails).replace(
    /\bcottan\b/gi,
    "Cotton",
  );

  const parts = description
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);

  const fabricPart =
    parts.find((part) => /^fabric\s*[:=-]/i.test(part)) ||
    parts.find((part) => FABRIC_PATTERN.test(part)) ||
    "";

  const fabric = fabricPart
    .replace(/^fabric\s*[:=-]\s*/i, "")
    .split(/\b(?:sizes?|colour|color|description)\s*[:=-]/i)[0]
    .trim();

  const colourMatch = description.match(
    /\b(?:colour|color)\s*[:=-]\s*([^/]+)/i,
  );

  return {
    productCode: String(code).trim().slice(0, 40),
    fabric: fabric.slice(0, 150),
    sizes: extractSizes(description),
    colour: colourMatch
      ? colourMatch[1]
          .split(/\b(?:sizes?|fabric)\s*[:=-]/i)[0]
          .trim()
          .slice(0, 100)
      : "",
    description: description.slice(0, 2000),
  };
};

const buildLabel = (code, rawDetails) => {
  const extractedDetails = extractStructuredDetails(code, rawDetails);

  return {
    code,
    details: extractedDetails.description,
    extractedDetails,
  };
};

export const parsePageLabel = (text) => {
  const normalized = cleanText(text);

  if (!normalized) return null;

  const lines = normalized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  // Existing slash-separated labels.
  for (const line of lines) {
    const parts = line
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length < 2) continue;

    const code = cleanCode(
      parts[0].replace(
        /^(?:product\s+code|design\s+(?:code|no\.?)|style\s+(?:code|no\.?)|code)\s*[:=-]\s*/i,
        "",
      ),
    );

    if (!validCode(code)) continue;

    const rawDetails = parts.slice(1).join(" / ");

    if (!/[A-Za-z]{3,}/.test(rawDetails)) {
      continue;
    }

    return buildLabel(code, rawDetails);
  }

  // Explicit multiline product code.
  const codePattern =
    /^(?:product\s+code|design\s+(?:code|no\.?|number)|style\s+(?:code|no\.?|number)|item\s+code|code|sku)\s*[:=-]\s*(.+)$/i;

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(codePattern);

    if (!match) continue;

    const code = cleanCode(match[1].split("/")[0]);

    if (!validCode(code)) continue;

    const following = [];

    for (let j = i + 1; j < Math.min(lines.length, i + 9); j++) {
      if (codePattern.test(lines[j])) break;

      following.push(lines[j]);
    }

    const inlineDetails = match[1].split("/").slice(1).join(" / ");

    return buildLabel(
      code,
      [inlineDetails, ...following].filter(Boolean).join(" / "),
    );
  }

  // Standalone design code followed by details.
  for (let i = 0; i < lines.length - 1; i++) {
    const code = cleanCode(lines[i]);

    if (!validCode(code)) continue;

    if (code.split(/\s+/).length > 3) continue;

    const following = lines.slice(i + 1, i + 7).join(" / ");

    if (!FABRIC_PATTERN.test(following)) {
      continue;
    }

    return buildLabel(code, following);
  }

  return null;
};

let ocrAvailable = null;

const hasTesseract = async (cfg) => {
  if (cfg.ocrMode === "off") return false;

  if (ocrAvailable !== null) {
    return ocrAvailable;
  }

  try {
    await run(cfg.tesseract, ["--version"], 10000);

    ocrAvailable = true;
  } catch {
    ocrAvailable = false;

    console.warn("[lookbook-pdf] Tesseract unavailable. Check TESSERACT_PATH.");
  }

  return ocrAvailable;
};

const ocrImage = async (cfg, sharp, pngPath, workDir, tag, region, invert) => {
  const prepared = path.join(workDir, `ocr-${tag}.png`);

  try {
    const options = {
      limitInputPixels: cfg.maxInputPixels,
    };

    const metadata = await sharp(pngPath, options).metadata();

    if (!metadata.width || !metadata.height) {
      return "";
    }

    let image = sharp(pngPath, options);

    if (region === "bottom") {
      const top = Math.floor(metadata.height * 0.65);

      image = image.extract({
        left: 0,
        top,
        width: metadata.width,
        height: metadata.height - top,
      });
    }

    image = image
      .flatten({ background: "#ffffff" })
      .grayscale()
      .resize({
        width: 2400,
        height: 2400,
        fit: "inside",
      })
      .normalise();

    if (invert) image = image.negate();

    await image.threshold(120).png().toFile(prepared);

    return await run(
      cfg.tesseract,
      [prepared, "stdout", "-l", "eng", "--psm", "6"],
      cfg.ocrTimeoutMs,
    );
  } finally {
    await fsp
      .rm(prepared, {
        force: true,
      })
      .catch(() => {});
  }
};

const OCR_PASSES = [
  { region: "bottom", invert: false },
  { region: "bottom", invert: true },
  { region: "full", invert: false },
];

export const readPageLabel = async ({
  cfg,
  sharp,
  pdfPath,
  page,
  pngPath,
  workDir,
}) => {
  try {
    const text = await run(
      cfg.pdftotext,
      ["-f", String(page), "-l", String(page), "-layout", pdfPath, "-"],
      cfg.toolTimeoutMs,
    ).catch(() => "");

    const fromText = parsePageLabel(text);

    if (fromText) {
      return {
        ...fromText,
        source: "pdf-text",
      };
    }

    if (!(await hasTesseract(cfg))) {
      return null;
    }

    for (const [i, pass] of OCR_PASSES.entries()) {
      const output = await ocrImage(
        cfg,
        sharp,
        pngPath,
        workDir,
        `${page}-${i}`,
        pass.region,
        pass.invert,
      ).catch(() => "");

      const found = parsePageLabel(output);

      if (found) {
        return {
          ...found,
          source: "ocr",
        };
      }
    }

    return null;
  } catch {
    return null;
  }
};
