import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { MP_CODE_SOURCES, MP_CODE_TARGET_IDS, mpCodeImageUrl } from "./constants";
import { canonicalJson, generateShortCode, isShortCode, mpCodeDedupeKey, sceneForCode } from "./short-code";
import { createWindowLimiter } from "./rate-limit";
import { getOrCreateMpCode } from "./service";
import { getMpCodeTarget, MP_CODE_TARGETS, parseTargetParams } from "./targets";
import { parseClientEvent, SERVER_EVENT_NAMES } from "../analytics/events";
import { MiniprogramApp } from "../wechat/miniprogram-apps";
import { generateUnlimitedCode, WxaCodeError } from "../wechat/wxacode";

const entryId = "9fb359b2-f561-4264-8e5e-ec899fb0cab1";
const sid = "6f1c3d9a-1b2c-4d5e-8f90-123456789abc";

test("short codes are 10 base62 chars and the scene fits WeChat's 32-char limit", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const code = generateShortCode();
    assert.ok(isShortCode(code), code);
    assert.ok(sceneForCode(code).length <= 32);
    seen.add(code);
  }
  assert.equal(seen.size, 2000);
  for (const bad of ["", "abc", "abcdefghijk", "abcde-ghij", null, 12]) assert.equal(isShortCode(bad), false);
  assert.equal(sceneForCode("AbCdEfGh12"), "c=AbCdEfGh12");
});

test("dedupe key is stable across param order, sid case and null sids", () => {
  const base = { target: "search-app.entry-detail", params: { a: 1, b: 2 }, shareId: null, source: "web_entry_detail" };
  assert.equal(canonicalJson({ b: 2, a: [1, { d: 1, c: 2 }] }), '{"a":[1,{"c":2,"d":1}],"b":2}');
  assert.equal(mpCodeDedupeKey(base), mpCodeDedupeKey({ ...base, params: { b: 2, a: 1 } }));
  assert.equal(mpCodeDedupeKey({ ...base, shareId: sid }), mpCodeDedupeKey({ ...base, shareId: sid.toUpperCase() }));
  assert.notEqual(mpCodeDedupeKey(base), mpCodeDedupeKey({ ...base, shareId: sid }));
  assert.notEqual(mpCodeDedupeKey(base), mpCodeDedupeKey({ ...base, source: "web_share_card" }));
  assert.equal(mpCodeDedupeKey(base).length, 64);
});

test("window limiter allows `limit` hits per key per window", () => {
  const limiter = createWindowLimiter({ limit: 2, windowMs: 1000, maxKeys: 2 });
  assert.equal(limiter.hit("a", 0), true);
  assert.equal(limiter.hit("a", 10), true);
  assert.equal(limiter.hit("a", 20), false);
  assert.equal(limiter.hit("b", 20), true);
  assert.equal(limiter.hit("a", 1000), true);
  // Bounded memory: a third key evicts instead of growing the map.
  assert.equal(limiter.hit("c", 1001), true);
});

test("registry declares every target id with a valid page and app", () => {
  assert.deepEqual(Object.keys(MP_CODE_TARGETS).sort(), [...MP_CODE_TARGET_IDS].sort());
  for (const target of Object.values(MP_CODE_TARGETS)) {
    assert.match(target.page, /^[\w-]+(\/[\w-]+)*$/);
    assert.ok(Object.values(MiniprogramApp).includes(target.app));
  }
  const target = getMpCodeTarget("search-app.entry-detail")!;
  assert.equal(target.app, "search-app");
  assert.equal(target.page, "pages/entry-detail/entry-detail");
  assert.equal(getMpCodeTarget("toString"), null);
  assert.equal(getMpCodeTarget("unknown"), null);
  assert.deepEqual(parseTargetParams(target, new URLSearchParams({ entryId: entryId.toUpperCase(), extra: "x" })), { entryId });
  assert.equal(parseTargetParams(target, new URLSearchParams({ entryId: "not-a-uuid" })), null);
  assert.equal(parseTargetParams(target, new URLSearchParams()), null);
});

test("image URL carries target params, source and optional sid", () => {
  const url = new URL(mpCodeImageUrl({ target: "search-app.entry-detail", params: { entryId }, source: "web_share_card", shareId: sid }), "https://x.test");
  assert.equal(url.pathname, "/api/public/mp-code");
  assert.deepEqual(Object.fromEntries(url.searchParams), { target: "search-app.entry-detail", entryId, source: "web_share_card", sid });
  assert.equal(new URL(mpCodeImageUrl({ target: "search-app.entry-detail", params: { entryId }, source: "web_entry_detail" }), "https://x.test").searchParams.has("sid"), false);
});

test("getOrCreateMpCode reuses existing codes and retries unique violations", async () => {
  const rows = new Map<string, { code: string }>();
  let failNext = 0;
  const db = {
    mp_codes: {
      findUnique: async ({ where }: any) => rows.get(where.dedupe_key) ?? null,
      create: async ({ data }: any) => {
        if (failNext-- > 0) throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });
        assert.ok(isShortCode(data.code));
        rows.set(data.dedupe_key, { code: data.code });
        return { code: data.code };
      },
    },
  } as any;
  const input = { target: "search-app.entry-detail", params: { entryId }, shareId: null, source: "web_entry_detail" };
  const first = await getOrCreateMpCode(input, db);
  assert.equal(await getOrCreateMpCode({ ...input, params: { entryId } }, db), first);
  assert.notEqual(await getOrCreateMpCode({ ...input, shareId: sid }, db), first);
  failNext = 1;
  assert.ok(isShortCode(await getOrCreateMpCode({ ...input, source: "web_share_card" }, db)));
  failNext = 5;
  await assert.rejects(getOrCreateMpCode({ ...input, shareId: "7f1c3d9a-1b2c-4d5e-8f90-123456789abc" }, db), /allocate/);
  const other = { mp_codes: { findUnique: async () => null, create: async () => { throw new Error("db down"); } } } as any;
  await assert.rejects(getOrCreateMpCode(input, other), /db down/);
});

test("analytics catalog accepts mp_code_render / mp_code_open and the server event", () => {
  const render = { target: "search-app.entry-detail", entryId, shareId: sid, source: "web_share_card", success: true };
  assert.deepEqual(parseClientEvent("mp_code_render", { ...render, extra: 1 }), render);
  assert.equal(parseClientEvent("mp_code_render", { ...render, source: "other" }), null);
  assert.equal(parseClientEvent("mp_code_render", { ...render, target: "other" }), null);
  assert.equal(parseClientEvent("mp_code_render", { ...render, shareId: "bad" }), null);
  const open = { target: "search-app.entry-detail", entryId, code: "AbCdEfGh12", wxScene: 1047 };
  assert.deepEqual(parseClientEvent("mp_code_open", open), open);
  assert.equal(parseClientEvent("mp_code_open", { ...open, code: "c=AbCdEfGh12" }), null);
  assert.equal(parseClientEvent("mp_code_open", { ...open, wxScene: undefined }), null);
  assert.deepEqual(parseClientEvent("mp_code_open", { ...open, envVersion: "trial" }), { ...open, envVersion: "trial" });
  assert.equal(parseClientEvent("mp_code_open", { ...open, envVersion: "beta" }), null);
  assert.ok(SERVER_EVENT_NAMES.includes("mp_code_resolve"));
  assert.deepEqual([...MP_CODE_SOURCES], ["web_share_card", "web_entry_detail", "card_app"]);
  assert.deepEqual(parseClientEvent("mp_code_render", { ...render, source: "card_app" }), { ...render, source: "card_app" });
});

function loadRoute(path: string, dependencies: Record<string, unknown>) {
  const module = { exports: {} as any };
  const code = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, Buffer, Error, Uint8Array, console: { warn() {} }, process, require: (name: string) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  } });
  return module.exports;
}

function loadCodeRoute(options: { valid?: () => Promise<boolean>; generate?: (app: string, req: any) => Promise<any> } = {}) {
  const created: any[] = [];
  const generated: any[] = [];
  const target = { ...MP_CODE_TARGETS["search-app.entry-detail"], validate: options.valid ?? (async () => true) };
  const route = loadRoute("app/api/public/mp-code/route.ts", {
    "next/server": { NextResponse },
    "@/lib/library/submission-guard": { clientIpHash: (req: NextRequest) => req.headers.get("x-forwarded-for") ?? "ip" },
    "@/lib/mp-code/constants": { MP_CODE_SOURCES },
    "@/lib/mp-code/rate-limit": { createWindowLimiter },
    "@/lib/mp-code/service": { getOrCreateMpCode: async (input: any) => { created.push(input); return "AbCdEfGh12"; } },
    "@/lib/mp-code/short-code": { sceneForCode },
    "@/lib/mp-code/targets": { getMpCodeTarget: (id: string) => (id === "search-app.entry-detail" ? target : null), parseTargetParams },
    "@/lib/wechat/wxacode": {
      WXA_CODE_ENVIRONMENTS: ["release", "trial", "develop"],
      WxaCodeError,
      generateUnlimitedCode: options.generate ?? (async (app: string, req: any) => { generated.push({ app, ...req }); return { bytes: Buffer.from([1, 2, 3]), contentType: "image/png" }; }),
    },
  });
  const get = (query: Record<string, string>, ip = "ip") =>
    route.GET(new NextRequest(`https://example.com/api/public/mp-code?${new URLSearchParams(query)}`, { headers: { "x-forwarded-for": ip } }));
  return { get, created, generated, route };
}

const okQuery = { target: "search-app.entry-detail", entryId, source: "web_entry_detail" };

test("mp-code route validates input before touching the database or WeChat", async () => {
  const { get, created, generated } = loadCodeRoute();
  for (const [query, code] of [
    [{ ...okQuery, target: "nope" }, "INVALID_TARGET"],
    [{ ...okQuery, entryId: "nope" }, "INVALID_PARAMS"],
    [{ ...okQuery, source: "nope" }, "INVALID_SOURCE"],
    [{ ...okQuery, sid: "nope" }, "INVALID_SID"],
    [{ ...okQuery, env: "beta" }, "INVALID_ENV"],
  ] as const) {
    const response = await get(query);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, code);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  assert.equal(created.length + generated.length, 0);
  assert.equal((await get({ ...okQuery, source: "nope" })).headers.get("Access-Control-Allow-Origin"), "*");
  const missing = loadCodeRoute({ valid: async () => false });
  assert.equal((await missing.get(okQuery)).status, 404);
  assert.equal(missing.created.length, 0);
});

test("mp-code route returns a cacheable PNG for untracked codes and a private one with sid", async () => {
  const { get, created, generated } = loadCodeRoute();
  let response = await get(okQuery);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.match(response.headers.get("Cache-Control")!, /^public/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([1, 2, 3]));
  assert.deepEqual(JSON.parse(JSON.stringify(created[0])), { target: "search-app.entry-detail", params: { entryId }, shareId: null, source: "web_entry_detail" });
  assert.deepEqual(JSON.parse(JSON.stringify(generated[0])), { app: "search-app", scene: "c=AbCdEfGh12", page: "pages/entry-detail/entry-detail", env: "release" });

  response = await get({ ...okQuery, source: "web_share_card", sid: sid.toUpperCase() });
  assert.match(response.headers.get("Cache-Control")!, /^private/);
  assert.equal(created[1].shareId, sid);
});

test("mp-code route generates trial / develop codes on request without caching them", async () => {
  const saved = process.env.WECHAT_MP_CODE_ENV_VERSION;
  try {
    delete process.env.WECHAT_MP_CODE_ENV_VERSION;
    const { get, created, generated } = loadCodeRoute();
    for (const env of ["trial", "develop"]) {
      const response = await get({ ...okQuery, env });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
    const shared = await get({ ...okQuery, source: "web_share_card", sid, env: "trial" });
    assert.equal(shared.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(generated.map((g) => g.env), ["trial", "develop", "trial"]);
    // The short code does not depend on the environment.
    assert.deepEqual(JSON.parse(JSON.stringify(created[0])), JSON.parse(JSON.stringify(created[1])));
    assert.equal(created[2].shareId, sid);

    const release = await get({ ...okQuery, env: "release" });
    assert.match(release.headers.get("Cache-Control")!, /^public/);
    assert.equal(generated[3].env, "release");

    // Without `env` the configured default still applies.
    process.env.WECHAT_MP_CODE_ENV_VERSION = "trial";
    await get(okQuery);
    assert.equal(generated[4].env, "trial");
    await get({ ...okQuery, env: "release" });
    assert.equal(generated[5].env, "release");
  } finally {
    if (saved === undefined) delete process.env.WECHAT_MP_CODE_ENV_VERSION;
    else process.env.WECHAT_MP_CODE_ENV_VERSION = saved;
  }
});

test("mp-code route allows cross-origin reads for the card site", async () => {
  const { get, created, route } = loadCodeRoute();
  const response = await get({ ...okQuery, source: "card_app" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(response.headers.get("Cache-Control")!, /^public/);
  assert.equal(created[0].source, "card_app");
  const preflight = route.OPTIONS();
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(preflight.headers.get("Access-Control-Allow-Methods"), /GET/);
});

test("mp-code route drops sid past the per-IP limit and refuses floods", async () => {
  const { get, created } = loadCodeRoute();
  for (let i = 0; i < 30; i++) await get({ ...okQuery, sid }, "a");
  assert.ok(created.every((input) => input.shareId === sid));
  const degraded = await get({ ...okQuery, sid }, "a");
  assert.equal(degraded.status, 200);
  assert.equal(created.at(-1).shareId, null);
  assert.equal(degraded.headers.get("Cache-Control"), "no-store");
  assert.equal((await get({ ...okQuery, sid }, "b")).status, 200);
  assert.equal(created.at(-1).shareId, sid);
  let last;
  for (let i = 0; i < 100; i++) last = await get(okQuery, "a");
  assert.equal(last!.status, 429);
});

test("mp-code route prefetch keeps the share id and has its own limit", async () => {
  const { get, created } = loadCodeRoute();
  const prefetchQuery = { ...okQuery, source: "web_share_card", sid, prefetch: "1" };
  for (const query of [{ ...okQuery, prefetch: "1" }, { ...prefetchQuery, prefetch: "true" }]) {
    const response = await get(query);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_PREFETCH");
  }
  for (let i = 0; i < 40; i++) assert.equal((await get(prefetchQuery, "a")).status, 200);
  assert.ok(created.every((input) => input.shareId === sid));
  const skipped = await get(prefetchQuery, "a");
  assert.equal(skipped.status, 429);
  assert.equal((await skipped.json()).code, "PREFETCH_LIMITED");
  assert.equal(created.length, 40);
  // Prefetching did not use up the IP's tracked codes for real shares.
  for (let i = 0; i < 30; i++) await get({ ...okQuery, source: "web_share_card", sid }, "a");
  assert.equal(created.at(-1).shareId, sid);
  assert.equal(created.length, 70);
});

test("mp-code route reports missing credentials and WeChat failures as JSON", async () => {
  let response = await loadCodeRoute({ generate: async () => { throw new WxaCodeError("no creds", "NOT_CONFIGURED"); } }).get(okQuery);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "Miniprogram code is not configured", code: "NOT_CONFIGURED" });
  response = await loadCodeRoute({ generate: async () => { throw new WxaCodeError("x", 41030); } }).get(okQuery);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, "GENERATION_FAILED");
  response = await loadCodeRoute({ valid: async () => { throw new Error("db"); } }).get(okQuery);
  assert.equal(response.status, 503);
});

test("scene route resolves codes and records mp_code_resolve", async () => {
  const events: any[] = [];
  let lookups = 0;
  let row: any = { code: "AbCdEfGh12", target: "search-app.entry-detail", params: { entryId }, share_id: sid, source: "web_share_card" };
  const route = loadRoute("app/api/public/mp-code/scene/route.ts", {
    "next/server": { NextResponse, after: (fn: () => unknown) => fn() },
    "@/lib/analytics/server": { recordServerEvent: async (name: string, props: any) => { events.push({ name, props }); } },
    "@/lib/mp-code/service": { findMpCode: async (code: string) => { lookups++; return row && row.code === code ? row : null; } },
    "@/lib/mp-code/short-code": { isShortCode },
    "@/lib/mp-code/targets": { getMpCodeTarget },
  });
  const get = (c: string) => route.GET(new NextRequest(`https://example.com/api/public/mp-code/scene?c=${encodeURIComponent(c)}`));
  let response = await get("AbCdEfGh12");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), {
    target: "search-app.entry-detail", app: "search-app", page: "pages/entry-detail/entry-detail",
    params: { entryId }, shareId: sid, source: "web_share_card",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [{ name: "mp_code_resolve", props: { target: "search-app.entry-detail", code: "AbCdEfGh12", shareId: sid, source: "web_share_card", app: "search-app", entryId } }]);

  assert.equal((await get("c=AbCdEfGh12")).status, 404);
  assert.equal(lookups, 1);
  assert.equal((await get("ZZZZZZZZZZ")).status, 404);
  row = { ...row, target: "removed.target" };
  assert.equal((await get("AbCdEfGh12")).status, 404);
  assert.equal(events.length, 1);
});

test("generic WeChat module keeps tokens per app and reads each app's credentials", async () => {
  const oldFetch = globalThis.fetch;
  const saved = { ...process.env };
  process.env.WECHAT_MINIPROGRAM_SEARCH_APPID = "search-app-id";
  process.env.WECHAT_MINIPROGRAM_SEARCH_SECRET = "search-secret";
  delete process.env.WECHAT_MINIPROGRAM_YUE_CUBE_GAME_APPID;
  const calls: any[] = [];
  globalThis.fetch = (async (url: any, options: any) => {
    const body = JSON.parse(options.body);
    calls.push({ url: String(url), body });
    if (String(url).includes("stable_token")) return Response.json({ access_token: `token-${body.appid}`, expires_in: 7200 });
    return new Response(new Uint8Array([9]), { headers: { "content-type": "image/png" } });
  }) as typeof fetch;
  try {
    const request = { scene: "c=AbCdEfGh12", page: "pages/entry-detail/entry-detail", env: "release" as const };
    await generateUnlimitedCode(MiniprogramApp.SearchApp, request);
    await generateUnlimitedCode(MiniprogramApp.SearchApp, request);
    assert.equal(calls.filter((call) => call.url.includes("stable_token")).length, 1);
    assert.equal(calls[0].body.appid, "search-app-id");
    assert.match(calls[1].url, /access_token=token-search-app-id/);
    assert.deepEqual(calls[1].body, { scene: "c=AbCdEfGh12", page: "pages/entry-detail/entry-detail", env_version: "release", check_path: true, width: 430 });
    await assert.rejects(generateUnlimitedCode(MiniprogramApp.YueCubeGame, request), (error: unknown) => error instanceof WxaCodeError && error.code === "NOT_CONFIGURED");
  } finally {
    globalThis.fetch = oldFetch;
    process.env = saved;
  }
});
