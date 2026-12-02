import { NextRequest } from "next/server";
import { requireMiniprogramAuth } from "@/lib/miniprogram-auth";
import { handleQuota } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";

/** 与 Web 共用每日次数。 */
export async function GET(req: NextRequest) {
  return requireMiniprogramAuth(req, (_req, user) => handleQuota(user.userId));
}
