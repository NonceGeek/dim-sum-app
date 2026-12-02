/**
 * Client-safe constants for public miniprogram codes (#591). The server-side
 * registry (targets.ts) must declare exactly these target ids.
 */
export const MP_CODE_TARGET_IDS = ["search-app.entry-detail"] as const;
export type MpCodeTargetId = (typeof MP_CODE_TARGET_IDS)[number];

/**
 * Where a code was requested from; anything else is rejected.
 * card_app: the standalone card-sharing site (card.app.aidimsum.com), cross-origin.
 */
export const MP_CODE_SOURCES = ["web_share_card", "web_entry_detail", "card_app"] as const;
export type MpCodeSource = (typeof MP_CODE_SOURCES)[number];

/** Short codes are 10 base62 characters; the scene is `c=<code>` (WeChat allows 32). */
export const MP_CODE_LENGTH = 10;
export const MP_CODE_PATTERN = /^[0-9A-Za-z]{10}$/;
export const MP_CODE_SCENE_KEY = "c";

export const MP_CODE_API_PATH = "/api/public/mp-code";

/** Image URL for a code; params are the target's own query parameters (e.g. entryId). */
export function mpCodeImageUrl({
  target,
  params,
  source,
  shareId,
}: {
  target: MpCodeTargetId;
  params: Record<string, string>;
  source: MpCodeSource;
  shareId?: string | null;
}) {
  const search = new URLSearchParams({ target, ...params, source });
  if (shareId) search.set("sid", shareId);
  return `${MP_CODE_API_PATH}?${search.toString()}`;
}
