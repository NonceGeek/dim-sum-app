import { z } from "zod";
import { MiniprogramApp } from "@/lib/wechat/miniprogram-apps";
import { isPublicEntry } from "@/lib/search-miniprogram/public-entry";
import type { MpCodeTargetId } from "./constants";

export type MpCodeTarget<P extends z.AnyZodObject = z.AnyZodObject> = {
  /** Which miniprogram's appid/secret generates the code. */
  app: MiniprogramApp;
  /** Landing page, without leading slash or query; must be in the released version. */
  page: string;
  /** Target parameters, read from same-named query parameters. */
  params: P;
  /** Resource check, e.g. the entry exists and is public. */
  validate: (params: z.infer<P>) => Promise<boolean>;
};

function defineTarget<P extends z.AnyZodObject>(target: MpCodeTarget<P>) {
  return target as unknown as MpCodeTarget;
}

/**
 * Registry of miniprogram code targets (#591). A new sub-app joins by adding a
 * target here (and its id in constants.ts), then resolving `c` and reporting
 * `mp_code_open` on its landing page.
 */
export const MP_CODE_TARGETS: Record<MpCodeTargetId, MpCodeTarget> = {
  "search-app.entry-detail": defineTarget({
    app: MiniprogramApp.SearchApp,
    page: "pages/entry-detail/entry-detail",
    params: z.object({ entryId: z.string().uuid().transform((id) => id.toLowerCase()) }),
    validate: ({ entryId }) => isPublicEntry(entryId),
  }),
};

export function getMpCodeTarget(id: string): MpCodeTarget | null {
  return Object.prototype.hasOwnProperty.call(MP_CODE_TARGETS, id)
    ? MP_CODE_TARGETS[id as MpCodeTargetId]
    : null;
}

/** Picks the target's declared parameters from a query string and validates them. */
export function parseTargetParams(target: MpCodeTarget, search: URLSearchParams) {
  const raw: Record<string, string> = {};
  for (const key of Object.keys(target.params.shape)) {
    const value = search.get(key);
    if (value !== null) raw[key] = value;
  }
  const parsed = target.params.safeParse(raw);
  return parsed.success ? (parsed.data as Record<string, unknown>) : null;
}
