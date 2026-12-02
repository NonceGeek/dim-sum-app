import { NextRequest } from "next/server";
import { requireMiniprogramAuth } from "@/lib/miniprogram-auth";
import { handleAssistantChat } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 粤AI 对话（#590）：默认 SSE（UI Message Stream），`?stream=0` 返回完整 JSON。 */
export async function POST(req: NextRequest) {
  return requireMiniprogramAuth(req, (req, user) =>
    handleAssistantChat(req, user.userId, "search-app"),
  );
}
