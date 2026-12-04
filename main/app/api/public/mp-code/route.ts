import { NextRequest, NextResponse } from "next/server";
import { clientIpHash } from "@/lib/library/submission-guard";
import { MP_CODE_SOURCES, type MpCodeSource } from "@/lib/mp-code/constants";
import { createWindowLimiter } from "@/lib/mp-code/rate-limit";
import { getOrCreateMpCode } from "@/lib/mp-code/service";
import { sceneForCode } from "@/lib/mp-code/short-code";
import { getMpCodeTarget, parseTargetParams } from "@/lib/mp-code/targets";
import { generateUnlimitedCode, WXA_CODE_ENVIRONMENTS, WxaCodeError, type WxaCodeEnvironment } from "@/lib/wechat/wxacode";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WINDOW_MS = 10 * 60 * 1000;
/** Codes carrying a share id; past this an IP gets the target's untracked (cacheable) code. */
const TRACKED_PER_WINDOW = 30;
/** All code requests; past this an IP is refused, protecting the WeChat call quota. */
const REQUESTS_PER_WINDOW = 120;
/**
 * Share-card codes generated ahead of time when an exact result appears (`prefetch=1`).
 * Counted apart from the limits above so heavy searching never uses up an IP's tracked
 * codes for real shares; past this the page simply loads the code when the card opens.
 */
const PREFETCH_PER_WINDOW = 40;
const trackedLimiter = createWindowLimiter({ limit: TRACKED_PER_WINDOW, windowMs: WINDOW_MS });
const requestLimiter = createWindowLimiter({ limit: REQUESTS_PER_WINDOW, windowMs: WINDOW_MS });
const prefetchLimiter = createWindowLimiter({ limit: PREFETCH_PER_WINDOW, windowMs: WINDOW_MS });

/**
 * The image is public and takes no credentials, so any origin may read it. Sub-apps on
 * other domains (e.g. the card site) draw it into exported images (html-to-image, canvas),
 * which needs CORS; errors carry it too so they can read the JSON code.
 */
const CORS = { "Access-Control-Allow-Origin": "*" };
const NO_STORE = { ...CORS, "Cache-Control": "no-store" };
function fail(status: number, code: string, error: string) {
  return NextResponse.json({ error, code }, { status, headers: NO_STORE });
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: { ...CORS, "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" },
  });
}

function isCodeEnvironment(value: string | null | undefined): value is WxaCodeEnvironment {
  return WXA_CODE_ENVIRONMENTS.includes(value as WxaCodeEnvironment);
}

/** release unless WECHAT_MP_CODE_ENV_VERSION says otherwise (e.g. trial on previews). */
function defaultEnvironment(): WxaCodeEnvironment {
  const value = process.env.WECHAT_MP_CODE_ENV_VERSION;
  return isCodeEnvironment(value) ? value : "release";
}

/**
 * Public miniprogram code (#591).
 * GET /api/public/mp-code?target=<id>&<target params>&source=<source>[&sid=<uuid>[&prefetch=1]][&env=release|trial|develop]
 * Returns the PNG; failures return JSON `{ error, code }` and the page hides the code.
 * `env` lets miniprogram developers scan a trial / develop build before it is released;
 * the short code (and so the scene) is the same in every environment. Web pages omit it.
 */
export async function GET(req: NextRequest) {
  const search = req.nextUrl.searchParams;
  const targetId = search.get("target") ?? "";
  const target = getMpCodeTarget(targetId);
  if (!target) return fail(400, "INVALID_TARGET", "Unknown target");
  const params = parseTargetParams(target, search);
  if (!params) return fail(400, "INVALID_PARAMS", "Invalid target parameters");
  const source = search.get("source") ?? "";
  if (!MP_CODE_SOURCES.includes(source as MpCodeSource)) return fail(400, "INVALID_SOURCE", "Invalid source");
  const sid = search.get("sid");
  if (sid !== null && !UUID.test(sid)) return fail(400, "INVALID_SID", "Invalid sid");
  const prefetch = search.get("prefetch");
  if (prefetch !== null && (prefetch !== "1" || !sid)) return fail(400, "INVALID_PREFETCH", "prefetch=1 requires sid");
  const envParam = search.get("env");
  let env: WxaCodeEnvironment = defaultEnvironment();
  if (envParam !== null) {
    if (!isCodeEnvironment(envParam)) return fail(400, "INVALID_ENV", "env must be release, trial or develop");
    env = envParam;
  }

  const ip = clientIpHash(req);
  let shareId: string | null;
  if (prefetch) {
    // Never degraded to an untracked code: the page would show it on the share card.
    if (!prefetchLimiter.hit(ip)) return fail(429, "PREFETCH_LIMITED", "Prefetch skipped");
    shareId = sid!.toLowerCase();
  } else {
    if (!requestLimiter.hit(ip)) return fail(429, "RATE_LIMITED", "Too many requests");
    shareId = sid && trackedLimiter.hit(ip) ? sid.toLowerCase() : null;
  }

  try {
    if (!(await target.validate(params))) return fail(404, "NOT_FOUND", "Target not found");
  } catch (error) {
    console.warn("mp-code: target validation failed", error);
    return fail(503, "UNAVAILABLE", "Temporarily unavailable");
  }

  let image: { bytes: Buffer; contentType: string };
  try {
    const code = await getOrCreateMpCode({ target: targetId, params, shareId, source });
    image = await generateUnlimitedCode(target.app, { scene: sceneForCode(code), page: target.page, env });
  } catch (error) {
    console.warn("mp-code: generation failed", error);
    if (error instanceof WxaCodeError && error.code === "NOT_CONFIGURED") return fail(503, "NOT_CONFIGURED", "Miniprogram code is not configured");
    return fail(502, "GENERATION_FAILED", "Failed to generate miniprogram code");
  }

  return new NextResponse(new Uint8Array(image.bytes), {
    headers: {
      ...CORS,
      "Content-Type": image.contentType,
      // A tracked code is per share; an untracked one is the same for everyone. A request
      // that asked for a share id but was rate limited must not be cached under that URL.
      // Trial / develop codes are for testing and are never cached.
      "Cache-Control":
        env !== "release" ? "no-store" : shareId ? "private, max-age=3600" : sid ? "no-store" : "public, max-age=86400, s-maxage=86400",
    },
  });
}
