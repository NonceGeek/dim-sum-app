import type { ModelMessage, UIMessage } from "ai";
import { prisma } from "@/lib/prisma";
import { corpusIdsOf, questionIdsOf, stripBlockMarkers, type Block, type Grounding } from "./blocks";
import { hydrateBlockGroups } from "./hydrate";

export const HISTORY_LIMIT = 12;
const TITLE_LENGTH = 30;

export type MessageRole = "user" | "assistant" | "action";

export type StoredMessage = {
  id: string;
  role: string;
  content: string;
  blocks: unknown;
  tool_trace?: unknown;
  created_at: Date;
};

/** 一次回答的耗时：总用时与每次数据工具调用的耗时（不含展示组件）。 */
export type AssistantTiming = {
  elapsedMs: number;
  tools: { tool: string; ms: number | null }[];
};

export type AssistantUIMessage = UIMessage<{
  kind?: "action";
  createdAt?: string;
  timing?: AssistantTiming;
}>;

type StoredTrace = {
  tools?: { tool: string; ms?: number }[];
  timing?: { totalMs?: number };
};

/** 从保存的 tool_trace 还原耗时（早期消息没有计时则返回 undefined）。 */
export function timingFromTrace(trace: unknown): AssistantTiming | undefined {
  const stored = trace as StoredTrace | null;
  if (!stored || Array.isArray(stored) || typeof stored.timing?.totalMs !== "number") return undefined;
  return {
    elapsedMs: stored.timing.totalMs,
    tools: (stored.tools ?? [])
      .filter((item) => item.tool !== "show_blocks")
      .map((item) => ({ tool: item.tool, ms: item.ms ?? null })),
  };
}

export function storedBlocks(message: Pick<StoredMessage, "blocks">): Block[] {
  return Array.isArray(message.blocks) ? (message.blocks as Block[]) : [];
}

/** 查找当前用户的会话；不存在、已删除或属于他人时返回 null。 */
export async function findOwnedConversation(id: string, userId: string) {
  const conversation = await prisma.assistant_conversations.findUnique({ where: { id } });
  if (!conversation || conversation.deleted_at || conversation.user_id !== userId) {
    return null;
  }
  return conversation;
}

/**
 * 客户端为新会话生成 id；首条消息时创建会话。
 * id 已被他人或已删除会话占用时返回 null。
 */
export async function ensureConversation(
  id: string,
  userId: string,
  firstText: string,
  origin: { client?: string; source?: string | null } = {},
) {
  const owned = (conversation: { user_id: string; deleted_at: Date | null } | null) =>
    conversation && conversation.user_id === userId && !conversation.deleted_at;
  const existing = await prisma.assistant_conversations.findUnique({ where: { id } });
  if (existing) return owned(existing) ? existing : null;
  try {
    return await prisma.assistant_conversations.create({
      data: {
        id,
        user_id: userId,
        title: firstText.trim().slice(0, TITLE_LENGTH) || null,
        client: origin.client ?? "web",
        source: origin.source ?? null,
      },
    });
  } catch (error) {
    // 同一新会话的两个请求同时到达：另一个已创建，按已有会话处理
    if ((error as { code?: string })?.code !== "P2002") throw error;
    const created = await prisma.assistant_conversations.findUnique({ where: { id } });
    return owned(created) ? created : null;
  }
}

function isAsked(row: Pick<StoredMessage, "role">) {
  return row.role === "user" || row.role === "action";
}

/**
 * 回答失败后重新提交会再写入一条相同的提问（计次，#561）。展示历史和交给模型时
 * 只保留最后一条：紧接着出现相同提问的那条没有回答，略去。
 */
export function collapseRetries<T extends Pick<StoredMessage, "role" | "content">>(rows: T[]): T[] {
  return rows.filter((row, index) => {
    const next = rows[index + 1];
    return !(next && isAsked(row) && next.role === row.role && next.content.trim() === row.content.trim());
  });
}

export async function loadRecentMessages(conversationId: string, limit = HISTORY_LIMIT) {
  const rows = await prisma.assistant_messages.findMany({
    where: { conversation_id: conversationId },
    orderBy: { created_at: "desc" },
    take: limit,
    select: { id: true, role: true, content: true, blocks: true, created_at: true },
  });
  return rows.reverse();
}

/**
 * 历史消息转模型输入。展示过的组件还原成一次真实的 show_blocks 调用（只含类型与 id），
 * 不再把摘要拼进回答文字：否则模型会模仿摘要格式直接写字，跳过工具调用（#613）。
 */
export function toModelMessages(rows: StoredMessage[]): ModelMessage[] {
  return collapseRetries(rows).flatMap((row): ModelMessage[] => {
    if (row.role === "assistant") {
      const text = stripBlockMarkers(row.content).trim();
      const blocks = storedBlocks(row);
      const messages: ModelMessage[] = [];
      if (blocks.length) {
        const toolCallId = `history-${row.id}`;
        messages.push(
          {
            role: "assistant",
            content: [{ type: "tool-call", toolCallId, toolName: "show_blocks", input: { blocks } }],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId,
                toolName: "show_blocks",
                output: { type: "text", value: `已展示 ${blocks.length} 个组件` },
              },
            ],
          },
        );
      }
      if (text) messages.push({ role: "assistant", content: text });
      return messages;
    }
    if (row.role === "action") {
      return [{ role: "user", content: `[用户在组件上的操作] ${row.content}` }];
    }
    return [{ role: "user", content: row.content }];
  });
}

/** 此前已展示过的 id 视为已接地，允许追问时直接复用。 */
export function groundingFromHistory(rows: StoredMessage[]): Grounding {
  const grounding: Grounding = { corpusIds: new Set(), questionIds: new Set() };
  for (const row of rows) {
    if (row.role !== "assistant") continue;
    for (const block of storedBlocks(row)) {
      corpusIdsOf(block).forEach((id) => grounding.corpusIds.add(id));
      questionIdsOf(block).forEach((id) => grounding.questionIds.add(id));
    }
  }
  return grounding;
}

/** 历史消息转前端 UIMessage；组件重新查库填充，保证展示的是最新数据。 */
export async function toUIMessages(allRows: StoredMessage[]): Promise<AssistantUIMessage[]> {
  const rows = collapseRetries(allRows);
  const declaredByRow = rows.map((row) => (row.role === "assistant" ? storedBlocks(row) : []));
  const hydratedByRow = await hydrateBlockGroups(declaredByRow);
  return rows.map((row, index): AssistantUIMessage => {
    const createdAt = row.created_at.toISOString();
    if (row.role !== "assistant") {
      return {
        id: row.id,
        role: "user",
        metadata: { kind: row.role === "action" ? "action" : undefined, createdAt },
        parts: [{ type: "text", text: row.content }],
      };
    }
    const declared = declaredByRow[index];
    const parts: AssistantUIMessage["parts"] = [];
    if (declared.length) {
      parts.push({
        type: "tool-show_blocks",
        toolCallId: `history-${row.id}`,
        state: "output-available",
        input: { blocks: declared },
        output: { blocks: hydratedByRow[index], declared, dropped: 0, strippedJyutping: 0 },
      } as AssistantUIMessage["parts"][number]);
    }
    if (row.content) parts.push({ type: "text", text: row.content });
    return {
      id: row.id,
      role: "assistant",
      metadata: { createdAt, timing: timingFromTrace(row.tool_trace) },
      parts,
    };
  });
}
