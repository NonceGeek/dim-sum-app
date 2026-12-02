"use client";

import { useEffect, useRef, useState } from "react";
import { track } from "@/lib/analytics/client";
import {
  mpCodeImageUrl,
  type MpCodeSource,
  type MpCodeTargetId,
} from "@/lib/mp-code/constants";
import { cn } from "@/lib/utils";

const reportedRenders = new Set<string>();

/**
 * Miniprogram code image (#591). Shows a placeholder while loading and removes
 * itself when the code can't be generated (e.g. credentials missing), so the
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
}) {
  const src = mpCodeImageUrl({ target, params, source, shareId });
  const imageRef = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<{ src: string; value: "loading" | "ready" | "error" }>({ src, value: "loading" });
  const current = status.src === src ? status.value : "loading";

  const settle = (value: "ready" | "error") => {
    setStatus({ src, value });
    if (reportedRenders.has(src)) return;
    reportedRenders.add(src);
    track("mp_code_render", {
      target,
      entryId,
      shareId: shareId ?? undefined,
      source,
      success: value === "ready",
    });
  };

  // A server-rendered image may finish before hydration attaches onLoad/onError.
  useEffect(() => {
    const image = imageRef.current;
    if (image?.complete) settle(image.naturalWidth > 0 ? "ready" : "error");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  if (current === "error") return null;

  return (
    <figure className={cn("flex flex-col items-center gap-2", className)} data-mp-code-status={current}>
      <div className={cn("relative aspect-square w-28 overflow-hidden rounded-md bg-white", imageClassName)}>
        {current === "loading" && <div className="absolute inset-0 animate-pulse bg-muted" />}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imageRef}
          key={src}
          src={src}
          alt={caption ?? ""}
          className={cn("h-full w-full object-contain transition-opacity", current === "ready" ? "opacity-100" : "opacity-0")}
          onLoad={() => settle("ready")}
          onError={() => settle("error")}
        />
      </div>
      {caption && <figcaption className="text-center text-xs leading-5 text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}
