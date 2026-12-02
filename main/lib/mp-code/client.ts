/**
 * Browser-side loading for miniprogram code images (#591).
 *
 * Each code URL is fetched once per page and kept as a data URL, so:
 * - callers can start the request early (prefetch) and the component reuses it;
 * - the share-card screenshot embeds the loaded image instead of requesting it
 *   again (every uncached request costs a WeChat API call of about 2 seconds).
 */
const loads = new Map<string, Promise<string>>();

/** Works in browsers and Node (tests): no FileReader needed. */
async function toDataUrl(blob: Blob, type: string) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${type};base64,${btoa(binary)}`;
}

async function fetchCode(url: string) {
  const response = await fetch(url, { credentials: "same-origin" });
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.startsWith("image/")) {
    throw new Error(`Miniprogram code unavailable (${response.status})`);
  }
  return toDataUrl(await response.blob(), type.split(";")[0].trim());
}

/** Resolves to a data URL; concurrent and later calls for the same URL share one request. */
export function loadMpCode(url: string): Promise<string> {
  let load = loads.get(url);
  if (!load) {
    load = fetchCode(url);
    loads.set(url, load);
    // A failed load is not cached, so the next opening can retry.
    load.catch(() => {
      if (loads.get(url) === load) loads.delete(url);
    });
  }
  return load;
}

/** Starts loading without waiting; errors surface when the component loads the same URL. */
export function prefetchMpCode(url: string) {
  if (typeof window === "undefined") return;
  loadMpCode(url).catch(() => undefined);
}
