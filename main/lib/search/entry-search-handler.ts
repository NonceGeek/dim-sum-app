import { NextRequest, NextResponse, after } from "next/server";
import { recordServerEvent } from "@/lib/analytics/server";
import { publicApi } from "@/lib/auth";
import { databaseErrorResponse, isPrismaStatementTimeout, isPrismaTransientDatabaseError } from "@/lib/prisma-errors";
import { getQueryEmbeddingText } from "@/lib/search/query-embedding";
import type { EntrySearchResponse } from "@/lib/search/entry-identity";
import {
  SEARCH_CACHE_HEADERS, SEARCH_NO_STORE_HEADERS,
  type AggregatedSearchRow, type EntrySearchSection, type SemanticPart,
  parseDatasets, parseContentAttribute, parseMediaType, parseCursor,
  buildResponse, fetchPrimarySearchRows, fetchAggregatedSearchRows, fetchSemanticSearchRows,
} from "@/lib/search/entry-search";

type SemanticReason =
  | "embedding_failed"
  | "semantic_failed"
  | "statement_timeout_similar_only"
  | "transient_db_error"
  | "fallback_failed";

export async function handleEntrySearch(req: NextRequest, analytics: { app?: "search-app"; requestId?: string; recordWebSearch?: boolean } = {}) {
  const startedAt = performance.now();
  return publicApi(req, async () => {
    const { searchParams } = new URL(req.url);
    const query = (searchParams.get("q") ?? "").trim();
    const datasets = parseDatasets(searchParams.get("dataset"));
    const suggestionMix = searchParams.get("mixSuggestions") === "true" ? { datasets } : undefined;
    const similarLimit = suggestionMix ? 6 : 3;
    const contentAttribute = parseContentAttribute(
      searchParams.get("contentAttribute"),
    );
    if (contentAttribute === "invalid") {
      return NextResponse.json(
        { error: "Invalid contentAttribute; expected oral or cultural_knowledge" },
        { status: 400 },
      );
    }
    const mediaType = parseMediaType(searchParams.get("mediaType"));
    if (mediaType === "invalid") {
      return NextResponse.json(
        {
          error:
            "Invalid mediaType; expected text, audio, video, image, or model3d",
        },
        { status: 400 },
      );
    }
    const sectionParam = searchParams.get("section");
    const section: EntrySearchSection =
      sectionParam === "primary" || sectionParam === "semantic"
        ? sectionParam
        : "all";
    const semanticPartParam = searchParams.get("semanticPart");
    const semanticPart: SemanticPart =
      semanticPartParam === "similar" || semanticPartParam === "recommended"
        ? semanticPartParam
        : "all";
    const primaryCorpusIdParam = searchParams.get("primaryCorpusId");
    let primaryCorpusId: bigint | null | undefined;
    if (primaryCorpusIdParam === "none") {
      primaryCorpusId = null;
    } else if (primaryCorpusIdParam !== null) {
      if (!/^[1-9]\d*$/.test(primaryCorpusIdParam)) {
        return NextResponse.json(
          { error: "Invalid primaryCorpusId" },
          { status: 400 },
        );
      }
      primaryCorpusId = BigInt(primaryCorpusIdParam);
    }
    const similarOffset = parseCursor(searchParams.get("similarCursor"));
    const recommendedOffset = parseCursor(searchParams.get("recommendedCursor"));
    const logFailure = (stage: string, error: unknown) => {
      console.error(`Entry search ${stage} failed`, {
        requestId: analytics.requestId,
        section,
        semanticPart,
        contentAttribute,
        mediaType,
        primaryCorpusIdProvided: primaryCorpusIdParam !== null,
        requestElapsedMs: Math.round(performance.now() - startedAt),
      }, error);
    };

    if (!query) {
      return NextResponse.json(
        { error: "Missing required query parameter: q" },
        { status: 400 },
      );
    }

    /** Logs one search_request after the response is sent; never delays users. */
    const logSearch = (
      response: EntrySearchResponse | null,
      extra: { semanticReason?: SemanticReason; error?: string } = {},
    ) => {
      if (!analytics.app && analytics.recordWebSearch === false) return;
      const latencyMs = Math.round(performance.now() - startedAt);
      after(() =>
        recordServerEvent("search_request", {
          ...(analytics.app ? { app: analytics.app, requestId: analytics.requestId } : {}),
          query,
          // primary | semantic | all — the API request section, not a result section.
          section,
          mediaType: mediaType ?? undefined,
          contentAttribute: contentAttribute ?? undefined,
          semanticPart,
          latencyMs,
          // Semantic-only requests carry no primary section.
          primaryCount: response && section !== "semantic" ? (response.primary ? 1 : 0) : null,
          similarCount: response?.similar.length ?? null,
          recommendedCount: response?.recommended.length ?? null,
          semanticStatus: response?.sectionStatus.semantic ?? null,
          paged: Boolean(similarOffset || recommendedOffset) || (analytics.app === "search-app" && section !== "all"),
          ...(analytics.app === "search-app" && response?.sectionStatus?.semantic === "error" ? { error: "semantic_failed" } : {}),
          ...extra,
        }),
      );
    };

    const loadEmbedding = async (): Promise<string | null> => {
      try {
        return await getQueryEmbeddingText(query);
      } catch (error) {
        logFailure("embedding; using fallback", error);
        return null;
      }
    };

    const fetchSemantic = async (
      seedCorpusId = primaryCorpusId,
      embeddingRequest?: Promise<string | null>,
    ): Promise<{
      rows: AggregatedSearchRow[];
      status: EntrySearchResponse["sectionStatus"]["semantic"];
      reason?: SemanticReason;
    }> => {
      const filterRows = (rows: AggregatedSearchRow[]) =>
        rows.filter(
          (row) => semanticPart === "all" || row.section === semanticPart,
        );
      const fetchFallback = async () => {
        const fallbackRows = await fetchAggregatedSearchRows({
          query,
          primaryCorpusId: seedCorpusId,
          similarOffset,
          recommendedOffset,
          contentAttribute,
          mediaType,
          suggestionMix,
        });
        return {
          rows: filterRows(
            fallbackRows.filter((row) => row.section !== "primary"),
          ),
          status: "fallback" as const,
          reason: (queryEmbeddingText ? "semantic_failed" : "embedding_failed") as SemanticReason,
        };
      };

      const queryEmbeddingText = await (embeddingRequest ?? loadEmbedding());

      if (queryEmbeddingText) {
        try {
          const rows = await fetchSemanticSearchRows({
            query,
            queryEmbeddingText,
            primaryCorpusId: seedCorpusId,
            similarOffset,
            recommendedOffset,
            semanticPart,
            contentAttribute,
            mediaType,
            suggestionMix,
          });

          return {
            rows: filterRows(rows),
            status: "success",
          };
        } catch (error) {
          logFailure("semantic", error);
          if (isPrismaStatementTimeout(error) && semanticPart === "all") {
            try {
              const similarRows = await fetchSemanticSearchRows({
                query,
                queryEmbeddingText,
                primaryCorpusId: seedCorpusId,
                similarOffset,
                recommendedOffset,
                semanticPart: "similar",
                contentAttribute,
                mediaType,
                suggestionMix,
              });
              return {
                rows: similarRows,
                status: "fallback",
                reason: "statement_timeout_similar_only",
              };
            } catch (similarError) {
              logFailure("similar-only fallback", similarError);
            }
          }
          if (isPrismaTransientDatabaseError(error)) {
            return { rows: [], status: "error", reason: "transient_db_error" };
          }
        }
      }

      try {
        return await fetchFallback();
      } catch (error) {
        logFailure("fallback", error);
        if (isPrismaTransientDatabaseError(error)) {
          return { rows: [], status: "error", reason: "fallback_failed" };
        }
        throw error;
      }
    };

    if (section === "primary") {
      try {
        const primaryRows = await fetchPrimarySearchRows(
          query,
          datasets,
          contentAttribute,
        );
        const response = buildResponse({
          query,
          primaryRows,
          similarOffset,
          similarLimit,
          recommendedOffset,
          semanticStatus: "idle",
        });
        logSearch(response);
        return NextResponse.json(response, { headers: SEARCH_CACHE_HEADERS });
      } catch (error) {
        logSearch(null, { error: "primary_failed" });
        logFailure("primary", error);
        return databaseErrorResponse(error, "Entry primary search failed");
      }
    }

    if (section === "semantic") {
      const semantic = await fetchSemantic();
      const response = buildResponse({
        query,
        semanticRows: semantic.rows,
        similarOffset,
        similarLimit,
        recommendedOffset,
        semanticStatus: semantic.status,
      });
      logSearch(response, { semanticReason: semantic.reason });
      return NextResponse.json(
        response,
        {
          headers:
            semantic.status === "error"
              ? SEARCH_NO_STORE_HEADERS
              : SEARCH_CACHE_HEADERS,
        },
      );
    }

    // Overlap the network request with primary search, but start semantic SQL
    // only once its seed is known. A failed primary must not launch more DB work.
    const embeddingRequest = loadEmbedding();
    let primaryRows: AggregatedSearchRow[];
    try {
      primaryRows = await fetchPrimarySearchRows(query, datasets, contentAttribute);
    } catch (error) {
      logSearch(null, { error: "primary_failed" });
      logFailure("primary", error);
      return databaseErrorResponse(error, "Entry primary search failed");
    }
    const seedCorpusId = primaryRows.find((row) => row.section === "primary")?.id ?? null;
    const semantic = await fetchSemantic(seedCorpusId === null ? null : BigInt(seedCorpusId), embeddingRequest);

    const response = buildResponse({
      query,
      primaryRows,
      semanticRows: semantic.rows,
      similarOffset,
      similarLimit,
      recommendedOffset,
      semanticStatus: semantic.status,
    });
    logSearch(response, { semanticReason: semantic.reason });
    return NextResponse.json(
      response,
      {
        headers:
          semantic.status === "error"
            ? SEARCH_NO_STORE_HEADERS
            : SEARCH_CACHE_HEADERS,
      },
    );
  });
}
