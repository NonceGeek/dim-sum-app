import { NextRequest } from "next/server";
import { requireMiniprogramAuth } from "@/lib/miniprogram-auth";
import { handleListConversations } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return requireMiniprogramAuth(req, (_req, user) => handleListConversations(user.userId));
}
