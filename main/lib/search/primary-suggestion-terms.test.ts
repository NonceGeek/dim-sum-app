import assert from "node:assert/strict";
import test from "node:test";
import { primarySuggestionTerms } from "./primary-suggestion-terms";

const suggestions = ["唔该", "唔该。", "唔该晒", "唔该先", "唔该借借", "唔该帮手", "唔该你"];

test("selecting any visible tag preserves all original positions", () => {
  const initial = primarySuggestionTerms("唔该", suggestions);
  for (const term of initial) {
    assert.deepEqual(primarySuggestionTerms("唔该", suggestions, term), initial);
  }
});

test("default primary is included and suggestions are deduplicated", () => {
  assert.deepEqual(primarySuggestionTerms("默认词条", ["唔该", "唔该", "唔该晒"]), ["默认词条", "唔该", "唔该晒"]);
  assert.deepEqual(primarySuggestionTerms(undefined, suggestions), suggestions.slice(0, 6));
});

test("a term from a shared URL is appended without shifting the first five tags", () => {
  const initial = primarySuggestionTerms("唔该", suggestions);
  assert.deepEqual(primarySuggestionTerms("唔该", suggestions, "另一个词条"), [...initial.slice(0, 5), "另一个词条"]);
});

test("missing suggestions still retain the default and selected terms", () => {
  assert.deepEqual(primarySuggestionTerms("默认词条", [], "选中词条"), ["默认词条", "选中词条"]);
  assert.deepEqual(primarySuggestionTerms(undefined, []), []);
});
