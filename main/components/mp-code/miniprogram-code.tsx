"use client";

import { useEffect, useRef, useState } from "react";
import { track } from "@/lib/analytics/client";
import { loadMpCode } from "@/lib/mp-code/client";
import {
  mpCodeImageUrl,
  type MpCodeSource,
  type MpCodeTargetId,
} from "@/lib/mp-code/constants";
import { cn } from "@/lib/utils";

export type MpCodeStatus = "loading" | "ready" | "error";

const reportedRenders = new Set<string>();

/**
 * Miniprogram code image (#591). Loads the image once as a data URL (shared
 * with any earlier prefetch), shows a placeholder meanwhile, and removes itself
 * when the code can't be generated (e.g. credentials missing), so the
 * surrounding card or page is unaffected. Reports `mp_code_render` once per URL.
 */
export function MiniprogramCode({
  target,
  params,
  source,
  shareId,
  entryId,
  caption,
  className,
  imageClassName,
  onStatusChange,
}: {
  target: MpCodeTargetId;
  params: Record<string, string>;
  source: MpCodeSource;
  shareId?: string | null;
  /** Reported with mp_code_render; for entry targets usually params.entryId. */
  entryId?: string;
  caption?: string;
  className?: string;
  imageClassName?: string;
  /** Lets the share card wait for the code before taking its screenshot. */
  onStatusChange?: (status: MpCodeStatus) => void;
}) {
  const src = mpCodeImageUrl({ target, params, source, shareId });
  const [state, setState] = useState<{ src: string; status: MpCodeStatus; dataUrl?: string }>({
    src,
    status: "loading",
  });
  const current = state.src === src ? state : { src, status: "loading" as const };
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    let cancelled = false;
    onStatusChangeRef.current?.("loading");
    const settle = (status: "ready" | "error", dataUrl?: string) => {
      if (cancelled) return;
      setState({ src, status, dataUrl });
      onStatusChangeRef.current?.(status);
      if (reportedRenders.has(src)) return;
      reportedRenders.add(src);
      track("mp_code_render", {
        target,
        entryId,
        shareId: shareId ?? undefined,
        source,
        success: status === "ready",
      });
    };
    loadMpCode(src).then(
      (dataUrl) => settle("ready", dataUrl),
      () => settle("error"),
    );
    return () => {
      cancelled = true;
    };
    // src already encodes target, params, source and shareId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  if (current.status === "error") return null;

  return (
    <figure className={cn("flex flex-col items-center gap-2", className)} data-mp-code-status={current.status}>
      <div className={cn("relative aspect-square w-28 overflow-hidden rounded-md bg-white", imageClassName)}>
        {current.status === "loading" && <div className="absolute inset-0 animate-pulse bg-muted" />}
        {current.status === "ready" && current.dataUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={current.dataUrl} alt={caption ?? ""} className="h-full w-full object-contain" />
        )}
      </div>
      {caption && <figcaption className="text-center text-xs leading-5 text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}
