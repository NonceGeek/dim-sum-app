import assert from "node:assert/strict";
import test from "node:test";
import {
  buildContextNote,
  parseChatRequest,
  wantsJsonResponse,
  withContextNote,
} from "./request";

const id = "0f1c3d9a-1b2c-4d5e-8f90-123456789abc";
const entryId = "1f1c3d9a-1b2c-4d5e-8f90-123456789abc";
const text = { kind: "text", text: "「冇问题」怎么用？" };

test("web requests keep the original shape and ignore context", () => {
  const parsed = parseChatRequest({ id, message: text, context: { source: "tab" } }, "web");
  assert.deepEqual(parsed, { id, message: { kind: "text", text: "「冇问题」怎么用？" } });
  assert.equal(parseChatRequest({ id, message: { kind: "text", text: " " } }, "web"), null);
  assert.equal(parseChatRequest({ id: "x", message: text }, "web"), null);
  assert.equal(parseChatRequest(null, "web"), null);
});

test("miniprogram requests accept an optional entry context", () => {
  assert.deepEqual(parseChatRequest({ id, message: text }, "search-app"), { id, message: text });
  assert.deepEqual(
    parseChatRequest({ id, message: text, context: { source: "daily_entry", entryId } }, "search-app")
      ?.context,
    { source: "daily_entry", entryId },
  );
  assert.deepEqual(
    parseChatRequest({ id, message: text, context: { source: "search_result", query: " 食饭 " } }, "search-app")
      ?.context,
    { source: "search_result", query: "食饭" },
  );
  // 空关键字视为未传
  assert.deepEqual(
    parseChatRequest({ id, message: text, context: { source: "tab", query: "  " } }, "search-app")?.context,
    { source: "tab" },
  );
  assert.equal(
    parseChatRequest({ id, message: text, context: { source: "share" } }, "search-app"),
    null,
  );
  assert.equal(
    parseChatRequest({ id, message: text, context: { source: "daily_entry", entryId: "123" } }, "search-app"),
    null,
  );
  assert.equal(
    parseChatRequest({ id, message: text, context: { source: "search_result", query: "字".repeat(101) } }, "search-app"),
    null,
  );
  const action = { kind: "action", label: "答对了 2/3 题" };
  assert.deepEqual(parseChatRequest({ id, message: action }, "search-app")?.message, action);
});

test("only miniprogram requests can opt out of streaming", () => {
  assert.equal(wantsJsonResponse("https://x.test/api/miniprogram/assistant/chat?stream=0", "search-app"), true);
  assert.equal(wantsJsonResponse("https://x.test/api/miniprogram/assistant/chat?stream=false", "search-app"), true);
  assert.equal(wantsJsonResponse("https://x.test/api/miniprogram/assistant/chat", "search-app"), false);
  assert.equal(wantsJsonResponse("https://x.test/api/miniprogram/assistant/chat?stream=1", "search-app"), false);
  assert.equal(wantsJsonResponse("https://x.test/api/assistant/chat?stream=0", "web"), false);
});

test("context notes describe the entry and keyword for the model", () => {
  const entry = { corpusId: 42, text: "冇问题", jyutping: "mou5 man6 tai4", meaning: "没问题" };
  const daily = buildContextNote({ source: "daily_entry", entryId }, entry);
  assert.ok(daily?.includes("「每日一句」"));
  assert.ok(daily?.includes('"corpusId":42'));
  // 入口语料已检索：本轮直接展示，不再调用检索工具
  assert.ok(daily?.includes("本轮不要调用 search_corpus"));
  const search = buildContextNote({ source: "search_result", query: "食饭" }, null);
  assert.ok(search?.includes("「食饭」"));
  assert.ok(search?.includes("搜索结果页"));
  // 只从 Tab 进入或词条查不到时没有额外上下文
  assert.equal(buildContextNote({ source: "tab" }, null), null);
  assert.equal(buildContextNote({ source: "daily_entry", entryId }, null), null);
  assert.equal(withContextNote("你好", null), "你好");
  assert.equal(withContextNote("你好", "[对话上下文]\nx"), "[对话上下文]\nx\n\n[用户消息]\n你好");
});

test("requestId is optional and must be a uuid (#561)", () => {
  const requestId = "2f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  assert.equal(parseChatRequest({ id, message: text, requestId }, "web")?.requestId, requestId);
  assert.equal(parseChatRequest({ id, message: text, requestId }, "search-app")?.requestId, requestId);
  assert.equal(parseChatRequest({ id, message: text }, "web")?.requestId, undefined);
  assert.equal(parseChatRequest({ id, message: text, requestId: "abc" }, "web"), null);
});
