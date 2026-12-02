import { NextRequest } from "next/server";
import type { AppRouteContext } from "@/lib/app-route-context";
import { requireMiniprogramAuth } from "@/lib/miniprogram-auth";
import { handleDeleteConversation, handleGetConversation } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: AppRouteContext) {
  return requireMiniprogramAuth(req, (_req, user) => handleGetConversation(context, user.userId));
}

export async function DELETE(req: NextRequest, context: AppRouteContext) {
  return requireMiniprogramAuth(req, (_req, user) =>
    handleDeleteConversation(context, user.userId),
  );
}
