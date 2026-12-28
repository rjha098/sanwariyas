"use client";

import { useEffect, useState } from "react";
import api from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";

// Never attach credentials to a URL supplied by a record. Only same-API
// attachment routes go through the session-aware HTTP client.
function Sample({ path, token, index, compact, size }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!token || !/^\/api\/inquiry\/[a-f\d]{24}\/samples\/[01]$/i.test(path)) return;
    const controller = new AbortController();
    let url;
    api.get(path.slice(4), {
      headers: { Authorization: "Bearer " + token },
      responseType: "blob",
      signal: controller.signal,
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!/^image\/(jpeg|png|webp)$/.test(data.type)) throw new Error();
      url = URL.createObjectURL(data);
      setResult({ url, token, path, attempt, ext: data.type.split("/")[1] });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ token, path, attempt });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path,token,attempt]);

  if (!token || result?.token !== token || result.path !== path || result.attempt !== attempt)
    return <span className="text-xs">Loading sample…</span>;
  if (!result.url)
    return compact ? <span>Unavailable</span> :
      <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry sample {index + 1}</button>;

  const photo = (
    // eslint-disable-next-line @next/next/no-img-element -- session-scoped object URL
    <img src={result.url} alt={`Sample image ${index + 1}`} loading="lazy"
      className="w-full h-full object-cover border border-brand-sand bg-gray-50" />
  );
  if (compact) return <span className="w-10 h-10">{photo}</span>;
  return (
    <div>
      <a href={result.url} target="_blank" rel="noopener noreferrer"
        title="Open full size in a new tab"
        className={size === "sm" ? "block w-16 h-16" : "block w-32 h-32 sm:w-40 sm:h-40"}>
        {photo}
      </a>
      <a href={result.url} download={`sample-${index + 1}.${result.ext}`} className="text-xs underline">Download</a>
    </div>
  );
}

export default function SampleImageGallery({ images, compact = false, size = "md", className = "" }) {
  const { token } = useAuth();
  if (!Array.isArray(images) || !images.length || !token) return null;
  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {images.map((path,index) => (
        <Sample key={path} path={path} token={token} index={index} compact={compact} size={size} />
      ))}
    </div>
  );
}
