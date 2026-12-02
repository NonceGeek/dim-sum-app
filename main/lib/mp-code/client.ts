/**
 * Browser-side loading for miniprogram code images (#591).
 *
 * Each code URL is fetched once per page and kept as a data URL, so:
 * - callers can start the request early (prefetch) and the component reuses it;
 * - the share-card screenshot embeds the loaded image instead of requesting it
 *   again (every uncached request costs a WeChat API call of about 2 seconds).
 */
type Load = { promise: Promise<string>; pregenerated: boolean };
const loads = new Map<string, Load>();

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

function start(url: string, pregenerated: boolean): Promise<string> {
  // A pre-generation is marked for the server's separate limit; it is still cached
  // under the plain URL so the share card reuses it.
  const promise = fetchCode(pregenerated ? `${url}&prefetch=1` : url);
  const load = { promise, pregenerated };
  loads.set(url, load);
  // A failed load is not cached, so the next opening can retry.
  promise.catch(() => {
    if (loads.get(url) === load) loads.delete(url);
  });
  return promise;
}

/**
 * Resolves to a data URL; concurrent and later calls for the same URL share one request.
 * If that request was a pre-generation that failed (e.g. skipped by its limit), the code is
 * requested again normally instead of failing.
 */
export function loadMpCode(url: string): Promise<string> {
  const load = loads.get(url);
  if (!load) return start(url, false);
  if (!load.pregenerated) return load.promise;
  return load.promise.catch(() => {
    const retry = loads.get(url);
    return retry && !retry.pregenerated ? retry.promise : start(url, false);
  });
}

/** Starts loading without waiting; errors surface when the component loads the same URL. */
export function prefetchMpCode(url: string) {
  if (typeof window === "undefined") return;
  loadMpCode(url).catch(() => undefined);
}

/**
 * Generates a share-card code before anyone asks for it (exact result shown). Best effort:
 * skipped when a load for this URL already exists; failures are left for loadMpCode to retry.
 */
export function pregenerateMpCode(url: string) {
  if (typeof window === "undefined" || loads.has(url)) return;
  start(url, true).catch(() => undefined);
}
