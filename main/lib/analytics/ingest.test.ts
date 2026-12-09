import assert from "node:assert/strict";
import test from "node:test";
import {
  deviceFromUserAgent,
  ingestBatchSchema,
  isBotUserAgent,
  normalizeQuery,
  parseClientEvent,
  referrerHost,
} from "./events";
import { toRow } from "./server";

test("unknown events and invalid payloads are dropped", () => {
  assert.equal(parseClientEvent("delete_everything", {}), null);
  assert.equal(parseClientEvent("search_result_click", { query: "x", section: "nope", entryId: "a", position: 0 }), null);
  const shareId = "6f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  assert.deepEqual(
    parseClientEvent("share_link_copy", { entryId: "abc", shareId, copyEntry: "share_card", extra: "dropped" }),
    { entryId: "abc", shareId, copyEntry: "share_card" },
  );
  // Older deployed clients remain valid; no attribution IDs are invented.
  assert.deepEqual(parseClientEvent("share_link_copy", { entryId: "abc" }), { entryId: "abc" });
  assert.deepEqual(parseClientEvent("page_view", { landing: true }), { landing: true });
});

test("miniprogram events: scene, surfaces and forwarding", () => {
  assert.deepEqual(parseClientEvent("page_view", { landing: true, scene: 1007 }), { landing: true, scene: 1007 });
  assert.equal(parseClientEvent("page_view", { scene: -1 }), null);
  const playSessionId = "7f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  const shareId = "8f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  assert.deepEqual(
    parseClientEvent("video_play", { entryId: "e1", videoId: "v1", playSessionId, surface: "miniprogram" }),
    { entryId: "e1", videoId: "v1", playSessionId, surface: "miniprogram" },
  );
  assert.deepEqual(
    parseClientEvent("share_card_open", { entryId: "e1", shareId, surface: "miniprogram" }),
    { entryId: "e1", shareId, surface: "miniprogram" },
  );
  assert.deepEqual(parseClientEvent("mp_share", { channel: "timeline" }), { channel: "timeline" });
});

test("#508 video failure and share landing parameters", () => {
  const ids = {
    playSessionId: "7f1c3d9a-1b2c-4d5e-8f90-123456789abc",
    loadAttemptId: "9f1c3d9a-1b2c-4d5e-8f90-123456789abc",
  };
  const failure = {
    entryId: "e1", videoId: "/v.mp4", ...ids, errorType: "timeout", loadElapsedMs: 15000,
    fallbackType: "text_audio", surface: "search_tile", query: "食饭", section: "similar",
  };
  assert.deepEqual(parseClientEvent("video_load_failed", failure), failure);
  assert.equal(parseClientEvent("video_load_failed", { ...failure, errorType: "aborted" }), null);
  assert.equal(parseClientEvent("video_load_failed", { ...failure, fallbackType: undefined }), null);
  const open = {
    entryId: "e1",
    shareId: "8f1c3d9a-1b2c-4d5e-8f90-123456789abc",
    landingVisitId: "af1c3d9a-1b2c-4d5e-8f90-123456789abc",
    sourceChannel: "shared_link",
  };
  assert.deepEqual(parseClientEvent("share_link_open", open), open);
  assert.deepEqual(parseClientEvent("share_link_open", { entryId: "e1" }), { entryId: "e1" });
  assert.equal(parseClientEvent("mp_share", { channel: "email" }), null);
});

test("rows split indexed columns from properties and normalize queries", () => {
  const row = toRow(
    "search_section_impression",
    { query: "  Dim   SUM ", section: "similar", resultCount: 3, mediaType: "video", page: 0 },
    { source: "web" },
  );
  // #508 search_keyword: trimmed only, original spacing and case kept.
  assert.equal(row.query, "Dim   SUM");
  assert.equal(row.section, "similar");
  assert.equal(row.media_type, "video");
  assert.deepEqual(row.properties, { resultCount: 3, page: 0 });
  assert.equal(normalizeQuery("   "), null);
  assert.equal(normalizeQuery("a".repeat(150))?.length, 100);
});

test("bots, devices and referrers", () => {
  assert.equal(isBotUserAgent(null), true);
  assert.equal(isBotUserAgent("Mozilla/5.0 (compatible; Googlebot/2.1)"), true);
  assert.equal(isBotUserAgent("Mozilla/5.0 HeadlessChrome/120"), true);
  assert.equal(isBotUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari"), false);
  // WeChat miniprogram wx.request user agent.
  assert.equal(
    isBotUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.50 miniProgram/wx1234"),
    false,
  );
  assert.equal(deviceFromUserAgent("Mozilla/5.0 (iPhone) Mobile Safari"), "mobile");
  assert.equal(deviceFromUserAgent("Mozilla/5.0 (iPad) Safari"), "tablet");
  assert.equal(deviceFromUserAgent("Mozilla/5.0 (Macintosh) Chrome"), "desktop");
  assert.equal(referrerHost("https://www.google.com/search?q=x", "search.aidimsum.com"), "google.com");
  assert.equal(referrerHost("https://search.aidimsum.com/library", "search.aidimsum.com"), "(internal)");
  assert.equal(referrerHost("not a url"), null);
});

test("ingest batches are bounded and accept the miniprogram source", () => {
  const event = { name: "page_view", props: {} };
  const base = {
    anonymousId: "6f1c3d9a-1b2c-4d5e-8f90-123456789abc",
    sessionId: "7f1c3d9a-1b2c-4d5e-8f90-123456789abc",
  };
  assert.equal(ingestBatchSchema.safeParse({ ...base, events: [event] }).success, true);
  assert.equal(ingestBatchSchema.safeParse({ ...base, source: "miniprogram", events: [event] }).success, true);
  assert.equal(ingestBatchSchema.safeParse({ ...base, source: "app", events: [event] }).success, false);
  assert.equal(ingestBatchSchema.safeParse({ ...base, events: Array(21).fill(event) }).success, false);
  assert.equal(ingestBatchSchema.safeParse({ ...base, anonymousId: "x", events: [event] }).success, false);
});


test("legacy clients remain accepted; partial enhanced groups and invalid IDs are rejected", () => {
  const base = { entryId: "e1", surface: "miniprogram" };
  assert.deepEqual(parseClientEvent("video_play", base), base);
  assert.deepEqual(parseClientEvent("video_load_failed", { ...base, reason: "load_error" }), { ...base, reason: "load_error" });
  assert.deepEqual(parseClientEvent("share_card_open", base), base);
  const uuid = "7f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  assert.equal(parseClientEvent("video_play", { ...base, videoId: "/v.mp4" }), null);
  assert.equal(parseClientEvent("video_load_failed", { ...base, errorType: "timeout" }), null);
  assert.equal(parseClientEvent("share_link_copy", { entryId: "e1", shareId: uuid }), null);
  assert.equal(parseClientEvent("share_link_open", { entryId: "e1", shareId: uuid }), null);
  assert.equal(parseClientEvent("share_card_open", { ...base, shareId: "invalid" }), null);
  assert.deepEqual(parseClientEvent("share_link_open", { entryId: "e1", landingVisitId: uuid, sourceChannel: "shared_link" }), { entryId: "e1", landingVisitId: uuid, sourceChannel: "shared_link" });
});

test("#590 assistant_entry_click records the miniprogram entry", () => {
  assert.deepEqual(parseClientEvent("assistant_entry_click", { source: "tab" }), { source: "tab" });
  const daily = { source: "daily_entry", entryId: "e1" };
  assert.deepEqual(parseClientEvent("assistant_entry_click", daily), daily);
  assert.deepEqual(
    parseClientEvent("assistant_entry_click", { source: "search_result", query: " 冇问题 " }),
    { source: "search_result", query: "冇问题" },
  );
  assert.equal(parseClientEvent("assistant_entry_click", { source: "share" }), null);
  assert.equal(parseClientEvent("assistant_entry_click", {}), null);
  const row = toRow("assistant_entry_click", { source: "daily_entry", entryId: "e1", app: "search-app" }, { source: "miniprogram" });
  assert.equal(row.entry_id, "e1");
  assert.equal(row.source, "miniprogram");
  assert.deepEqual(row.properties, { source: "daily_entry", app: "search-app" });
});

test("#622 assistant interaction events", () => {
  const conversationId = "1f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  const playSessionId = "2f1c3d9a-1b2c-4d5e-8f90-123456789abc";
  const loadAttemptId = "3f1c3d9a-1b2c-4d5e-8f90-123456789abc";

  // 音频：assistant 单独一种格式，不需要义项 / 内容块下标
  const play = {
    surface: "assistant", entryId: "e1", audioId: "/a.m4a", playSessionId, target: "expression",
    position: 0, conversationId, answerBlockType: "word_card", answerBlockIndex: 0,
  };
  assert.deepEqual(parseClientEvent("audio_play", play), play);
  assert.deepEqual(
    parseClientEvent("audio_error", { ...play, loadAttemptId, errorType: "timeout" }),
    { ...play, loadAttemptId, errorType: "timeout" },
  );
  assert.equal(parseClientEvent("audio_play", { ...play, conversationId: undefined }), null);
  assert.equal(parseClientEvent("audio_play", { ...play, audioId: "https://x/a.m4a?sig=1" }), null);
  assert.equal(parseClientEvent("audio_error", play), null);
  // 搜索 / 详情页的旧格式不变：仍然要求 senseIndex
  assert.equal(
    parseClientEvent("audio_play", { entryId: "e1", audioId: "/a.m4a", playSessionId, surface: "search_result", target: "expression" }),
    null,
  );

  // 追问建议
  const suggestion = {
    conversationId, origin: "suggestions", action: "send", text: "再举个例子", position: 1,
    answerBlockType: "suggestions", answerBlockIndex: 2,
  };
  assert.deepEqual(parseClientEvent("assistant_suggestion_click", suggestion), suggestion);
  assert.equal(parseClientEvent("assistant_suggestion_click", { ...suggestion, answerBlockIndex: undefined }), null);
  const welcome = { conversationId, origin: "welcome", action: "fill", text: "饭堂点讲？", position: 0, category: "expression" };
  assert.deepEqual(parseClientEvent("assistant_suggestion_click", welcome), welcome);
  assert.equal(parseClientEvent("assistant_suggestion_click", { ...welcome, answerBlockIndex: 0 }), null);
  assert.equal(parseClientEvent("assistant_suggestion_click", { ...welcome, action: "click" }), null);

  // 词条点击
  const card = { entryId: "e1", position: 2, conversationId, answerBlockType: "example_list", answerBlockIndex: 1 };
  assert.deepEqual(parseClientEvent("assistant_card_click", card), card);
  assert.equal(parseClientEvent("assistant_card_click", { ...card, answerBlockType: "quiz" }), null);
  const row = toRow("assistant_card_click", { ...card, app: "search-app" }, { source: "miniprogram" });
  assert.equal(row.entry_id, "e1");
  assert.deepEqual(row.properties, { position: 2, conversationId, answerBlockType: "example_list", answerBlockIndex: 1, app: "search-app" });

  // 练习作答
  const answer = {
    questionId: 1752, optionIndex: 1, correct: false, questionIndex: 0, questionCount: 3, fromHistory: false,
    conversationId, answerBlockType: "quiz", answerBlockIndex: 0,
  };
  assert.deepEqual(parseClientEvent("assistant_quiz_answer", answer), answer);
  assert.equal(parseClientEvent("assistant_quiz_answer", { ...answer, fromHistory: undefined }), null);
  assert.equal(parseClientEvent("assistant_quiz_answer", { ...answer, answerBlockType: "word_card" }), null);

  // 未采用的事件仍然丢弃
  assert.equal(parseClientEvent("assistant_quiz_complete", { conversationId }), null);
  assert.equal(parseClientEvent("assistant_quiz_action", { conversationId }), null);
});
