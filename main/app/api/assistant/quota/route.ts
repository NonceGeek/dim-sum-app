import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth";
import { handleQuota } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return requireAuth(req, (_req, userId) => handleQuota(userId));
}
