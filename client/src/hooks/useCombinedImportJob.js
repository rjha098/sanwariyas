// FILE: client/src/hooks/useCombinedImportJob.js
"use client";

import { useEffect, useRef, useMemo, useSyncExternalStore, useState } from "react";
import { fetchCombinedImportJob, isImportJobId } from "@/lib/combinedImportApi";

const storageKey = "sanwariyas.combinedImport.job";
const complete = new Set([
  "completed",
  "completed-with-failures",
  "rolled-back",
  "partially-rolled-back",
]);

// Keep only the job ID in this tab. The server checks its owner on every request.
function remember(id) {
  try {
    if (id) sessionStorage.setItem(storageKey, id);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Private browsing may disable storage. The displayed ID still works.
  }
}

function readJobId() {
  try {
    const id = sessionStorage.getItem(storageKey);
    return isImportJobId(id) ? id : null;
  } catch { return null; }
}
function watchJob(notify) {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
}

export function useCombinedImportJob(token, onImported) {
  const savedId = useSyncExternalStore(watchJob, readJobId, () => null);
  const [chosen, setTarget] = useState(undefined);
  const target = useMemo(() => chosen === undefined
    ? (savedId ? { id: savedId } : null) : chosen, [savedId, chosen]);
  const [job, setJob] = useState(null);
  const [notice, setNotice] = useState("");
  const [paused, setPaused] = useState(false);
  const refresh = useRef(onImported);
  const notified = useRef("");

  useEffect(() => {
    refresh.current = onImported;
  }, [onImported]);

  function track(id) {
    if (!isImportJobId(id)) return;
    remember(id);
    setNotice("");
    setPaused(false);
    setJob(null);
    setTarget({ id });
  }

  function dismiss() {
    remember(null);
    setTarget(null);
    setJob(null);
    setNotice("");
    setPaused(false);
  }

  useEffect(() => {
    if (!target || !token) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    let failures = 0;

    async function poll() {
      try {
        let next = await fetchCombinedImportJob(
          token,
          target.id,
          false,
          signal,
        );
        if (signal.aborted) return;
        // Avoid sending thousands of rows on every progress update.
        if (next.status !== "running") {
          next = await fetchCombinedImportJob(token, target.id, true, signal);
        }
        if (signal.aborted) return;
        failures = 0;
        setJob(next);
        setNotice("");
        setPaused(false);
        if (next.status === "running") {
          notified.current = "";
          timer = setTimeout(poll, 2000);
          return;
        }

        if (complete.has(next.status) || next.status === "interrupted") {
          const stamp = [
            target.id,
            next.direction,
            next.status,
            next.counts.completed,
          ].join("/");
          if (stamp !== notified.current) {
            notified.current = stamp;
            refresh.current?.();
          }
        } else {
          setNotice(
            "Unknown job status. Check again before starting a new import.",
          );
          setPaused(true);
        }
      } catch (error) {
        if (signal.aborted) return;
        const status = error.response?.status;
        if ([400, 401, 403, 404].includes(status)) {
          setNotice(
            "Job unavailable. Check the job ID and sign in with the original admin account.",
          );
          setPaused(true);
          return;
        }
        failures++;
        if (failures >= 4) {
          setNotice(
            "Status updates paused. The server may still be working. Check status before retrying.",
          );
          setPaused(true);
          return;
        }
        setNotice("Connection interrupted. Checking the same job again…");
        const seconds = Number(error.response?.headers?.["retry-after"]);
        const delay =
          Number.isFinite(seconds) && seconds > 0
            ? Math.min(seconds, 900) * 1000
            : 2000 * 2 ** (failures - 1);
        timer = setTimeout(poll, delay);
      }
    }

    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [target, token]);

  return {
    jobId: target?.id,
    job,
    notice,
    paused,
    track,
    dismiss,
    finished: complete.has(job?.status),
  };
}
