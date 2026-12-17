// FILE: client/src/lib/combinedImportApi.js
import api from "./api";

const base = "/products/combined-import";

function auth(token) {
  return {
    headers: { Authorization: `Bearer ${token}` },
    skipRateLimitRetry: true,
  };
}

export const isImportJobId = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function jobPath(jobId) {
  if (!isImportJobId(jobId)) throw new Error("Invalid import job ID.");
  return `${base}/jobs/${jobId}`;
}

export async function previewCombinedImport(
  token,
  files,
  options,
  onUploadProgress,
  signal,
) {
  const form = new FormData();
  form.append("xlsx", files.xlsx);
  if (files.zip) form.append("zip", files.zip);
  form.append("dryRun", "true");
  form.append("mode", options.mode);
  form.append("overwriteStock", String(options.overwriteStock));
  form.append("replaceImages", String(options.replaceImages));

  const config = auth(token);
  config.headers["Content-Type"] = undefined;
  const { data } = await api.post(base, form, {
    ...config,
    timeout: 0,
    onUploadProgress,
    signal,
  });
  const checked = data?.plan?.options;
  if (
    !data?.success ||
    data.dryRun !== true ||
    !/^[a-f0-9]{128}$/.test(data.previewToken) ||
    !Number.isFinite(data.expiresAt) ||
    !Array.isArray(data.plan?.groups) ||
    checked?.mode !== options.mode ||
    checked.overwriteStock !== options.overwriteStock ||
    checked.replaceImages !== options.replaceImages
  ) {
    throw new Error("Unexpected preview response.");
  }
  return data;
}

// Commit the exact staged preview. Never upload the files a second time.
export async function commitCombinedImport(token, preview) {
  const { mode, overwriteStock, replaceImages } = preview.plan.options;
  const { data } = await api.post(
    `${base}/commit`,
    {
      previewToken: preview.previewToken,
      mode,
      overwriteStock,
      replaceImages,
    },
    { ...auth(token), timeout: 120000 },
  );
  if (!data?.success || !isImportJobId(data.jobId)) {
    throw new Error("Missing import job ID.");
  }
  return data.jobId;
}

export async function fetchCombinedImportJob(token, jobId, details, signal) {
  const { data } = await api.get(jobPath(jobId), {
    ...auth(token),
    params: { details },
    signal,
  });
  if (
    !data?.success ||
    data.job?.jobId !== jobId ||
    !data.job.counts ||
    (details && !Array.isArray(data.job.results))
  ) {
    throw new Error("Unexpected job response.");
  }
  return data.job;
}

async function jobAction(token, jobId, action) {
  const { data } = await api.post(
    `${jobPath(jobId)}/${action}`,
    {},
    {
      ...auth(token),
      timeout: 120000,
    },
  );
  if (!data?.success || data.jobId !== jobId) {
    throw new Error("Unexpected job response.");
  }
  return jobId;
}

export const resumeCombinedImport = (token, jobId) =>
  jobAction(token, jobId, "resume");

export const rollbackCombinedImport = (token, jobId) =>
  jobAction(token, jobId, "rollback");

export async function downloadCombinedImportTemplate(token) {
  const { data } = await api.get(`${base}/template`, {
    ...auth(token),
    responseType: "blob",
  });
  if (
    !(data instanceof Blob) ||
    !data.size ||
    !/^application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|octet-stream)\b/i.test(
      data.type,
    )
  ) {
    throw new Error("Unexpected template response.");
  }
  return data;
}

export async function cleanExpiredImportStages(token) {
  const { data } = await api.post(`${base}/cleanup`, {}, auth(token));
  if (!data?.success || !Number.isSafeInteger(data.stages) || data.stages < 0) {
    throw new Error("Unexpected cleanup response.");
  }
  return data.stages;
}
