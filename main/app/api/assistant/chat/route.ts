import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth";
import { handleAssistantChat } from "@/lib/assistant/handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return requireAuth(req, (req, userId) => handleAssistantChat(req, userId, "web"));
}
