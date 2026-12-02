import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET ??= "test-secret-for-miniprogram-assistant";

const base = "https://dimsum.test/api/miniprogram/assistant";
const params = { params: Promise.resolve({ id: "0f1c3d9a-1b2c-4d5e-8f90-123456789abc" }) };

test("miniprogram assistant routes reject requests without a miniprogram JWT", async () => {
  const chat = await import("@/app/api/miniprogram/assistant/chat/route");
  const list = await import("@/app/api/miniprogram/assistant/conversations/route");
  const detail = await import("@/app/api/miniprogram/assistant/conversations/[id]/route");
  const quota = await import("@/app/api/miniprogram/assistant/quota/route");

  const responses = [
    await chat.POST(new NextRequest(`${base}/chat`, { method: "POST", body: "{}" })),
    await list.GET(new NextRequest(`${base}/conversations`)),
    await detail.GET(new NextRequest(`${base}/conversations/x`), params),
    await detail.DELETE(new NextRequest(`${base}/conversations/x`, { method: "DELETE" }), params),
    await quota.GET(new NextRequest(`${base}/quota`, { headers: { Authorization: "Bearer not-a-jwt" } })),
  ];
  for (const response of responses) assert.equal(response.status, 401);
});

test("a valid miniprogram JWT reaches the shared chat handler", async () => {
  const { generateMiniprogramToken } = await import("@/lib/miniprogram-jwt");
  const chat = await import("@/app/api/miniprogram/assistant/chat/route");
  const token = await generateMiniprogramToken({
    userId: "user-1",
    openId: "open-1",
    role: "LEARNER",
    isSystemAdmin: false,
  } as Parameters<typeof generateMiniprogramToken>[0]);
  // 请求体校验在查库之前，非法 context 直接 400
  const response = await chat.POST(
    new NextRequest(`${base}/chat?stream=0`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        id: "0f1c3d9a-1b2c-4d5e-8f90-123456789abc",
        message: { kind: "text", text: "你好" },
        context: { source: "unknown" },
      }),
    }),
  );
  assert.equal(response.status, 400);
});
