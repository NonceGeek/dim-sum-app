import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { buildSuggestionsSql } from "./suggestions";
import { GET } from "../../app/api/search/suggestions/route";

test("empty suggestions do not query the database and are never cached", async () => {
  for (const query of ["", "?q=%20%20", "?q=&dataset=hidden"]) {
    const response = await GET(new NextRequest(`https://example.com/api/search/suggestions${query}`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { suggestions: [] });
  }
});

test("oversized input is rejected before querying the database", async () => {
  const response = await GET(new NextRequest(`https://example.com/api/search/suggestions?q=${"x".repeat(201)}`));
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("cache-control"), "no-store");
});


test("suggestions retrieve ten distinct public terms within the selected datasets", () => {
  const sql = buildSuggestionsSql("船", ["public"]);
  assert.match(sql.sql, /limit 10/);
  assert.match(sql.sql, /partition by c.data/);
  assert.match(sql.sql, /term_rank = 1/);
  assert.match(sql.sql, /ds.is_public = true/);
  assert.match(sql.sql, /c.category in/);
  assert.ok(sql.values.includes("public"));
  assert.match(buildSuggestionsSql("船", []).sql, /and false/);
});

test("wildcards in suggestions stay literal in both matching and ordering", () => {
  const sql = buildSuggestionsSql("a%_", null);
  assert.ok(sql.values.includes("%a\\%\\_%"));
  assert.ok(sql.values.includes("a\\%\\_%"));
});
