"use client";

import { useCallback, useState } from "react";

/** Keep the provided order and skip failed URLs, including duplicate stills. */
export function useCameraPreview<T extends { src: string }>(candidates: readonly T[]) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [loaded, setLoaded] = useState<string | null>(null);
  const preview = candidates.find((item) => !failed.has(item.src)) ?? null;
  const src = preview?.src;

  // The initial request can finish before hydration. WebKit content blockers
  // can also leave a complete, zero-width image without firing an error.
  const attachImg = useCallback((img: HTMLImageElement | null) => {
    if (!img || !src) return;
    let observer: IntersectionObserver | undefined;
    let check: number | undefined;
    let timeout: number | undefined;
    let active = true;
    function stopWaiting() {
      window.clearInterval(check);
      window.clearTimeout(timeout);
    }
    function cleanup() {
      active = false;
      stopWaiting();
      observer?.disconnect();
      img?.removeEventListener("load", settle);
      img?.removeEventListener("error", settle);
    }
    function settle() {
      if (!active || !img || !src) return;
      cleanup();
      if (img.naturalWidth > 0) setLoaded(src);
      else setFailed((prev) => prev.has(src) ? prev : new Set(prev).add(src));
    }

    if (img.complete) return settle();
    img.addEventListener("load", settle);
    img.addEventListener("error", settle);
    // A lazy image below the fold may not have made a request yet. Only
    // start the stalled-request timeout while its box is on screen.
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(([entry]) => {
        stopWaiting();
        if (!active || !entry?.isIntersecting) return;
        if (img.complete) return settle();
        // A content blocker may finish silently after several seconds.
        // Only check visible, unsettled requests until the same deadline.
        check = window.setInterval(() => { if (img.complete) settle(); }, 400);
        timeout = window.setTimeout(settle, 8_000);
      });
      observer.observe(img);
    }
    return cleanup;
  }, [src]);

  return { preview, loading: Boolean(src && loaded !== src), attachImg };
}
