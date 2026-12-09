import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { withPoolRetry } from "./corpus";

const DEFAULT_DAILY_LIMIT = 30;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function getDailyLimit(): number {
  const parsed = Number(process.env.ASSISTANT_DAILY_LIMIT);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_DAILY_LIMIT;
}

/** 当天（Asia/Shanghai）零点对应的 UTC 时间 */
export function startOfShanghaiDay(now = new Date()): Date {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - SHANGHAI_OFFSET_MS);
}

/** 计次的消息：用户提问与组件操作（每条计 1 次）。 */
function countedWhere(userId: string, now: Date): Prisma.assistant_messagesWhereInput {
  return {
    user_id: userId,
    role: { in: ["user", "action"] },
    created_at: { gte: startOfShanghaiDay(now) },
  };
}

export type Quota = { limit: number; used: number; remaining: number };

function quotaOf(used: number): Quota {
  const limit = getDailyLimit();
  return { limit, used, remaining: Math.max(0, limit - used) };
}

export async function getQuota(userId: string, now = new Date()): Promise<Quota> {
  return quotaOf(await prisma.assistant_messages.count({ where: countedWhere(userId, now) }));
}

export type CountedMessage = {
  conversationId: string;
  userId: string;
  role: "user" | "action";
  content: string;
  /** 客户端生成的请求 id，作为消息主键；同一 id 重复提交只受理一次 */
  requestId?: string;
};

export type AcceptResult =
  | { status: "accepted" }
  | { status: "quota_exceeded"; quota: Quota }
  | { status: "duplicate" };

/**
 * 检查额度并写入用户消息（#561）。按用户加事务锁，计数与写入在同一事务内，
 * 并发请求不会超出每日次数；requestId 已存在时视为重复提交，不再计次。
 */
export async function acceptCountedMessage(
  message: CountedMessage,
  now = new Date(),
): Promise<AcceptResult> {
  try {
    return await withPoolRetry(() =>
      prisma.$transaction(async (tx): Promise<AcceptResult> => {
        await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${`assistant:quota:${message.userId}`},0))`;
        if (message.requestId) {
          const existing = await tx.assistant_messages.findUnique({
            where: { id: message.requestId },
            select: { id: true },
          });
          if (existing) return { status: "duplicate" };
        }
        const used = await tx.assistant_messages.count({ where: countedWhere(message.userId, now) });
        const quota = quotaOf(used);
        if (quota.remaining <= 0) return { status: "quota_exceeded", quota };
        await tx.assistant_messages.create({
          data: {
            ...(message.requestId ? { id: message.requestId } : {}),
            conversation_id: message.conversationId,
            user_id: message.userId,
            role: message.role,
            content: message.content,
          },
        });
        return { status: "accepted" };
      }),
    );
  } catch (error) {
    // 主键冲突：同一 requestId 在锁外被他人占用等极端情况，也按重复处理
    if ((error as { code?: string })?.code === "P2002") return { status: "duplicate" };
    throw error;
  }
}
