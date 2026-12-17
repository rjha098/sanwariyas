// FILE: server/services/r2Service.js
// All Cloudflare R2 access lives here. R2 speaks the S3 API, so the AWS SDK v3
// S3 client is used — it is only a library, not a separate storage service.

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";

import fs from "node:fs";
import fsp from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { retainImportImage } from "./importGuard.js";

const REQUIRED_ENV = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_PUBLIC_URL",
];

let client = null;

export const getMissingR2Env = () => {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  // Common mistake: pasting the S3 API endpoint (…r2.cloudflarestorage.com) as
  // the public URL. That address needs a secret key, so browsers can never load
  // images from it. Public URL must be https://pub-xxxxx.r2.dev or a custom domain.
  if (
    process.env.R2_PUBLIC_URL &&
    /cloudflarestorage\.com/i.test(process.env.R2_PUBLIC_URL)
  ) {
    missing.push(
      "R2_PUBLIC_URL (must be the bucket's public https://pub-xxxx.r2.dev or custom-domain URL, not the cloudflarestorage.com API endpoint)",
    );
  }
  return missing;
};

export const isR2Configured = () => getMissingR2Env().length === 0;

const publicBase = () => (process.env.R2_PUBLIC_URL || "").replace(/\/+$/, "");

const getClient = () => {
  if (client) return client;
  const missing = getMissingR2Env();
  if (missing.length) {
    throw new Error(
      `Cloudflare R2 is not configured. Missing: ${missing.join(", ")}`,
    );
  }
  client = new S3Client({
    region: "auto",
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
    // R2 does not support the SDK's newer default checksum headers.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return client;
};

export const publicUrlForKey = (key) => `${publicBase()}/${key}`;

const resolveBucket = (privateObject = false) => {
  const bucket = privateObject
    ? process.env.R2_PRIVATE_BUCKET
    : process.env.R2_BUCKET;

  if (!bucket) {
    throw new Error(
      privateObject
        ? "R2_PRIVATE_BUCKET is not configured."
        : "R2_BUCKET is not configured.",
    );
  }

  if (privateObject && bucket === process.env.R2_BUCKET) {
    throw new Error("Private and public R2 buckets must be different.");
  }

  return bucket;
};

// Returns the bucket key for one of OUR R2 urls, or null for anything else
// (old /uploads paths, Unsplash links, ...).
export const keyFromPublicUrl = (url) => {
  const base = publicBase();
  if (!base || typeof url !== "string" || !url.startsWith(`${base}/`))
    return null;
  return url.slice(base.length + 1);
};

export const uploadVerifiedFile = async (
  key,
  filePath,
  contentType = "image/webp",
  { privateObject = false } = {},
) => {
  const bucket = resolveBucket(privateObject);

  const stats = await fsp.stat(filePath);

  if (!stats.isFile() || stats.size <= 0) {
    throw new Error("Invalid or empty upload file.");
  }

  const r2 = getClient();

  await r2.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: fs.createReadStream(filePath),
      ContentLength: stats.size,
      ContentType: contentType,
      CacheControl:
        contentType === "application/pdf"
          ? "private, no-store"
          : "public, max-age=31536000, immutable",
      IfNoneMatch: "*",
    }),
  );

  try {
    const uploaded = await r2.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    );

    if (Number(uploaded.ContentLength) !== stats.size) {
      throw new Error("R2 file size verification failed.");
    }

    return {
      key,

      url: privateObject ? null : publicUrlForKey(key),
      size: stats.size,
      contentType,
    };
  } catch (error) {
    await deleteR2Keys([key], { privateObject }).catch((cleanupError) => {
      console.error("R2 cleanup failed:", cleanupError.message);
    });

    throw error;
  }
};

export const r2ObjectExists = async (key, { privateObject = false } = {}) => {
  if (typeof key !== "string" || !key.trim()) {
    return false;
  }

  try {
    const result = await getClient().send(
      new HeadObjectCommand({
        Bucket: resolveBucket(privateObject),
        Key: key,
      }),
    );

    return Number(result.ContentLength) > 0;
  } catch (error) {
    if (
      error.$metadata?.httpStatusCode === 404 ||
      error.name === "NotFound" ||
      error.name === "NoSuchKey"
    ) {
      return false;
    }

    throw error;
  }
};

export const downloadR2File = async (
  key,
  destination,
  { privateObject = false } = {},
) => {
  if (!key || !destination) {
    throw new Error("R2 key and destination are required.");
  }

  const result = await getClient().send(
    new GetObjectCommand({
      Bucket: resolveBucket(privateObject),
      Key: key,
    }),
  );

  if (!result.Body) {
    throw new Error("R2 object is empty.");
  }

  try {
    await pipeline(
      result.Body,
      fs.createWriteStream(destination, {
        flags: "wx",
      }),
    );

    return destination;
  } catch (error) {
    // Do not remove an existing destination file.
    if (error.code !== "EEXIST") {
      await fsp
        .rm(destination, {
          force: true,
        })
        .catch(() => {});
    }

    throw error;
  }
};

export const uploadBuffer = async (key, body, contentType = "image/webp") => {
  await getClient().send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      // File names contain a content hash, so they never change → cache forever.
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
  return publicUrlForKey(key);
};

// Best-effort delete of R2 objects given their public urls. Never throws.
export const deleteByUrls = async (urls = []) => {
  try {
    if (!isR2Configured()) return 0;
    const keys = [];
    for (const url of new Set(urls)) {
      const key = keyFromPublicUrl(url);
      if (!key || await retainImportImage(url)) continue;
      keys.push(key);
    }
    for (let i = 0; i < keys.length; i += 1000) {
      await getClient().send(
        new DeleteObjectsCommand({
          Bucket: process.env.R2_BUCKET,
          Delete: {
            Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
    }
    return keys.length;
  } catch (error) {
    console.error("R2 delete failed:", error.message);
    return 0;
  }
};

export const deleteR2Keys = async (
  keys = [],
  { privateObject = false } = {},
) => {
  const validKeys = [
    ...new Set(
      keys.filter((key) => typeof key === "string" && key.trim().length > 0),
    ),
  ];

  if (!validKeys.length) return 0;

  const r2 = getClient();

  for (let index = 0; index < validKeys.length; index += 1000) {
    const batch = validKeys.slice(index, index + 1000);

    const result = await r2.send(
      new DeleteObjectsCommand({
        Bucket: resolveBucket(privateObject),
        Delete: {
          Objects: batch.map((Key) => ({ Key })),

          Quiet: true,
        },
      }),
    );

    if (result.Errors?.length) {
      throw new Error("One or more R2 objects could not be deleted.");
    }
  }

  return validKeys.length;
};

export const listLookbookR2Keys = async (
  prefix,
  { privateObject = false } = {},
) => {
  const allowed = privateObject
    ? /^lookbooks\/previews\/[a-f0-9]{24}\/$/i
    : /^lookbooks\/pages\/[a-f0-9]{24}\/[a-f0-9]{24}\/$/i;
  if (!allowed.test(prefix)) throw new Error("Unsafe lookbook listing prefix.");
  const keys = [];
  let token;
  do {
    const result = await getClient().send(
      new ListObjectsV2Command({
        Bucket: resolveBucket(privateObject),
        Prefix: prefix,
        ContinuationToken: token,
      }),
    );
    keys.push(
      ...(result.Contents || [])
        .map((o) => o.Key)
        .filter((k) => k && k.startsWith(prefix)),
    );
    token = result.IsTruncated ? result.NextContinuationToken : undefined;
    if (result.IsTruncated && !token) throw new Error("Incomplete R2 listing.");
  } while (token);
  return keys;
};
