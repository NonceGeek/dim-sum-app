import { encode } from "next-auth/jwt";
import { NextRequest } from "next/server";
import assert from "node:assert/strict";
import test from "node:test";
import proxy from "../proxy";
import { preferredLocaleRedirectPath } from "./locale-preference";

const secret = "isolated-locale-test-secret-not-a-real-credential";
process.env.NEXTAUTH_SECRET = secret;
process.env.NEXTAUTH_URL = "http://localhost:3000";

async function request(path: string, locale: string | undefined, cookie = "") {
  const token = await encode({
    token: { id: "test-user", role: "LEARNER", isSystemAdmin: true, locale },
    secret,
  });
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: {
      "accept-language": "en-US,en;q=0.9",
      cookie: [`next-auth.session-token=${token}`, cookie].filter(Boolean).join("; "),
    },
  });
}

test("redirect path keeps the rest of the URL and stops once the locale matches", () => {
  assert.equal(preferredLocaleRedirectPath("/en/admin/users", "?q=1", "en", "zh-CN"), "/zh-CN/admin/users?q=1");
  assert.equal(preferredLocaleRedirectPath("/en", "", undefined, "zh-CN"), "/zh-CN");
  assert.equal(preferredLocaleRedirectPath("/admin", "", "en", "zh-CN"), "/zh-CN/admin");
  assert.equal(preferredLocaleRedirectPath("/admin", "", undefined, "en"), "/en/admin");
  assert.equal(preferredLocaleRedirectPath("/admin", "", "zh-CN", "zh-CN"), null);
  assert.equal(preferredLocaleRedirectPath("/en/admin", "", "zh-CN", "en"), null);
});

test("a saved Chinese preference beats an English browser with no locale cookie", async () => {
  const first = await proxy(await request("/admin", "zh-CN"));
  assert.equal(first.status, 307);
  assert.equal(first.headers.get("location"), "http://localhost:3000/zh-CN/admin");
  assert.equal(first.cookies.get("NEXT_LOCALE")?.value, "zh-CN");
  // The browser now carries the cookie: Chinese is served without another redirect.
  const refreshed = await proxy(await request("/admin", "zh-CN", "NEXT_LOCALE=zh-CN"));
  assert.equal(refreshed.status, 200);
  assert.ok(refreshed.headers.get("x-middleware-rewrite")?.includes("/zh-CN/admin"));
});

test("a stale English URL or cookie from another device follows the account", async () => {
  const prefixed = await proxy(await request("/en/admin/users?page=2", "zh-CN", "NEXT_LOCALE=en"));
  assert.equal(prefixed.headers.get("location"), "http://localhost:3000/zh-CN/admin/users?page=2");
  const english = await proxy(await request("/admin", "en", "NEXT_LOCALE=zh-CN"));
  assert.equal(english.headers.get("location"), "http://localhost:3000/en/admin");
  assert.equal(english.cookies.get("NEXT_LOCALE")?.value, "en");
  const settled = await proxy(await request("/en/admin", "en", "NEXT_LOCALE=en"));
  assert.equal(settled.status, 200);
});

test("users without a saved language keep cookie and browser detection", async () => {
  const res = await proxy(await request("/admin", undefined, "NEXT_LOCALE=zh-CN"));
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("x-middleware-rewrite")?.includes("/zh-CN/admin"));
});
