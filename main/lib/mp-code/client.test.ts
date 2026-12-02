import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { loadMpCode, pregenerateMpCode } from "./client";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete (globalThis as { window?: unknown }).window;
});

function stubFetch(responses: (() => Response)[]) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return next();
  }) as typeof fetch;
  return calls;
}

test("loads a code once and returns a data URL shared by later callers", async () => {
  const calls = stubFetch([
    () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } }),
  ]);
  const url = "/api/public/mp-code?target=a&entryId=1&source=web_share_card&sid=s1";
  const [first, second] = await Promise.all([loadMpCode(url), loadMpCode(url)]);
  assert.equal(first, "data:image/jpeg;base64,AQID");
  assert.equal(second, first);
  assert.equal(await loadMpCode(url), first);
  assert.deepEqual(calls, [url]);
});

test("does not cache failures, so the next opening retries", async () => {
  const calls = stubFetch([
    () => Response.json({ error: "x", code: "GENERATION_FAILED" }, { status: 502 }),
    () => new Response(new Uint8Array([255]), { headers: { "content-type": "image/png" } }),
  ]);
  const url = "/api/public/mp-code?target=a&entryId=2&source=web_share_card&sid=s2";
  await assert.rejects(loadMpCode(url), /unavailable \(502\)/);
  assert.equal(await loadMpCode(url), "data:image/png;base64,/w==");
  assert.equal(calls.length, 2);
});

test("rejects a 200 response that is not an image", async () => {
  stubFetch([() => Response.json({ ok: true })]);
  await assert.rejects(loadMpCode("/api/public/mp-code?target=a&entryId=3&source=web_entry_detail"));
});

test("a pre-generation is shared with the card, marked for the server and retried normally on failure", async () => {
  (globalThis as { window?: unknown }).window = globalThis;
  const image = () => new Response(new Uint8Array([7]), { headers: { "content-type": "image/png" } });
  const url = "/api/public/mp-code?target=a&entryId=4&source=web_share_card&sid=s4";
  let calls = stubFetch([image]);
  pregenerateMpCode(url);
  pregenerateMpCode(url);
  assert.equal(await loadMpCode(url), "data:image/png;base64,Bw==");
  assert.deepEqual(calls, [`${url}&prefetch=1`]);

  const skippedUrl = "/api/public/mp-code?target=a&entryId=5&source=web_share_card&sid=s5";
  calls = stubFetch([() => Response.json({ code: "PREFETCH_LIMITED" }, { status: 429 }), image]);
  pregenerateMpCode(skippedUrl);
  const [first, second] = await Promise.all([loadMpCode(skippedUrl), loadMpCode(skippedUrl)]);
  assert.equal(first, "data:image/png;base64,Bw==");
  assert.equal(second, first);
  assert.deepEqual(calls, [`${skippedUrl}&prefetch=1`, skippedUrl]);
});
