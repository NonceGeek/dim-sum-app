import type { StreamTextTransform, ToolSet } from "ai";
import { BLOCK_MARKER_PREFIX, removeJyutping, stripBlockMarkers } from "./blocks";

// 末尾可能仍在输出中的粤拼片段：字母、数字、空格、括号
const PENDING_TAIL = /[A-Za-z0-9 \t(（]*$/;

/**
 * 从流式文本中去掉模型自行书写的粤拼。
 * 每段文本末尾的 ASCII 片段先缓存，直到后面出现其他字符再判断，避免粤拼被拆在两个分片里。
 */
export function splitStreamingText(buffer: string): { ready: string; pending: string } {
  const tail = buffer.match(PENDING_TAIL)?.[0] ?? "";
  return { ready: buffer.slice(0, buffer.length - tail.length), pending: tail };
}

export function stripJyutpingTransform<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return () => {
    const buffers = new Map<string, string>();
    return new TransformStream({
      transform(part, controller) {
        if (part.type === "text-delta") {
          const { ready, pending } = splitStreamingText((buffers.get(part.id) ?? "") + part.text);
          buffers.set(part.id, pending);
          if (ready) controller.enqueue({ ...part, text: removeJyutping(ready).text });
          return;
        }
        if (part.type === "text-end") {
          const rest = buffers.get(part.id);
          buffers.delete(part.id);
          if (rest) {
            controller.enqueue({ type: "text-delta", id: part.id, text: removeJyutping(rest).text });
          }
        }
        controller.enqueue(part);
      },
    });
  };
}

// 摘要最长缓存这么多字符；超过仍未闭合就当普通文字放出
const MARKER_MAX_LENGTH = 400;

/** 末尾可能是摘要开头（或未闭合的摘要）的部分先缓存。 */
export function splitMarkerText(buffer: string): { ready: string; pending: string } {
  const start = buffer.lastIndexOf("[");
  if (start === -1) return { ready: buffer, pending: "" };
  const tail = buffer.slice(start);
  const open =
    BLOCK_MARKER_PREFIX.startsWith(tail) ||
    (tail.startsWith(BLOCK_MARKER_PREFIX) && !tail.includes("]") && tail.length < MARKER_MAX_LENGTH);
  return open ? { ready: buffer.slice(0, start), pending: tail } : { ready: buffer, pending: "" };
}

/** 从流式文本中去掉模型照抄的组件摘要「[已展示组件: …]」（#613）。 */
export function stripBlockMarkerTransform<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return () => {
    const buffers = new Map<string, string>();
    return new TransformStream({
      transform(part, controller) {
        if (part.type === "text-delta") {
          const { ready, pending } = splitMarkerText(stripBlockMarkers((buffers.get(part.id) ?? "") + part.text));
          buffers.set(part.id, pending);
          if (ready) controller.enqueue({ ...part, text: ready });
          return;
        }
        if (part.type === "text-end") {
          const rest = buffers.get(part.id);
          buffers.delete(part.id);
          if (rest) controller.enqueue({ type: "text-delta", id: part.id, text: stripBlockMarkers(rest) });
        }
        controller.enqueue(part);
      },
    });
  };
}
