import { NextRequest, NextResponse } from "next/server";
import { parseDatasets } from "@/lib/search/entry-search";
import { fetchSearchSuggestions } from "@/lib/search/suggestions";
import { parseSearchSuggestions } from "@/lib/search-miniprogram/web-contracts";
import { failure, headers } from "@/lib/search-miniprogram/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const input = parseSearchSuggestions(req.nextUrl.searchParams);
    const suggestions = input.q
      ? await fetchSearchSuggestions(input.q, parseDatasets(input.dataset ?? null))
      : [];
    return NextResponse.json({ schemaVersion: 2, suggestions }, { headers });
  } catch (error) {
    return failure(error);
  }
}
