//  File  ;-  client/src/components/admin/LookbookCropEditor.js

"use client";

import NextImage from "next/image";

import { useEffect, useRef, useState, useEffectEvent } from "react";
import { useToast } from "@/hooks/useToast";

import {
  fetchCatalogueItemPreview,
  previewCatalogueItemCrop,
  autoDetectCatalogueCrop,
  approveCatalogueItemCrop,
  fetchAdminCatalogue,
  extractCatalogueItemText,
} from "@/lib/lookbookApi";

const needsCode = (type) => !["cover", "thank-you"].includes(type);
const PAGE_TYPES = [
  ["product", "Product Page"],
  ["cover", "Catalogue Cover Page"],
  ["thank-you", "Thank You Page"],
];

const FULL_RECT = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
};

const clamp = (value) => Math.max(0, Math.min(1, value));

const percent = (value) => `${value * 100}%`;

const getErrorMessage = (error, fallback) =>
  error?.response?.data?.message || error?.message || fallback;

const normalizeDetails = (details = {}) => ({
  productCode: String(details.productCode || "")
    .trim()
    .slice(0, 40),

  fabric: String(details.fabric || "")
    .trim()
    .slice(0, 150),

  colour: String(details.colour || "")
    .trim()
    .slice(0, 100),

  sizes: [
    ...new Set(
      (Array.isArray(details.sizes)
        ? details.sizes
        : String(details.sizes || "").split(",")
      )
        .map((size) => String(size).trim().slice(0, 20))
        .filter(Boolean),
    ),
  ].slice(0, 30),

  description: String(details.description || "")
    .trim()
    .slice(0, 2000),
});

const FIELD_CLASS =
  "w-full rounded-lg border border-[#DCCBB2] bg-white px-3 py-2 text-sm text-brand-coffee outline-none focus:border-[#B89B65] disabled:opacity-60";

const PANEL_CLASS = "rounded-xl border border-[#DCCBB2] bg-brand-cream p-4";

export default function LookbookCropEditor({
  token,
  catalogueId,
  items = [],
  onApproved,
}) {
  const toast = useToast();
  const pages = items.filter((item) => item.hasPrivatePreview);

  const [selectedId, setSelectedId] = useState("");
  const [drafts, setDrafts] = useState({});
  const [pageTypes, setPageTypes] = useState({});
  const [textRects, setTextRects] = useState({});
  const [selectionMode, setSelectionMode] = useState("garment");
  const [extractingText, setExtractingText] = useState(false);
  const [extractedDrafts, setExtractedDrafts] = useState({});

  const [sourceUrl, setSourceUrl] = useState("");
  const [resultUrl, setResultUrl] = useState("");

  const [loading, setLoading] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [autoDetecting, setAutoDetecting] = useState(false);

  const [saving, setSaving] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);

  const [confirmed, setConfirmed] = useState(false);
  const [bottomPercent, setBottomPercent] = useState(15);

  const [approvedItems, setApprovedItems] = useState({});

  const [approvalQueue, setApprovalQueue] = useState({});
  const [batchRows, setBatchRows] = useState([]);
  const [batchPreparing, setBatchPreparing] = useState(false);
  const [batchConfirmed, setBatchConfirmed] = useState(false);
  const [batchProgress, setBatchProgress] = useState("");
  const batchAbort = useRef(null);
  const batchUrls = useRef(new Set());
  const batchRowsRef = useRef([]);
  const batchOcrAt = useRef(0);
  useEffect(
    () => () => {
      batchAbort.current?.abort();
      for (const url of batchUrls.current) URL.revokeObjectURL(url);
      batchUrls.current.clear();
    },
    [],
  );
  const replaceBatch = (rows) => {
    batchRowsRef.current = rows;
    setBatchRows(rows);
    setBatchConfirmed(false);
  };
  const discardBatch = () => {
    for (const url of batchUrls.current) URL.revokeObjectURL(url);
    batchUrls.current.clear();
    replaceBatch([]);
    setBatchProgress("");
  };

  const [bulkProgress, setBulkProgress] = useState({
    total: 0,
    completed: 0,
    success: 0,
    failed: 0,
    current: "",
  });

  const [error, setErrorState] = useState("");
  const setError = (message) => {
    setErrorState(message);
    if (message) toast.error(message);
  };
  const [notice, setNoticeState] = useState("");
  const setNotice = (message, type = "info") => {
    setNoticeState(message);
    if (message) toast.showToast(message, type);
  };

  const imageRef = useRef(null);
  const dragRef = useRef(null);

  const previewRequest = useRef(null);
  const autoCropRequest = useRef(null);
  const textRequest = useRef(null);

  const resultRef = useRef("");
  const saveLock = useRef(false);
  const bulkLock = useRef(false);
  const mountedRef = useRef(true);

  const selected = pages.find((item) => item._id === selectedId) || pages[0];

  const itemId = selected?._id;

  const index = pages.findIndex((item) => item._id === itemId);

  const rect =
    drafts[itemId] ||
    approvedItems[itemId]?.cropRect ||
    selected?.cropRect ||
    FULL_RECT;

  const details = extractedDrafts[itemId] ||
    approvedItems[itemId]?.extractedDetails ||
    selected?.extractedDetails || {
      productCode: selected?.styleNumber || "",
      fabric: "",
      sizes: [],
      colour: "",
      description: selected?.detailText || "",
    };

  const pageType =
    pageTypes[itemId] ||
    approvedItems[itemId]?.pageType ||
    selected?.pageType ||
    "product";

  const isItemApproved = (id) =>
    Boolean(approvedItems[id]) ||
    pages.some((item) => item._id === id && item.cropStatus === "approved");

  const [recropId, setRecropId] = useState("");
  const recropping = recropId === itemId && Boolean(itemId);
  const isApproved = isItemApproved(itemId) && !recropping;

  const approvedImage =
    approvedItems[itemId]?.display ||
    (selected?.cropStatus === "approved"
      ? selected.display || selected.image
      : "");

  const approvedCount = pages.filter((item) => isItemApproved(item._id)).length;

  const pendingCount = pages.length - approvedCount;

  const approvalProgress = pages.length
    ? Math.round((approvedCount / pages.length) * 100)
    : 0;

  const queueEntries = Object.values(approvalQueue).filter(
    (entry) =>
      !isItemApproved(entry.itemId) &&
      pages.some((item) => item._id === entry.itemId),
  );

  const selectedEntries = queueEntries.filter(
    (entry) => entry.selected && ["ready", "failed"].includes(entry.status),
  );

  const failedEntries = queueEntries.filter(
    (entry) => entry.status === "failed",
  );

  const currentQueueEntry = approvalQueue[itemId];

  const busy = saving || bulkSaving || batchPreparing;
  const textRect = textRects[itemId];

  const editingDisabled =
    busy || isApproved || extractingText || autoDetecting || previewing;

  const canReview =
    Boolean(itemId) &&
    Boolean(resultUrl) &&
    (!needsCode(pageType) || Boolean(details.productCode?.trim())) &&
    confirmed &&
    !busy &&
    !loading &&
    !previewing &&
    !autoDetecting &&
    !extractingText &&
    !isApproved;

  const batchPercent = bulkProgress.total
    ? Math.round((bulkProgress.completed / bulkProgress.total) * 100)
    : 0;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearResult = () => {
    setConfirmed(false);

    previewRequest.current?.abort();
    previewRequest.current = null;

    if (resultRef.current) {
      URL.revokeObjectURL(resultRef.current);
      resultRef.current = "";
    }

    setResultUrl("");
    setPreviewing(false);
  };

  const cancelAutoCrop = () => {
    autoCropRequest.current?.abort();
    autoCropRequest.current = null;
    setAutoDetecting(false);
  };

  // A toast provider update must not restart an authenticated image download.
  const reportPreviewFailure = useEffectEvent(() => setError("Could not load private image preview."));
  const [previewFor, setPreviewFor] = useState(null);
  if (!previewFor || previewFor.item !== itemId ||
      previewFor.catalogue !== catalogueId || previewFor.token !== token) {
    setPreviewFor({ item: itemId, catalogue: catalogueId, token });
    setResultUrl("");
    setPreviewing(false);
    setAutoDetecting(false);
    setExtractingText(false);
    setSelectionMode("garment");
    setSourceUrl("");
    setErrorState("");
    setNoticeState("");
    setLoading(Boolean(itemId && token));
  }

  useEffect(() => {
    if (!itemId || !token) return;

    const controller = new AbortController();

    let active = true;
    let objectUrl = "";

    const start = setTimeout(() => {
      fetchCatalogueItemPreview(token, catalogueId, itemId, controller.signal)
        .then((blob) => {
          if (!active) return;
  
          objectUrl = URL.createObjectURL(blob);
          setSourceUrl(objectUrl);
        })
        .catch(() => {
          if (active) {
            reportPreviewFailure();
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);

    return () => {
      clearTimeout(start);
      active = false;

      controller.abort();

      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }

      previewRequest.current?.abort();
      previewRequest.current = null;

      autoCropRequest.current?.abort();
      autoCropRequest.current = null;

      if (resultRef.current) {
        URL.revokeObjectURL(resultRef.current);
        resultRef.current = "";
      }

      textRequest.current?.abort();
      textRequest.current = null;
      dragRef.current = null;
    };
  }, [token, catalogueId, itemId]);

  const invalidateQueueItem = (id) => {
    if (
      !bulkLock.current &&
      batchRowsRef.current.some((row) => row.itemId === id)
    ) {
      replaceBatch(
        batchRowsRef.current.map((row) =>
          row.itemId === id
            ? {
                ...row,
                error: "Individual editor changed. Prepare this batch again.",
              }
            : row,
        ),
      );
    }
    setApprovalQueue((previous) => {
      if (!previous[id]) return previous;

      const next = { ...previous };

      delete next[id];

      return next;
    });
  };

  const updateRect = (nextRect, cancelDetection = true) => {
    if (saveLock.current || bulkLock.current || editingDisabled) {
      return;
    }

    if (cancelDetection) {
      cancelAutoCrop();
    }

    clearResult();
    invalidateQueueItem(itemId);

    setNotice("");

    setDrafts((previous) => ({
      ...previous,
      [itemId]: { ...nextRect },
    }));
  };

  const getPoint = (event) => {
    const bounds = imageRef.current?.getBoundingClientRect();

    if (!bounds?.width || !bounds?.height) {
      return null;
    }

    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
  };

  const startCrop = (event) => {
    if (
      editingDisabled ||
      loading ||
      autoDetecting ||
      previewing ||
      saveLock.current ||
      bulkLock.current
    ) {
      return;
    }

    if (event.button !== 0) return;

    const point = getPoint(event);

    if (!point) return;

    event.preventDefault();

    dragRef.current = {
      start: point,
      mode: selectionMode,
      pointerId: event.pointerId,
    };

    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveCrop = (event) => {
    const drag = dragRef.current;

    if (editingDisabled || !drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const point = getPoint(event);

    if (!point) return;

    const start = drag.start;

    const nextRect = {
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x),
      height: Math.abs(point.y - start.y),
    };

    if (nextRect.width >= 0.01 && nextRect.height >= 0.01) {
      drag.changed = true;
      if (drag.mode === "text") {
        setTextRects((previous) => ({ ...previous, [itemId]: nextRect }));
        setConfirmed(false);
        invalidateQueueItem(itemId);
      } else {
        updateRect(nextRect);
      }
    }
  };

  const finishCrop = (event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.changed && event.type !== "pointercancel")
      toast.success(
        drag.mode === "text"
          ? "Text area selected. Click Extract Text."
          : "Crop selected. Generate a preview before review.",
      );

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const cropBottomStrip = () => {
    if (editingDisabled) return;

    updateRect({
      x: 0,
      y: 0,
      width: 1,
      height: 1 - bottomPercent / 100,
    });

    setNotice(
      "Bottom strip selected. Verify that the complete garment remains visible.",
    );
  };

  const applyToAll = () => {
    if (editingDisabled || autoDetecting || previewing) {
      return;
    }

    const targets = pages.filter(
      (item) =>
        item._id !== itemId &&
        !isItemApproved(item._id) &&
        !approvalQueue[item._id] &&
        !drafts[item._id],
    );

    if (!targets.length) {
      setNotice("No untouched pending images are available.");
      return;
    }

    setDrafts((previous) => {
      const next = { ...previous };

      for (const item of targets) {
        next[item._id] = { ...rect };
      }

      return next;
    });

    setNotice(
      `Crop applied to ${targets.length} untouched images. Review every image individually before approval.`,
    );
  };

  const runAutoCrop = async () => {
    if (editingDisabled || autoDetecting || previewing || !sourceUrl) {
      return;
    }

    cancelAutoCrop();

    const controller = new AbortController();

    autoCropRequest.current = controller;

    setAutoDetecting(true);
    toast.info("Detecting garment and reading printed details...");
    setError("");
    setNotice("");

    try {
      const result = await autoDetectCatalogueCrop(
        token,
        catalogueId,
        itemId,
        controller.signal,
      );

      if (controller.signal.aborted) return;

      if (result.success === false)
        throw new Error(result.message || "Automatic detection failed.");
      const detected = Boolean(result.detected && result.cropRect);
      if (detected) updateRect(result.cropRect, false);
      if (result.textRect) {
        setTextRects((previous) => ({
          ...previous,
          [itemId]: result.textRect,
        }));
      }
      if (result.extractedDetails) {
        const incoming = normalizeDetails(result.extractedDetails);
        setConfirmed(false);
        invalidateQueueItem(itemId);
        setExtractedDrafts((previous) => ({
          ...previous,
          [itemId]: {
            ...details,
            ...Object.fromEntries(
              Object.entries(incoming).filter(([, value]) =>
                Array.isArray(value) ? value.length : Boolean(value),
              ),
            ),
          },
        }));
      }
      setNotice(
        detected
          ? "Auto crop completed. Verify the garment and details, then generate a preview."
          : result.message ||
              "Automatic crop not detected. Select the garment manually and review any extracted details.",
        detected ? "success" : "info",
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(getErrorMessage(error, "Automatic crop detection failed."));
      }
    } finally {
      if (autoCropRequest.current === controller) {
        autoCropRequest.current = null;
        setAutoDetecting(false);
      }
    }
  };

  const extractSelectedText = async () => {
    if (
      editingDisabled ||
      autoDetecting ||
      previewing ||
      loading ||
      !sourceUrl ||
      !textRect ||
      textRequest.current ||
      saveLock.current ||
      bulkLock.current
    )
      return;

    const controller = new AbortController();
    textRequest.current = controller;
    setExtractingText(true);
    toast.info("Extracting selected text...");
    setConfirmed(false);
    invalidateQueueItem(itemId);
    setError("");
    setNotice("");

    try {
      const result = await extractCatalogueItemText(
        token,
        catalogueId,
        itemId,
        textRect,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!result.success)
        throw new Error(result.message || "Text extraction failed.");
      if (!result.detected || !result.extractedDetails) {
        setNotice(result.message || "No readable text found.");
        return;
      }
      const incoming = normalizeDetails(result.extractedDetails);
      setExtractedDrafts((previous) => ({
        ...previous,
        [itemId]: {
          ...details,
          ...Object.fromEntries(
            Object.entries(incoming).filter(([, value]) =>
              Array.isArray(value) ? value.length > 0 : Boolean(value),
            ),
          ),
        },
      }));
      setNotice(
        result.message || "Text extracted. Review all details before approval.",
        "success",
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(getErrorMessage(error, "Could not extract selected text."));
      }
    } finally {
      if (textRequest.current === controller) {
        textRequest.current = null;
        setExtractingText(false);
      }
    }
  };

  const generatePreview = async () => {
    if (editingDisabled || autoDetecting || previewing || !sourceUrl) {
      return;
    }

    clearResult();
    setError("");

    const controller = new AbortController();

    previewRequest.current = controller;

    setPreviewing(true);
    toast.info("Generating cropped preview...");

    try {
      const blob = await previewCatalogueItemCrop(
        token,
        catalogueId,
        itemId,
        rect,
        controller.signal,
      );

      if (controller.signal.aborted) return;

      const url = URL.createObjectURL(blob);

      resultRef.current = url;

      setResultUrl(url);
      setNotice(
        "Preview generated. Verify details and tick the review checkbox.",
        "success",
      );
    } catch {
      if (!controller.signal.aborted) {
        setError("Could not generate cropped preview.");
      }
    } finally {
      if (previewRequest.current === controller) {
        previewRequest.current = null;
        setPreviewing(false);
      }
    }
  };

  const updateDetail = (field, value) => {
    if (editingDisabled || saveLock.current || bulkLock.current) {
      return;
    }

    setConfirmed(false);

    invalidateQueueItem(itemId);

    setExtractedDrafts((previous) => ({
      ...previous,
      [itemId]: {
        ...details,
        [field]: value,
      },
    }));
  };

  const createApprovalEntry = () => ({
    itemId,
    recrop: recropping,
    expectedFull: approvedItems[itemId]?.full || selected?.full,

    title: selected?.title || `Page ${selected?.pageNumber || index + 1}`,

    pageNumber: selected?.pageNumber || index + 1,

    cropRect: { ...rect },

    pageType,
    extractedDetails: normalizeDetails(details),

    confirmed: true,

    selected: true,

    status: "ready",

    error: "",
  });

  const addToApprovalQueue = () => {
    if (!canReview || saveLock.current || bulkLock.current) {
      return;
    }

    const entry = createApprovalEntry();

    if (needsCode(entry.pageType) && !entry.extractedDetails.productCode) {
      setError("Product code is required.");
      return;
    }

    setApprovalQueue((previous) => ({
      ...previous,
      [itemId]: entry,
    }));

    setError("");

    setNotice(
      `Page ${entry.pageNumber} added to the approval queue. Review the next image.`,
      "success",
    );
  };

  const toggleQueueItem = (id, checked) => {
    if (busy || bulkLock.current) return;

    setApprovalQueue((previous) => {
      if (!previous[id]) return previous;

      return {
        ...previous,
        [id]: {
          ...previous[id],
          selected: checked,
        },
      };
    });
  };

  const selectAllQueueItems = (checked) => {
    if (busy || bulkLock.current) return;

    setApprovalQueue((previous) => {
      const next = { ...previous };

      for (const entry of queueEntries) {
        next[entry.itemId] = {
          ...entry,
          selected: checked,
        };
      }

      return next;
    });
  };

  const removeQueueItem = (id) => {
    if (busy || bulkLock.current) return;

    invalidateQueueItem(id);

    if (id === itemId) {
      setConfirmed(false);
    }

    setNotice("Image removed from approval queue.");
  };

  const updateQueueStatus = (id, status, message = "") => {
    setApprovalQueue((previous) => {
      if (!previous[id]) return previous;

      return {
        ...previous,
        [id]: {
          ...previous[id],
          status,
          error: message,
        },
      };
    });
  };

  const registerApprovedItem = async (item) => {
    if (!item?._id) {
      throw new Error("Approved image response is incomplete.");
    }

    if (!mountedRef.current) return;

    setApprovedItems((previous) => ({
      ...previous,
      [item._id]: item,
    }));

    invalidateQueueItem(item._id);

    if (typeof onApproved === "function") {
      try {
        await onApproved(item);
      } catch (refreshError) {
        console.error("Catalogue refresh failed:", refreshError);
      }
    }
  };

  const findAlreadyApprovedItem = async (id) => {
    try {
      const response = await fetchAdminCatalogue(token, catalogueId);

      if (!response?.success) return null;

      return (
        response.items?.find(
          (item) => item._id === id && item.cropStatus === "approved",
        ) || null
      );
    } catch {
      return null;
    }
  };

  const submitApproval = async (entry) => {
    if (
      !entry?.itemId ||
      entry.confirmed !== true ||
      (needsCode(entry.pageType) && !entry.extractedDetails?.productCode)
    ) {
      throw new Error("Image review and product code are required.");
    }

    try {
      const response = await approveCatalogueItemCrop(
        token,
        catalogueId,
        entry.itemId,
        {
          cropRect: entry.cropRect,
          pageType: entry.pageType || "product",
          extractedDetails: entry.extractedDetails,
          confirmed: true,
          recrop: entry.recrop === true,
          expectedFull: entry.expectedFull,
        },
      );

      if (!response?.success || !response.item?._id) {
        throw new Error(response?.message || "Could not approve image.");
      }

      await registerApprovedItem(response.item);

      return response.item;
    } catch (error) {
      if (entry.recrop) throw error;
      const approved = await findAlreadyApprovedItem(entry.itemId);

      if (approved) {
        await registerApprovedItem(approved);

        return approved;
      }

      throw error;
    }
  };

  const saveApprovedCrop = async () => {
    if (!canReview || saveLock.current || bulkLock.current) {
      return;
    }

    const entry = createApprovalEntry();

    saveLock.current = true;

    setSaving(true);
    toast.info("Saving approved image to R2...");
    setError("");
    setNotice("");

    try {
      await submitApproval(entry);
      setRecropId("");
      const clear = (previous) => {
        const next = { ...previous };
        delete next[entry.itemId];
        return next;
      };
      setDrafts(clear);
      setExtractedDrafts(clear);
      setPageTypes(clear);

      if (!mountedRef.current) return;

      setConfirmed(false);

      setNotice(
        "Image approved and saved to R2. Publish separately when ready.",
        "success",
      );
    } catch (error) {
      if (mountedRef.current) {
        setError(getErrorMessage(error, "Could not save approved image."));
      }
    } finally {
      saveLock.current = false;

      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const processBulkApproval = async (entries) => {
    if (
      saveLock.current ||
      bulkLock.current ||
      busy ||
      extractingText ||
      textRequest.current ||
      autoDetecting ||
      previewing ||
      !entries.length
    ) {
      return;
    }

    const batch = entries
      .filter(
        (entry) =>
          entry.confirmed === true &&
          (!needsCode(entry.pageType) || entry.extractedDetails?.productCode) &&
          !isItemApproved(entry.itemId),
      )
      .map((entry) => ({
        ...entry,
        cropRect: { ...entry.cropRect },
        extractedDetails: normalizeDetails(entry.extractedDetails),
      }));

    if (!batch.length) {
      setError("No reviewed pending images are selected.");

      return;
    }

    bulkLock.current = true;

    setBulkSaving(true);
    toast.info(`Approving ${batch.length} images...`);
    setConfirmed(false);
    setError("");
    setNotice("");

    let completed = 0;
    let success = 0;
    let failed = 0;

    setBulkProgress({
      total: batch.length,
      completed: 0,
      success: 0,
      failed: 0,
      current: "",
    });

    try {
      for (const entry of batch) {
        if (!mountedRef.current) break;

        updateQueueStatus(entry.itemId, "saving");

        setBulkProgress({
          total: batch.length,
          completed,
          success,
          failed,
          current: `Page ${entry.pageNumber} - ${entry.extractedDetails.productCode}`,
        });

        try {
          await submitApproval(entry);

          success += 1;
        } catch (error) {
          failed += 1;

          if (mountedRef.current) {
            updateQueueStatus(
              entry.itemId,
              "failed",
              getErrorMessage(error, "Approval failed. Please retry."),
            );
          }
        } finally {
          completed += 1;

          if (mountedRef.current) {
            setBulkProgress({
              total: batch.length,
              completed,
              success,
              failed,
              current: "",
            });
          }
        }
      }

      if (mountedRef.current) {
        setNotice(
          `Bulk approval completed: ${success} saved, ${failed} failed.`,
          failed ? "info" : "success",
        );

        if (failed) {
          setError(
            `${failed} image(s) could not be saved. Failed images remain in the queue for retry.`,
          );
        }
      }
    } finally {
      bulkLock.current = false;

      if (mountedRef.current) {
        setBulkSaving(false);
      }
    }
  };

  const batchPending = batchRows.filter((row) => !isItemApproved(row.itemId));
  const batchEligible = batchPending.filter(
    (row) =>
      !row.skip &&
      !row.error &&
      row.preview &&
      (!needsCode(row.pageType) || row.extractedDetails.productCode.trim()),
  );
  const batchBlocked = batchPending.filter(
    (row) => !row.skip && !batchEligible.includes(row),
  );

  const waitForOcr = async (signal, ms) => {
    if (signal.aborted) throw new Error("Cancelled");
    await new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(new Error("Cancelled"));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
      signal.addEventListener("abort", abort, { once: true });
    });
  };

  const prepareAll = async () => {
    if (
      busy ||
      loading ||
      autoDetecting ||
      previewing ||
      extractingText ||
      bulkLock.current ||
      saveLock.current
    )
      return;
    const targets = pages.filter((page) => !isItemApproved(page._id));
    if (!targets.length) return setNotice("No pending images.");
    if (!drafts[itemId] && !resultUrl && !textRect && !isApproved) {
      return setError("Select a garment crop on a sample page first.");
    }
    const previousRows = new Map(
      batchRowsRef.current.map((row) => [row.itemId, row]),
    );
    discardBatch();
    const controller = new AbortController();
    batchAbort.current = controller;
    bulkLock.current = true;
    setBatchPreparing(true);
    setConfirmed(false);
    toast.info(
      `Preparing ${targets.length} pending images. Keep this editor open.`,
    );
    const rows = [];
    try {
      for (const page of targets) {
        if (controller.signal.aborted || !mountedRef.current) break;
        const id = page._id;
        const prior = previousRows.get(id);
        const row = {
          itemId: id,
          pageNumber: page.pageNumber || pages.indexOf(page) + 1,
          title: page.title || "",
          pageType:
            prior?.pageType || pageTypes[id] || page.pageType || "product",
          cropRect: {
            ...(!needsCode(prior?.pageType || pageTypes[id] || page.pageType)
              ? FULL_RECT
              : drafts[id] || prior?.cropRect || rect),
          },
          extractedDetails: normalizeDetails(
            (prior?.error && !prior?.pageType && extractedDrafts[id]) ||
              prior?.extractedDetails ||
              extractedDrafts[id] || {
                ...page.extractedDetails,
                productCode:
                  page.extractedDetails?.productCode || page.styleNumber || "",
              },
          ),
          skip: Boolean(prior?.skip),
          error: "",
          preview: "",
        };
        setBatchProgress(
          `Preparing ${rows.length + 1}/${targets.length} — page ${row.pageNumber}`,
        );
        try {
          if (
            !row.skip &&
            needsCode(row.pageType) &&
            !row.extractedDetails.productCode
          ) {
            const region = textRects[id] || textRect;
            const request = () =>
              region
                ? extractCatalogueItemText(
                    token,
                    catalogueId,
                    id,
                    region,
                    controller.signal,
                  )
                : autoDetectCatalogueCrop(
                    token,
                    catalogueId,
                    id,
                    controller.signal,
                  );
            let result;
            for (let attempt = 0; attempt < 2; attempt++) {
              const delay = Math.max(
                0,
                batchOcrAt.current + 11000 - Date.now(),
              );
              if (delay) await waitForOcr(controller.signal, delay);
              batchOcrAt.current = Date.now();
              try {
                result = await request();
                break;
              } catch (error) {
                if (error?.response?.status !== 429 || attempt) throw error;
                setBatchProgress(
                  "OCR rate limit reached. Waiting before retry...",
                );
                await waitForOcr(controller.signal, 65000);
              }
            }
            if (result?.success === false)
              throw new Error(result.message || "OCR failed");
            const incoming = normalizeDetails(result?.extractedDetails);
            for (const [key, value] of Object.entries(incoming)) {
              const existing = row.extractedDetails[key];
              if (!(Array.isArray(existing) ? existing.length : existing))
                row.extractedDetails[key] = value;
            }
          }
        } catch (error) {
          if (controller.signal.aborted) break;
          row.ocrWarning = getErrorMessage(
            error,
            "OCR unavailable. Enter details manually.",
          );
        }
        try {
          if (!row.skip) {
            const blob = await previewCatalogueItemCrop(
              token,
              catalogueId,
              id,
              row.cropRect,
              controller.signal,
            );
            if (controller.signal.aborted || !mountedRef.current) break;
            row.preview = URL.createObjectURL(blob);
            batchUrls.current.add(row.preview);
          }
        } catch (error) {
          if (controller.signal.aborted) break;
          row.error = getErrorMessage(error, "Preview failed. Prepare again.");
        }
        rows.push(row);
        if (mountedRef.current) replaceBatch([...rows]);
      }
      if (mountedRef.current) {
        setBatchProgress(
          controller.signal.aborted
            ? "Preparation cancelled. Prepare again to include remaining pages."
            : "Preparation complete. Review previews and fill missing information.",
        );
        setNotice(
          `${rows.length}/${targets.length} pages prepared. Review before approval.`,
          "success",
        );
      }
    } finally {
      batchAbort.current = null;
      bulkLock.current = false;
      if (mountedRef.current) setBatchPreparing(false);
    }
  };

  const editBatchRow = (id, change) => {
    if (busy || bulkLock.current) return;
    replaceBatch(
      batchRowsRef.current.map((row) =>
        row.itemId === id ? change(row) : row,
      ),
    );
  };

  const approveAllPrepared = () => {
    if (
      !batchConfirmed ||
      busy ||
      batchBlocked.length ||
      !batchEligible.length ||
      batchPending.length !== pendingCount ||
      bulkLock.current
    )
      return;
    const entries = batchEligible.map((row) => ({
      itemId: row.itemId,
      pageNumber: row.pageNumber,
      title: row.title,
      cropRect: { ...row.cropRect },
      pageType: row.pageType || "product",
      extractedDetails: normalizeDetails(row.extractedDetails),
      confirmed: true,
      selected: true,
      status: "ready",
      error: "",
    }));
    setApprovalQueue((previous) => ({
      ...previous,
      ...Object.fromEntries(entries.map((entry) => [entry.itemId, entry])),
    }));
    setBatchConfirmed(false);
    return processBulkApproval(entries);
  };

  const approveSelectedImages = () => processBulkApproval(selectedEntries);

  const retryFailedImages = () => processBulkApproval(failedEntries);

  const navigateTo = (id) => {
    setRecropId("");
    if (busy || saveLock.current || bulkLock.current) {
      return;
    }

    if (id === itemId) return;
    clearResult();
    cancelAutoCrop();
    textRequest.current?.abort();
    textRequest.current = null;
    setExtractingText(false);
    setSourceUrl("");
    setSelectedId(id);
  };

  const reviewNextPending = () => {
    if (busy) return;

    const next = [...pages.slice(index + 1), ...pages.slice(0, index)].find(
      (item) => !isItemApproved(item._id) && !approvalQueue[item._id],
    );

    if (next) {
      navigateTo(next._id);
    } else {
      setNotice("All remaining images are either reviewed or approved.");
    }
  };

  if (!pages.length) return null;

  return (
    <section
      className="lb-panel"
      aria-label="Catalogue crop editor"
      style={{ marginBottom: 20 }}
    >
      {/* HEADER */}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-brand-coffee">
            Catalogue Crop Editor
          </h3>

          <p className="text-sm text-[#96795F]">
            Crop, review and approve your catalogue images individually or in
            bulk.
          </p>
        </div>

        <span className="text-sm font-medium">
          Image {index + 1} / {pages.length}
        </span>
      </div>

      {/* OVERALL APPROVAL PROGRESS */}

      <div className={`${PANEL_CLASS} mb-5`}>
        <div className="grid grid-cols-2 gap-4 text-center sm:grid-cols-4">
          {[
            ["Total Images", pages.length, "text-brand-coffee"],
            ["Approved", approvedCount, "text-green-700"],
            ["Pending", pendingCount, "text-amber-700"],
            ["In Review Queue", queueEntries.length, "text-blue-700"],
          ].map(([label, value, colour]) => (
            <div key={label}>
              <p className={`text-2xl font-semibold ${colour}`}>{value}</p>

              <p className="text-xs text-[#96795F]">{label}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 h-2 overflow-hidden rounded-full bg-[#E8DDCB]">
          <div
            className="h-full rounded-full bg-[#B89B65] transition-all duration-300"
            style={{
              width: `${approvalProgress}%`,
            }}
          />
        </div>

        <p className="mt-2 text-right text-xs text-[#96795F]">
          {approvalProgress}% approved
        </p>
      </div>

      {/* PAGE NAVIGATION */}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="lb-btn lb-btn--sm"
          disabled={busy || index <= 0}
          onClick={() => navigateTo(pages[index - 1]._id)}
        >
          Previous
        </button>

        <select
          value={itemId || ""}
          disabled={busy}
          onChange={(event) => navigateTo(event.target.value)}
          className="max-w-full rounded-lg border border-[#DCCBB2] bg-white px-3 py-2 text-sm"
        >
          {pages.map((item, i) => (
            <option key={item._id} value={item._id}>
              Image {i + 1} - Page {item.pageNumber || i + 1}
              {isItemApproved(item._id)
                ? " (Approved)"
                : approvalQueue[item._id]
                  ? approvalQueue[item._id].status === "failed"
                    ? " (Failed)"
                    : " (Reviewed)"
                  : drafts[item._id]
                    ? " (Edited)"
                    : " (Pending)"}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="lb-btn lb-btn--sm"
          disabled={busy || index >= pages.length - 1}
          onClick={() => navigateTo(pages[index + 1]._id)}
        >
          Next
        </button>

        <button
          type="button"
          className="lb-btn lb-btn--sm"
          disabled={busy}
          onClick={reviewNextPending}
        >
          Next Unreviewed
        </button>
      </div>

      {isItemApproved(itemId) && (
        <button
          type="button"
          className="lb-btn lb-btn--sm mb-4"
          disabled={busy}
          onClick={() => {
            clearResult();
            const clear = (previous) => {
              const next = { ...previous };
              delete next[itemId];
              return next;
            };
            setDrafts(clear);
            setExtractedDrafts(clear);
            setPageTypes(clear);
            setRecropId(recropping ? "" : itemId);
          }}
        >
          {recropping ? "Cancel re-crop" : "Re-crop approved page"}
        </button>
      )}
      {/* ORIGINAL AND CROPPED IMAGE */}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className={PANEL_CLASS}>
          <h4 className="mb-3 text-sm font-semibold text-brand-coffee">
            Original Image
          </h4>
          <div className="mb-3 flex flex-wrap gap-2">
            {["garment", "text"].map((mode) => (
              <button
                key={mode}
                type="button"
                className={`lb-btn lb-btn--sm ${selectionMode === mode ? "lb-btn--accent" : ""}`}
                aria-pressed={selectionMode === mode}
                disabled={
                  editingDisabled || autoDetecting || previewing || loading
                }
                onClick={() => setSelectionMode(mode)}
              >
                {mode === "garment" ? "Garment Selection" : "Text Selection"}
              </button>
            ))}
            <button
              type="button"
              className="lb-btn lb-btn--sm"
              disabled={
                editingDisabled ||
                autoDetecting ||
                previewing ||
                !textRect ||
                !sourceUrl ||
                loading
              }
              onClick={extractSelectedText}
            >
              {extractingText ? "Extracting..." : "Extract Text"}
            </button>
          </div>

          {loading && (
            <p className="py-12 text-center text-sm">
              Loading private preview...
            </p>
          )}

          {sourceUrl && !loading && (
            <div className="flex justify-center">
              <div
                className="relative inline-block select-none overflow-hidden"
                style={{
                  touchAction: editingDisabled ? "auto" : "none",

                  cursor: editingDisabled ? "default" : "crosshair",

                  maxWidth: "100%",
                }}
                onPointerDown={startCrop}
                onPointerMove={moveCrop}
                onPointerUp={finishCrop}
                onPointerCancel={finishCrop}
              >
                <NextImage unoptimized width={1200} height={1600} loading="eager"
                  ref={imageRef}
                  src={sourceUrl}
                  alt="Original catalogue page"
                  draggable={false}
                  style={{
                    display: "block",
                    maxWidth: "100%",
                    maxHeight: 620,
                    width: "auto",
                    height: "auto",
                  }}
                />

                <div
                  className="pointer-events-none absolute"
                  style={{
                    left: percent(rect.x),
                    top: percent(rect.y),
                    width: percent(rect.width),
                    height: percent(rect.height),
                    border: "2px solid #22C55E",
                    boxShadow:
                      selectionMode === "garment"
                        ? "0 0 0 2000px rgba(0,0,0,0.45)"
                        : "none",
                  }}
                >
                  <span className="absolute left-1 top-1 rounded bg-green-700 px-2 py-1 text-xs text-white">
                    Keep Image
                  </span>
                </div>
                {textRect && (
                  <div
                    className="pointer-events-none absolute"
                    style={{
                      left: percent(textRect.x),
                      top: percent(textRect.y),
                      width: percent(textRect.width),
                      height: percent(textRect.height),
                      border: "2px solid #2563EB",
                      background: "rgba(37,99,235,0.12)",
                    }}
                  >
                    <span className="absolute left-1 top-1 rounded bg-blue-700 px-2 py-1 text-xs text-white">
                      Text Area
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          <p className="mt-3 text-xs text-[#96795F]">
            {selectionMode === "text"
              ? "Drag over the printed information, then click Extract Text."
              : "Drag across the image to select the complete garment area."}
          </p>
        </div>

        <div className={PANEL_CLASS}>
          <h4 className="mb-3 text-sm font-semibold text-brand-coffee">
            Cropped Preview
          </h4>

          {resultUrl || approvedImage ? (
            <NextImage unoptimized width={1200} height={1600} loading="eager"
              src={resultUrl || approvedImage}
              alt="Cropped garment preview"
              className="mx-auto w-auto h-auto max-h-[620px] max-w-full object-contain"
            />
          ) : (
            <div className="flex min-h-[240px] items-center justify-center text-center text-sm text-[#96795F]">
              {previewing
                ? "Generating preview..."
                : "Click Preview Crop to see the cleaned image."}
            </div>
          )}
        </div>
      </div>

      {/* CROP CONTROLS */}

      <div className="mt-5 rounded-xl border border-[#DCCBB2] p-4">
        <label className="block text-sm font-medium text-brand-coffee">
          Remove bottom strip: {bottomPercent}%
        </label>

        <input
          type="range"
          min="1"
          max="45"
          value={bottomPercent}
          disabled={editingDisabled}
          onChange={(event) => setBottomPercent(Number(event.target.value))}
          className="mt-3 w-full accent-[#B89B65]"
        />

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            className="lb-btn lb-btn--sm lb-btn--accent"
            disabled={
              editingDisabled ||
              !sourceUrl ||
              loading ||
              autoDetecting ||
              previewing
            }
            onClick={runAutoCrop}
          >
            {autoDetecting ? "Detecting..." : "Auto Crop & Extract Details"}
          </button>

          <button
            type="button"
            className="lb-btn lb-btn--sm"
            disabled={editingDisabled || !sourceUrl || loading}
            onClick={cropBottomStrip}
          >
            Crop Bottom Strip
          </button>

          <button
            type="button"
            className="lb-btn lb-btn--sm"
            disabled={
              editingDisabled ||
              !sourceUrl ||
              loading ||
              autoDetecting ||
              previewing
            }
            onClick={applyToAll}
          >
            Apply to All Untouched Images
          </button>

          <button
            type="button"
            className="lb-btn lb-btn--sm"
            disabled={editingDisabled || !sourceUrl || loading}
            onClick={() => {
              updateRect(FULL_RECT);
              setNotice("Crop reset. Generate a new preview.", "success");
            }}
          >
            Reset Crop
          </button>

          <button
            type="button"
            className="lb-btn lb-btn--sm lb-btn--accent"
            disabled={
              editingDisabled ||
              !sourceUrl ||
              loading ||
              previewing ||
              autoDetecting
            }
            onClick={generatePreview}
          >
            {previewing ? "Processing..." : "Preview Crop"}
          </button>
        </div>
      </div>

      {/* PRODUCT DETAILS */}

      <div className={`${PANEL_CLASS} mt-5`}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold text-brand-coffee">Product Details</h4>

          {isApproved ? (
            <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-800">
              Approved & Saved
            </span>
          ) : currentQueueEntry ? (
            <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-medium text-blue-800">
              {currentQueueEntry.status === "failed"
                ? "Approval Failed"
                : "Added to Review Queue"}
            </span>
          ) : null}
        </div>

        <label className="mb-4 block text-sm">
          Page Type
          <select
            className={FIELD_CLASS}
            value={pageType}
            disabled={editingDisabled}
            onChange={(event) => {
              const type = event.target.value;
              setPageTypes((old) => ({ ...old, [itemId]: type }));
              updateRect(needsCode(type) ? rect : FULL_RECT);
              setConfirmed(false);
              setNotice("Page type updated. Generate a fresh preview.");
            }}
          >
            {PAGE_TYPES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {!needsCode(pageType) && (
            <span className="block text-xs">
              Product code optional. This page cannot be selected for inquiries.
            </span>
          )}
        </label>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {[
            ["Product Code", "productCode", 40],
            ["Fabric", "fabric", 150],
            ["Colour", "colour", 100],
            ["Sizes", "sizes", 300],
          ].map(([label, field, maxLength]) => (
            <label key={field} className="block">
              <span className="mb-1 block text-xs font-medium text-[#96795F]">
                {label}
              </span>

              <input
                type="text"
                maxLength={maxLength}
                disabled={editingDisabled}
                value={
                  Array.isArray(details[field])
                    ? details[field].join(", ")
                    : details[field] || ""
                }
                onChange={(event) => updateDetail(field, event.target.value)}
                placeholder={
                  field === "sizes"
                    ? "M, L, XL, XXL"
                    : `Enter ${label.toLowerCase()}`
                }
                className={FIELD_CLASS}
              />
            </label>
          ))}

          <label className="block sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-[#96795F]">
              Product Description
            </span>

            <textarea
              rows={4}
              maxLength={2000}
              disabled={editingDisabled}
              value={details.description || ""}
              onChange={(event) =>
                updateDetail("description", event.target.value)
              }
              placeholder="Enter clean product description"
              className={`${FIELD_CLASS} resize-y`}
            />
          </label>
        </div>

        {/* REVIEW CONFIRMATION */}

        {!isApproved && (
          <div className="mt-5 border-t border-[#DCCBB2] pt-4">
            <label className="flex items-start gap-3 text-sm text-brand-coffee">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={
                  !resultUrl ||
                  busy ||
                  previewing ||
                  autoDetecting ||
                  extractingText
                }
                onChange={(event) => {
                  setConfirmed(event.target.checked);
                  if (event.target.checked)
                    toast.success(
                      "Review confirmed. You can now save or queue this image.",
                    );

                  if (!event.target.checked) {
                    invalidateQueueItem(itemId);
                  }
                }}
                className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-[#B89B65] disabled:cursor-not-allowed"
              />

              <span>
                I have reviewed the cropped image and product details. The
                complete garment is visible and printed prices have been
                removed.
              </span>
            </label>

            {needsCode(pageType) && !details.productCode?.trim() && (
              <p className="mt-2 text-xs text-red-700">
                Manual information required: enter the printed product code or
                your own unique design reference before saving.
              </p>
            )}
            {(busy || previewing || autoDetecting || extractingText) && (
              <p className="mt-2 text-xs text-[#96795F]">
                Wait for the current operation to finish.
              </p>
            )}
            {!resultUrl && (
              <p className="mt-3 text-xs text-[#96795F]">
                Generate a cropped preview before confirming.
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                className="lb-btn lb-btn--accent"
                disabled={!canReview}
                onClick={saveApprovedCrop}
              >
                {saving ? "Saving to R2..." : "Confirm & Save Image"}
              </button>

              <button
                type="button"
                className="lb-btn"
                disabled={!canReview || recropping}
                onClick={addToApprovalQueue}
              >
                {currentQueueEntry
                  ? "Update Reviewed Image"
                  : "Add to Approval Queue"}
              </button>

              <button
                type="button"
                className="lb-btn"
                disabled={busy}
                onClick={reviewNextPending}
              >
                Review Next Image
              </button>
            </div>
          </div>
        )}
      </div>

      {/* AUTOMATED BULK REVIEW */}
      <div className={`${PANEL_CLASS} mt-5`}>
        <h4 className="font-semibold text-brand-coffee">
          Bulk Crop, OCR & Approve All
        </h4>
        <p className="my-2 text-sm text-[#96795F]">
          Select a sample garment and text area once. Existing per-page crops
          are preserved. Review all previews here; missing codes can be entered
          manually. Cover pages can be excluded from this batch and remain
          pending.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="lb-btn lb-btn--accent"
            disabled={
              busy ||
              loading ||
              previewing ||
              autoDetecting ||
              extractingText ||
              !pendingCount
            }
            onClick={prepareAll}
          >
            {" "}
            {batchPreparing
              ? "Preparing..."
              : "Generate All Previews & Extract Details"}{" "}
          </button>
          {batchPreparing ? (
            <button
              type="button"
              className="lb-btn"
              onClick={() => batchAbort.current?.abort()}
            >
              Cancel preparation
            </button>
          ) : (
            <button
              type="button"
              className="lb-btn"
              disabled={busy || !batchRows.length}
              onClick={discardBatch}
            >
              Clear bulk review
            </button>
          )}
        </div>
        {batchProgress && (
          <p role="status" className="my-3 text-sm">
            {batchProgress}
          </p>
        )}
        {batchRows.length > 0 && (
          <>
            <p className="my-3 text-sm">
              Ready: {batchEligible.length} · Needs attention:{" "}
              {batchBlocked.length} · Excluded:{" "}
              {batchPending.filter((row) => row.skip).length}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {batchPending.map((row) => (
                <div
                  key={row.itemId}
                  className="rounded-lg border border-[#DCCBB2] bg-white p-3"
                >
                  <p className="font-medium">Page {row.pageNumber}</p>
                  <label className="block text-xs">
                    Page Type
                    <select
                      className={FIELD_CLASS}
                      value={row.pageType || "product"}
                      disabled={busy}
                      onChange={(event) => {
                        const type = event.target.value;
                        editBatchRow(row.itemId, (old) => ({
                          ...old,
                          pageType: type,
                          skip: false,
                          cropRect: needsCode(type)
                            ? drafts[row.itemId] || rect
                            : FULL_RECT,
                          preview: "",
                          error: "Page type changed. Prepare batch again.",
                        }));
                      }}
                    >
                      {PAGE_TYPES.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {row.preview && (
                    <NextImage unoptimized width={1200} height={1600}
                      src={row.preview}
                      loading="lazy"
                      alt={`Cropped page ${row.pageNumber}`}
                      className="mx-auto max-h-72 w-full h-auto object-contain"
                    />
                  )}
                  <label className="my-2 flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={row.skip}
                      disabled={busy}
                      onChange={(event) =>
                        editBatchRow(row.itemId, (old) => ({
                          ...old,
                          skip: event.target.checked,
                        }))
                      }
                    />
                    Exclude cover / non-product page
                  </label>
                  {!row.skip && (
                    <>
                      {needsCode(row.pageType) &&
                        !row.extractedDetails.productCode && (
                          <p className="text-sm text-amber-700">
                            Manual information required: enter product code or
                            your own unique design reference.
                          </p>
                        )}
                      {row.ocrWarning && (
                        <p className="text-xs text-amber-700">
                          {row.ocrWarning}
                        </p>
                      )}
                      {row.error && (
                        <p className="text-xs text-red-700">{row.error}</p>
                      )}
                      {[
                        ["Product code / reference", "productCode", 40],
                        ["Fabric", "fabric", 150],
                        ["Colour", "colour", 100],
                        ["Sizes", "sizes", 300],
                        ["Description", "description", 2000],
                      ].map(([label, key, max]) => (
                        <label key={key} className="mt-2 block text-xs">
                          {label}
                          <input
                            className={FIELD_CLASS}
                            disabled={busy}
                            maxLength={max}
                            value={
                              Array.isArray(row.extractedDetails[key])
                                ? row.extractedDetails[key].join(", ")
                                : row.extractedDetails[key] || ""
                            }
                            onChange={(event) => {
                              const value = event.target.value;
                              editBatchRow(row.itemId, (old) => ({
                                ...old,
                                extractedDetails: {
                                  ...old.extractedDetails,
                                  [key]: value,
                                },
                              }));
                            }}
                          />
                        </label>
                      ))}
                      <button
                        type="button"
                        className="lb-btn lb-btn--sm mt-2"
                        disabled={busy}
                        onClick={() => navigateTo(row.itemId)}
                      >
                        Edit individual crop
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
            <label className="my-4 flex gap-2 text-sm">
              <input
                type="checkbox"
                checked={batchConfirmed}
                disabled={
                  busy ||
                  !!batchBlocked.length ||
                  !batchEligible.length ||
                  batchPending.length !== pendingCount
                }
                onChange={(event) => setBatchConfirmed(event.target.checked)}
              />
              I reviewed all included previews and details; complete garments
              are visible and printed prices removed.
            </label>
            <button
              type="button"
              className="lb-btn lb-btn--accent"
              disabled={
                busy ||
                !batchConfirmed ||
                !!batchBlocked.length ||
                !batchEligible.length ||
                batchPending.length !== pendingCount
              }
              onClick={approveAllPrepared}
            >
              Approve All Images ({batchEligible.length})
            </button>
            <p className="mt-2 text-xs">
              Excluded pages remain pending. Failed saves can be retried in the
              existing approval queue. Publish separately.
            </p>
          </>
        )}
      </div>

      {/* BULK APPROVAL QUEUE */}

      <div className={`${PANEL_CLASS} mt-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-semibold text-brand-coffee">
              Bulk Approval Queue
            </h4>

            <p className="mt-1 text-xs text-[#96795F]">
              Only individually reviewed and confirmed images can be approved
              together.
            </p>
          </div>

          <span className="rounded-lg border border-[#DCCBB2] bg-white px-3 py-2 text-xs font-medium">
            {selectedEntries.length} Selected
          </span>
        </div>

        {!queueEntries.length ? (
          <div className="mt-4 rounded-lg border border-dashed border-[#DCCBB2] py-10 text-center">
            <p className="text-sm font-medium text-brand-coffee">
              No reviewed images in queue
            </p>

            <p className="mt-2 text-xs text-[#96795F]">
              Preview and confirm an image, then click Add to Approval Queue.
            </p>
          </div>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="lb-btn lb-btn--sm"
                disabled={busy}
                onClick={() => selectAllQueueItems(true)}
              >
                Select All
              </button>

              <button
                type="button"
                className="lb-btn lb-btn--sm"
                disabled={busy}
                onClick={() => selectAllQueueItems(false)}
              >
                Deselect All
              </button>
            </div>

            <div className="mt-4 max-h-[420px] space-y-2 overflow-y-auto">
              {queueEntries.map((entry) => (
                <div
                  key={entry.itemId}
                  className="rounded-lg border border-[#DCCBB2] bg-white p-3"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Select page ${entry.pageNumber}`}
                      checked={entry.selected}
                      disabled={busy}
                      onChange={(event) =>
                        toggleQueueItem(entry.itemId, event.target.checked)
                      }
                      className="accent-[#B89B65]"
                    />

                    <div className="min-w-[130px] flex-1">
                      <p className="text-sm font-semibold text-brand-coffee">
                        Page {entry.pageNumber}
                      </p>

                      <p className="text-xs text-[#96795F]">
                        Product Code: {entry.extractedDetails.productCode}
                      </p>
                    </div>

                    <span
                      className={`rounded-full px-3 py-1 text-xs font-medium ${
                        entry.status === "failed"
                          ? "bg-red-100 text-red-700"
                          : entry.status === "saving"
                            ? "bg-blue-100 text-blue-700"
                            : "bg-green-100 text-green-700"
                      }`}
                    >
                      {entry.status === "failed"
                        ? "Failed"
                        : entry.status === "saving"
                          ? "Saving..."
                          : "Reviewed"}
                    </span>

                    <button
                      type="button"
                      className="lb-btn lb-btn--sm"
                      disabled={busy}
                      onClick={() => navigateTo(entry.itemId)}
                    >
                      View
                    </button>

                    {entry.status === "failed" && (
                      <button
                        type="button"
                        className="lb-btn lb-btn--sm"
                        disabled={
                          busy || autoDetecting || previewing || extractingText
                        }
                        onClick={() => processBulkApproval([entry])}
                      >
                        Retry
                      </button>
                    )}

                    <button
                      type="button"
                      className="lb-btn lb-btn--sm"
                      disabled={busy}
                      onClick={() => removeQueueItem(entry.itemId)}
                    >
                      Remove
                    </button>
                  </div>

                  {entry.error && (
                    <p className="mt-2 rounded bg-red-50 p-2 text-xs text-red-700">
                      {entry.error}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                className="lb-btn lb-btn--accent"
                disabled={
                  busy ||
                  previewing ||
                  autoDetecting ||
                  extractingText ||
                  !selectedEntries.length
                }
                onClick={approveSelectedImages}
              >
                {bulkSaving
                  ? "Approving Images..."
                  : `Approve Selected (${selectedEntries.length})`}
              </button>

              {failedEntries.length > 0 && (
                <button
                  type="button"
                  className="lb-btn"
                  disabled={
                    busy || previewing || autoDetecting || extractingText
                  }
                  onClick={retryFailedImages}
                >
                  Retry Failed ({failedEntries.length})
                </button>
              )}
            </div>
          </>
        )}

        {/* BULK APPROVAL PROGRESS */}

        {bulkProgress.total > 0 && (
          <div className="mt-5 rounded-xl border border-[#DCCBB2] bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <h5 className="text-sm font-semibold text-brand-coffee">
                {bulkSaving
                  ? "Bulk Approval in Progress"
                  : "Bulk Approval Result"}
              </h5>

              <span className="text-sm font-semibold">{batchPercent}%</span>
            </div>

            <div
              role="progressbar"
              aria-label="Bulk approval progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={batchPercent}
              className="mt-3 h-3 overflow-hidden rounded-full bg-[#E8DDCB]"
            >
              <div
                className="h-full rounded-full bg-[#B89B65] transition-all duration-300"
                style={{
                  width: `${batchPercent}%`,
                }}
              />
            </div>

            <div className="mt-4 grid grid-cols-3 gap-3 text-center">
              <div>
                <p className="text-lg font-semibold text-brand-coffee">
                  {bulkProgress.completed}/{bulkProgress.total}
                </p>

                <p className="text-xs text-[#96795F]">Processed</p>
              </div>

              <div>
                <p className="text-lg font-semibold text-green-700">
                  {bulkProgress.success}
                </p>

                <p className="text-xs text-[#96795F]">Successful</p>
              </div>

              <div>
                <p className="text-lg font-semibold text-red-700">
                  {bulkProgress.failed}
                </p>

                <p className="text-xs text-[#96795F]">Failed</p>
              </div>
            </div>

            {bulkProgress.current && (
              <p
                role="status"
                className="mt-4 text-center text-sm text-[#96795F]"
              >
                Processing: {bulkProgress.current}
              </p>
            )}

            {bulkSaving && (
              <p className="mt-3 text-center text-xs text-amber-700">
                Please keep this catalogue editor open until processing
                completes.
              </p>
            )}
          </div>
        )}
      </div>

      {/* MESSAGES */}

      {notice && (
        <p
          role="status"
          className="mt-3 rounded-lg bg-green-50 p-3 text-sm text-green-800"
        >
          {notice}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      <p className="mt-4 text-xs text-[#96795F]">
        Reviewed images remain in the temporary approval queue until saved.
        Approved images are stored in R2 and must be published separately.
        Closing or refreshing the editor clears unsaved review drafts.
      </p>
    </section>
  );
}
