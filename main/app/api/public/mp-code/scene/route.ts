import { after, NextRequest, NextResponse } from "next/server";
import { recordServerEvent } from "@/lib/analytics/server";
import { findMpCode } from "@/lib/mp-code/service";
import { isShortCode } from "@/lib/mp-code/short-code";
import { getMpCodeTarget } from "@/lib/mp-code/targets";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Resolves a scanned miniprogram code (#591). The miniprogram reads `c` from
 * `decodeURIComponent(options.scene)` and calls
 * GET /api/public/mp-code/scene?c=<code> → { target, app, page, params, shareId, source }.
 * Each successful resolve is logged as the server event `mp_code_resolve`.
 */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("c");
  const missing = () => NextResponse.json({ error: "Code not found", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
  if (!isShortCode(code)) return missing();

  let row: Awaited<ReturnType<typeof findMpCode>>;
  try {
    row = await findMpCode(code);
  } catch (error) {
    console.warn("mp-code: resolve failed", error);
    return NextResponse.json({ error: "Temporarily unavailable", code: "UNAVAILABLE" }, { status: 503, headers: NO_STORE });
  }
  const target = row && getMpCodeTarget(row.target);
  if (!row || !target) return missing();

  const params = (row.params ?? {}) as Record<string, unknown>;
  after(() =>
    recordServerEvent("mp_code_resolve", {
      target: row.target,
      code: row.code,
      shareId: row.share_id ?? undefined,
      source: row.source,
      app: target.app,
      // entryId fills the indexed entry_id column, matching the other share events.
      ...(typeof params.entryId === "string" ? { entryId: params.entryId } : {}),
    }),
  );

  return NextResponse.json(
    { target: row.target, app: target.app, page: target.page, params, shareId: row.share_id, source: row.source },
    { headers: NO_STORE },
  );
}
