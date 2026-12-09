import { NextResponse } from "next/server";
import { createUIMessageStreamResponse, toUIMessageStream, type ModelMessage } from "ai";
import { Prisma } from "@prisma/client";
import type { AppRouteContext } from "@/lib/app-route-context";
import { getStringRouteParam } from "@/lib/app-route-context";
import { prisma } from "@/lib/prisma";
import { fetchEntryIdentitiesByUniqueIds } from "@/lib/search/entry-query";
import { streamAssistant, summarizeSteps } from "./agent";
import { stripBlockMarkers, stripJyutping, type Block, type HydratedBlock } from "./blocks";
import {
  ensureConversation,
  findOwnedConversation,
  groundingFromHistory,
  loadRecentMessages,
  toModelMessages,
  toUIMessages,
  type AssistantTiming,
} from "./conversation";
import { getAssistantModel, getAssistantModelId } from "./model";
import { acceptCountedMessage, getQuota } from "./quota";
import {
  buildContextNote,
  parseChatRequest,
  wantsJsonResponse,
  withContextNote,
  type AssistantClient,
  type AssistantContext,
} from "./request";
import { summarizeEntry, type ToolTraceItem } from "./tools";

/**
 * 小助手接口的共用处理逻辑。Web（NextAuth session）与小程序（JWT）两层路由只在鉴权上不同。
 */

const NO_STORE = { "Cache-Control": "no-store" };
const LIST_LIMIT = 50;
const MESSAGE_LIMIT = 100;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAILURE_MESSAGE = "小助手暂时无法回答，请稍后再试。";
// 非流式请求等待落库的上限，避免 onEnd 未触发时一直挂起
const PERSIST_WAIT_MS = 5_000;

type ShowBlocksOutput = { blocks: HydratedBlock[]; declared: Block[] };

function timingOf(trace: ToolTraceItem[], startedAt: number): AssistantTiming {
  return {
    elapsedMs: Date.now() - startedAt,
    tools: trace
      .filter((item) => item.tool !== "show_blocks")
      .map((item) => ({ tool: item.tool, ms: item.ms ?? null })),
  };
}

type StepLike = {
  text: string;
  toolResults: readonly { toolName: string; dynamic?: boolean; output: unknown }[];
};

function showBlocksOutputs(steps: readonly StepLike[]): ShowBlocksOutput[] {
  return steps.flatMap((step) =>
    step.toolResults.flatMap((toolResult) =>
      toolResult.toolName === "show_blocks" && !toolResult.dynamic
        ? [toolResult.output as ShowBlocksOutput]
        : [],
    ),
  );
}

/** 一轮回答的最终文字（去掉模型自行书写的粤拼），与落库内容一致。 */
export function answerText(steps: readonly StepLike[]): string {
  return stripJyutping(stripBlockMarkers(steps.map((step) => step.text).join("\n"))).text;
}

/** 入口带的词条：查到公开语料时给模型看摘要，查不到就忽略。 */
async function loadContextEntry(context: AssistantContext | undefined) {
  if (!context?.entryId) return null;
  try {
    const [entry] = await fetchEntryIdentitiesByUniqueIds([context.entryId]);
    return entry ? summarizeEntry(entry) : null;
  } catch (error) {
    console.error("Assistant context entry lookup failed:", error);
    return null;
  }
}

export async function handleAssistantChat(
  req: Request,
  userId: string,
  client: AssistantClient,
): Promise<NextResponse> {
  const request = parseChatRequest(await req.json().catch(() => null), client);
  if (!request) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const { id, message, context, requestId } = request;
  const content = message.kind === "text" ? message.text : message.label;
  const role = message.kind === "text" ? "user" : "action";
  const json = wantsJsonResponse(req.url, client);

  const quota = await getQuota(userId);
  if (quota.remaining <= 0) {
    return NextResponse.json(
      { error: "Daily limit reached", code: "QUOTA_EXCEEDED", quota },
      { status: 429 },
    );
  }

  try {
    getAssistantModel();
  } catch (error) {
    console.error("Assistant model unavailable:", error);
    return NextResponse.json({ error: "Assistant unavailable" }, { status: 503 });
  }

  const conversation = await ensureConversation(id, userId, content, {
    client,
    source: context?.source ?? null,
  });
  if (!conversation) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  const history = await loadRecentMessages(conversation.id);
  const accepted = await acceptCountedMessage({
    conversationId: conversation.id,
    userId,
    role,
    content,
    requestId,
  });
  if (accepted.status === "quota_exceeded") {
    return NextResponse.json(
      { error: "Daily limit reached", code: "QUOTA_EXCEEDED", quota: accepted.quota },
      { status: 429 },
    );
  }
  if (accepted.status === "duplicate") {
    // 只有带 requestId 的请求会走到这里；原请求仍在处理或已完成，不重复回答、不计次
    return NextResponse.json(
      { error: "Duplicate request", code: "DUPLICATE_REQUEST" },
      { status: 409 },
    );
  }

  // context 只在会话第一条消息生效
  const grounding = groundingFromHistory(history);
  let modelContent = content;
  if (context && history.length === 0) {
    const entry = await loadContextEntry(context);
    if (entry) grounding.corpusIds.add(entry.corpusId);
    modelContent = withContextNote(content, buildContextNote(context, entry));
  }

  // 重新提交时历史末尾是失败的同一提问，与本条合并（collapseRetries）
  const pending = { id: "pending", role, content, blocks: [], created_at: new Date() };
  const modelRows = toModelMessages([...history, pending]);
  const messages: ModelMessage[] = [
    ...modelRows.slice(0, -1),
    ...toModelMessages([{ ...pending, content: modelContent }]),
  ];
  const trace: ToolTraceItem[] = [];
  const startedAt = Date.now();
  const modelId = getAssistantModelId();

  let markPersisted: () => void = () => {};
  const persisted = new Promise<void>((resolve) => {
    markPersisted = resolve;
  });

  const { result, tools } = streamAssistant({
    messages,
    grounding,
    trace,
    onEnd: async ({ steps, totalUsage }) => {
      const timing = summarizeSteps(steps);
      console.info(
        "Assistant timing",
        JSON.stringify({ conversationId: conversation.id, client, ...timing }),
      );
      const declared = showBlocksOutputs(steps).flatMap((output) => output.declared);
      try {
        await prisma.$transaction([
          prisma.assistant_messages.create({
            data: {
              conversation_id: conversation.id,
              user_id: userId,
              role: "assistant",
              content: answerText(steps),
              blocks: declared,
              tool_trace: { tools: trace, timing } as unknown as Prisma.InputJsonValue,
              model: modelId,
              input_tokens: totalUsage.inputTokens ?? null,
              output_tokens: totalUsage.outputTokens ?? null,
            },
          }),
          prisma.assistant_conversations.update({
            where: { id: conversation.id },
            data: { updated_at: new Date() },
          }),
        ]);
      } catch (error) {
        console.error("Failed to persist assistant message:", error);
      } finally {
        markPersisted();
      }
    },
  });

  if (json) {
    let failure: unknown = null;
    await result.consumeStream({
      onError: (error) => {
        failure ??= error;
      },
    });
    const steps = failure ? [] : await Promise.resolve(result.steps).catch((error) => {
      failure = error;
      return [];
    });
    if (failure) {
      console.error("Assistant answer failed:", failure);
      return NextResponse.json({ error: FAILURE_MESSAGE }, { status: 503 });
    }
    await Promise.race([persisted, new Promise((resolve) => setTimeout(resolve, PERSIST_WAIT_MS))]);
    return NextResponse.json(
      {
        conversationId: conversation.id,
        message: {
          role: "assistant",
          text: answerText(steps),
          blocks: showBlocksOutputs(steps).flatMap((output) => output.blocks),
          timing: timingOf(trace, startedAt),
        },
      },
      { headers: NO_STORE },
    );
  }

  // 客户端断开时仍跑完并落库
  void result.consumeStream();

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      tools,
      // 结束时把总用时与各次工具耗时随消息下发，前端显示“用时 X 秒”
      messageMetadata: ({ part }) =>
        part.type === "finish" ? { timing: timingOf(trace, startedAt) } : undefined,
      onError: (error) => {
        console.error("Assistant stream failed:", error);
        return FAILURE_MESSAGE;
      },
    }),
  }) as NextResponse;
}

export async function handleListConversations(userId: string): Promise<NextResponse> {
  const conversations = await prisma.assistant_conversations.findMany({
    where: { user_id: userId, deleted_at: null },
    orderBy: { updated_at: "desc" },
    take: LIST_LIMIT,
    select: { id: true, title: true, created_at: true, updated_at: true },
  });
  return NextResponse.json(
    {
      conversations: conversations.map((conversation) => ({
        id: conversation.id,
        title: conversation.title,
        createdAt: conversation.created_at.toISOString(),
        updatedAt: conversation.updated_at.toISOString(),
      })),
    },
    { headers: NO_STORE },
  );
}

async function resolveOwnedConversation(context: AppRouteContext, userId: string) {
  const id = await getStringRouteParam(context, "id");
  return id && UUID_PATTERN.test(id) ? findOwnedConversation(id, userId) : null;
}

const notFound = () => NextResponse.json({ error: "Conversation not found" }, { status: 404 });

export async function handleGetConversation(
  context: AppRouteContext,
  userId: string,
): Promise<NextResponse> {
  const conversation = await resolveOwnedConversation(context, userId);
  if (!conversation) return notFound();
  const rows = await prisma.assistant_messages.findMany({
    where: { conversation_id: conversation.id },
    orderBy: { created_at: "asc" },
    take: MESSAGE_LIMIT,
    select: { id: true, role: true, content: true, blocks: true, tool_trace: true, created_at: true },
  });
  return NextResponse.json(
    {
      conversation: {
        id: conversation.id,
        title: conversation.title,
        updatedAt: conversation.updated_at.toISOString(),
      },
      messages: await toUIMessages(rows),
    },
    { headers: NO_STORE },
  );
}

export async function handleDeleteConversation(
  context: AppRouteContext,
  userId: string,
): Promise<NextResponse> {
  const conversation = await resolveOwnedConversation(context, userId);
  if (!conversation) return notFound();
  await prisma.assistant_conversations.update({
    where: { id: conversation.id },
    data: { deleted_at: new Date() },
  });
  return NextResponse.json({ ok: true });
}

/** 每日次数按 user_id 统计，Web 与小程序共用。 */
export async function handleQuota(userId: string): Promise<NextResponse> {
  return NextResponse.json(await getQuota(userId), { headers: NO_STORE });
}
