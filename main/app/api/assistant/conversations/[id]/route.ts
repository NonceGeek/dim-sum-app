import { NextRequest } from "next/server";
import type { AppRouteContext } from "@/lib/app-route-context";
import { requireAuth } from "@/lib/auth";
import { handleDeleteConversation, handleGetConversation } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: AppRouteContext) {
  return requireAuth(req, (_req, userId) => handleGetConversation(context, userId));
}

export async function DELETE(req: NextRequest, context: AppRouteContext) {
  return requireAuth(req, (_req, userId) => handleDeleteConversation(context, userId));
}
