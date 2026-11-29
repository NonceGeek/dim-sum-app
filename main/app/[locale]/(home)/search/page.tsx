/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unused-vars */
"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useEntryPrimarySearchQuery,
  useEntrySemanticSearchQuery,
  useSearchSuggestionsQuery,
  useSearchQuery,
  useSearch,
  type EntrySearchResponse,
  type SearchResult,
} from "@/lib/api/search";
import { toast } from "sonner";
import {
  Search,
  SearchX,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useRouter } from "@/i18n/navigation";
import { useSearchParams } from "next/navigation";
import { EditCorpusDialog } from "@/components/dialogs/edit-corpus-dialog";
import { DictionaryNote } from "@/lib/types";
import { useAllCategories } from "@/lib/api/category";
import { useHotTerms } from "@/lib/api/public";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import SearchResultItem from "../_components/search-result-item";
import CategoryTabs from "../_components/category-tabs";
import { EntrySearchSections } from "../_components/entry-search-sections";
import { SearchHeader } from "@/components/layout/search-header";
import { MinimalFooter } from "../_components/minimal-footer";
import type { EntryMediaType } from "@/lib/search/entry-identity";
import { track } from "@/lib/analytics/client";
import { primarySuggestionTerms } from "@/lib/search/primary-suggestion-terms";

type SearchMediaFilter = EntryMediaType;

const SEARCH_MEDIA_FILTERS = new Set<SearchMediaFilter>([
  "text",
  "audio",
  "video",
  "image",
  "model3d",
]);

// Type guard for dictionary note
function isDictionaryNote(note: SearchResult["note"]): note is DictionaryNote {
  return !Array.isArray(note) && "context" in note;
}

export default function SearchPage() {
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 5;

  const router = useRouter();
  const searchParams = useSearchParams();
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [editingResult, setEditingResult] = useState<SearchResult | null>(null);
  const [selectCategory, setSelectCategory] = useState<string>("全部");
  const [tabsHidden, setTabsHidden] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const t = useTranslations("Search");
  const th = useTranslations("Home");

  // 直接从 URL 读取搜索参数，驱动 useSearchQuery
  const urlKeyword = searchParams.get("q") || "";
  const urlDataset = searchParams.get("dataset") || "";
  const useEntryMode = searchParams.get("mode") === "entry";
  const selectedPrimaryTerm = useEntryMode ? searchParams.get("primary") || "" : "";
  const mediaTypeParam = searchParams.get("mediaType");
  const urlMediaType = SEARCH_MEDIA_FILTERS.has(
    mediaTypeParam as SearchMediaFilter,
  )
    ? (mediaTypeParam as SearchMediaFilter)
    : undefined;
  const datasetName = urlDataset ? urlDataset.split(",").filter(Boolean) : [];
  const categoryParam = JSON.stringify(datasetName.length ? datasetName : ["all"]);
  const [similarCursor, setSimilarCursor] = useState<string | null>(null);
  const [recommendedCursor, setRecommendedCursor] = useState<string | null>(null);
  const [recommendedBaseSimilarCursor, setRecommendedBaseSimilarCursor] =
    useState<string | null>(null);
  const [displaySimilarResult, setDisplaySimilarResult] =
    useState<EntrySearchResponse | undefined>(undefined);
  const [displayRecommendedResult, setDisplayRecommendedResult] =
    useState<EntrySearchResponse | undefined>(undefined);
  // Reset both semantic sections during render when mediaType changes, so no
  // request goes out with the new mediaType and the previous filter's cursors.
  const [cursorMediaType, setCursorMediaType] = useState(urlMediaType);
  if (cursorMediaType !== urlMediaType) {
    setCursorMediaType(urlMediaType);
    setSimilarCursor(null);
    setRecommendedCursor(null);
    setRecommendedBaseSimilarCursor(null);
    setDisplaySimilarResult(undefined);
    setDisplayRecommendedResult(undefined);
  }

  // 用 useQuery 替代 useMutation，同样关键词命中缓存直接返回，无需重新请求
  const { data: results, isPending, error: searchError } = useSearchQuery(
    urlKeyword,
    categoryParam,
    !!urlKeyword && !useEntryMode,
  );
  const {
    data: entryPrimaryResult,
    isPending: entryPrimaryPending,
    isFetching: entryPrimaryFetching,
    error: entryPrimarySearchError,
  } = useEntryPrimarySearchQuery(
    urlKeyword,
    datasetName.length ? datasetName : ["all"],
    !!urlKeyword && useEntryMode,
  );
  const { data: suggestions } = useSearchSuggestionsQuery(urlKeyword, urlDataset, useEntryMode);
  const defaultPrimary = entryPrimaryResult?.primary;
  // Suggestions use raw corpus text; entryName may be a cleaned display title.
  const defaultPrimaryTerm =
    suggestions?.find((item) => item.id === String(defaultPrimary?.corpusId))?.data ??
    defaultPrimary?.entryName ??
    urlKeyword;
  const primaryTerms = useMemo(
    () => primarySuggestionTerms(
      defaultPrimary ? defaultPrimaryTerm : undefined,
      (suggestions ?? []).map((item) => item.data),
      selectedPrimaryTerm,
    ),
    [defaultPrimary, defaultPrimaryTerm, selectedPrimaryTerm, suggestions],
  );
  const activePrimaryTerm = selectedPrimaryTerm || defaultPrimaryTerm;
  const switchingPrimary = !!selectedPrimaryTerm && selectedPrimaryTerm !== defaultPrimaryTerm;
  const {
    data: selectedPrimaryResult,
    isPending: selectedPrimaryPending,
    isFetching: selectedPrimaryFetching,
    error: selectedPrimaryError,
  } = useEntryPrimarySearchQuery(
    selectedPrimaryTerm,
    datasetName.length ? datasetName : ["all"],
    useEntryMode && switchingPrimary,
  );
  const visiblePrimaryResult = switchingPrimary ? selectedPrimaryResult : entryPrimaryResult;
  const visiblePrimaryPending = switchingPrimary ? selectedPrimaryPending : entryPrimaryPending;
  const visiblePrimaryFetching = switchingPrimary ? selectedPrimaryFetching : entryPrimaryFetching;
  const semanticRequestEnabled =
    !!urlKeyword &&
    useEntryMode &&
    (!entryPrimaryPending || Boolean(entryPrimarySearchError));
  const primaryCorpusId = entryPrimaryResult
    ? (entryPrimaryResult.primary?.corpusId ?? null)
    : entryPrimarySearchError
      ? null
      : undefined;
  const {
    data: entrySimilarResult,
    isPending: entrySimilarPending,
    isFetching: entrySimilarFetching,
    error: entrySimilarSearchError,
  } = useEntrySemanticSearchQuery(urlKeyword, {
    primaryCorpusId,
    similarCursor,
    semanticPart: "similar",
    mediaType: urlMediaType,
    mixSuggestions: true,
    datasets: datasetName,
    enabled: semanticRequestEnabled,
  });
  // Recommended runs in parallel with similar. The server excludes the
  // media-filtered similar page at similarCursor, so recommended carries the
  // same mediaType and the similar page that was shown when it was requested.
  const recommendedRequestEnabled = semanticRequestEnabled;
  const {
    data: entryRecommendedResult,
    isPending: entryRecommendedPending,
    isFetching: entryRecommendedFetching,
    error: entryRecommendedSearchError,
  } = useEntrySemanticSearchQuery(urlKeyword, {
    primaryCorpusId,
    similarCursor: recommendedBaseSimilarCursor,
    recommendedCursor,
    semanticPart: "recommended",
    mediaType: urlMediaType,
    mixSuggestions: true,
    datasets: datasetName,
    enabled: recommendedRequestEnabled,
  });
  const isInitialSimilarLoading =
    semanticRequestEnabled &&
    !displaySimilarResult &&
    (entrySimilarPending || entrySimilarFetching);
  const isInitialRecommendedLoading =
    recommendedRequestEnabled &&
    !displayRecommendedResult &&
    !entryRecommendedSearchError &&
    (entryRecommendedPending || entryRecommendedFetching);
  const entryResult = useMemo(() => {
    if (!useEntryMode) return null;
    if (!entryPrimaryResult && !visiblePrimaryResult && !displaySimilarResult && !displayRecommendedResult) {
      return null;
    }

    return {
      query: urlKeyword,
      primary: visiblePrimaryResult?.primary ?? null,
      similar: displaySimilarResult?.similar ?? [],
      recommended: displayRecommendedResult?.recommended ?? [],
      loadingSections: {
        primary: visiblePrimaryPending || visiblePrimaryFetching,
        semantic:
          entrySimilarPending ||
          entrySimilarFetching ||
          (recommendedRequestEnabled &&
            (entryRecommendedPending || entryRecommendedFetching)),
      },
      sectionStatus: {
        primary: visiblePrimaryResult?.sectionStatus?.primary ?? "idle",
        semantic:
          displaySimilarResult?.sectionStatus?.semantic ??
          displayRecommendedResult?.sectionStatus?.semantic ??
          "idle",
      },
      cursors: {
        similarNext: displaySimilarResult?.cursors.similarNext ?? null,
        recommendedNext: displayRecommendedResult?.cursors.recommendedNext ?? null,
      },
    };
  }, [
    displayRecommendedResult,
    displaySimilarResult,
    entryPrimaryFetching,
    entryPrimaryPending,
    entryPrimaryResult,
    visiblePrimaryResult,
    visiblePrimaryPending,
    visiblePrimaryFetching,
    entryRecommendedFetching,
    entryRecommendedPending,
    entrySimilarFetching,
    entrySimilarPending,
    recommendedRequestEnabled,
    urlKeyword,
    useEntryMode,
  ]);
  const searchPending = useEntryMode
    ? entryPrimaryPending ||
      entrySimilarPending ||
      (recommendedRequestEnabled && entryRecommendedPending)
    : isPending;

  // Analytics: one search_submit per executed query, one impression per section page.
  const trackedKeys = useRef(new Set<string>());
  const trackOnce = (key: string, send: () => void) => {
    if (trackedKeys.current.has(key)) return;
    trackedKeys.current.add(key);
    send();
  };
  const sectionStatus = (status?: string) =>
    status === "success" || status === "fallback" || status === "error"
      ? status
      : undefined;

  useEffect(() => {
    if (!urlKeyword) return;
    trackedKeys.current = new Set();
    track("search_submit", {
      query: urlKeyword,
      dataset: urlDataset || undefined,
      mediaType: urlMediaType,
    });
  }, [urlKeyword, urlDataset, useEntryMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!useEntryMode || !visiblePrimaryResult || visiblePrimaryFetching) return;
    trackOnce(`primary|${urlKeyword}|${urlDataset}|${activePrimaryTerm}`, () =>
      track("search_section_impression", {
        query: urlKeyword,
        section: "primary",
        resultCount: visiblePrimaryResult.primary ? 1 : 0,
        status: sectionStatus(visiblePrimaryResult.sectionStatus?.primary),
      }),
    );
  }, [visiblePrimaryResult, visiblePrimaryFetching, activePrimaryTerm]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!useEntryMode || !entrySimilarResult || entrySimilarFetching) return;
    const page = Number(similarCursor ?? 0) || 0;
    trackOnce(`similar|${urlKeyword}|${urlMediaType ?? ""}|${page}`, () =>
      track("search_section_impression", {
        query: urlKeyword,
        section: "similar",
        resultCount: entrySimilarResult.similar.length,
        page,
        status: sectionStatus(entrySimilarResult.sectionStatus?.semantic),
        mediaType: urlMediaType,
      }),
    );
  }, [entrySimilarResult, entrySimilarFetching]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!useEntryMode || !entryRecommendedResult || entryRecommendedFetching) return;
    const page = Number(recommendedCursor ?? 0) || 0;
    trackOnce(`recommended|${urlKeyword}|${urlMediaType ?? ""}|${page}`, () =>
      track("search_section_impression", {
        query: urlKeyword,
        section: "recommended",
        resultCount: entryRecommendedResult.recommended.length,
        page,
        status: sectionStatus(entryRecommendedResult.sectionStatus?.semantic),
        mediaType: urlMediaType,
      }),
    );
  }, [entryRecommendedResult, entryRecommendedFetching]); // eslint-disable-line react-hooks/exhaustive-deps

  // 搜索参数同步到 UI state（用于 SearchHeader 显示）
  const [searchPrompt, setSearchPrompt] = useState(urlKeyword);
  const [selectedDataset, setSelectedDataset] = useState<string[]>(
    datasetName.length ? datasetName : ["all"]
  );

  // URL 变化时同步 UI state 并重置分页
  useEffect(() => {
    if (!urlKeyword) { router.push("/"); return; }
    setSearchPrompt(urlKeyword);
    setSelectedDataset(datasetName.length ? datasetName : ["all"]);
    setCurrentPage(1);
    setSelectCategory("全部");
    setSimilarCursor(null);
    setRecommendedCursor(null);
    setRecommendedBaseSimilarCursor(null);
    setDisplaySimilarResult(undefined);
    setDisplayRecommendedResult(undefined);
  }, [urlKeyword, urlDataset, useEntryMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!useEntryMode || !entrySimilarResult) return;
    setDisplaySimilarResult(entrySimilarResult);
  }, [entrySimilarResult, useEntryMode]);

  useEffect(() => {
    if (!useEntryMode || !entryRecommendedResult) return;
    setDisplayRecommendedResult(entryRecommendedResult);
  }, [entryRecommendedResult, useEntryMode]);

  useEffect(() => {
    if (searchError) toast.error(t("searchFailed"), { description: (searchError as Error).message });
  }, [searchError]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (entryPrimarySearchError) toast.error(t("searchFailed"), { description: (entryPrimarySearchError as Error).message });
  }, [entryPrimarySearchError]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selectedPrimaryError) toast.error(t("searchFailed"), { description: selectedPrimaryError.message });
  }, [selectedPrimaryError]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (entrySimilarSearchError) toast.error(t("searchFailed"), { description: (entrySimilarSearchError as Error).message });
  }, [entrySimilarSearchError]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (entryRecommendedSearchError) toast.error(t("searchFailed"), { description: (entryRecommendedSearchError as Error).message });
  }, [entryRecommendedSearchError]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch available categories
  const { data: categories } = useAllCategories();
  const { data: hotTerms, isLoading: hotTermsLoading } = useHotTerms();
  const globalSearchLabel = th("globalSearch");
  const fiter_not_in = useMemo(() => [
    { id: "all", name: "all", nickname: globalSearchLabel },
    ...(categories || []).filter((cat) => cat.if_in_all_data),
  ], [categories, globalSearchLabel]);
  const primaryDatasetLabel = useMemo(() => {
    if (!datasetName.length || datasetName.includes("all")) return undefined;
    const categoryMap = new Map(
      (categories || []).map((category) => [
        category.name,
        category.nickname || category.name,
      ]),
    );
    return datasetName
      .map((dataset) => categoryMap.get(dataset) || dataset)
      .join(", ");
  }, [categories, urlDataset]); // eslint-disable-line react-hooks/exhaustive-deps

  // Observe category tabs to trigger header shadow only when tabs are hidden behind header
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => setTabsHidden(!entry.isIntersecting),
      { rootMargin: "-64px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [results]);

  const buildDatasetParam = () =>
    fiter_not_in
      .map((cat) => (selectedDataset.includes(cat.name) ? cat.name : null))
      .filter(Boolean)
      .join(",");

  const handleSearch = () => {
    if (!searchPrompt.trim()) return;
    setCurrentPage(1);
    setSelectCategory("全部");
    const params = new URLSearchParams();
    params.set("q", searchPrompt.trim());
    params.set("dataset", buildDatasetParam());
    if (useEntryMode) {
      params.set("mode", "entry");
      if (urlMediaType) params.set("mediaType", urlMediaType);
    }
    router.push(`/search?${params.toString()}`, { scroll: false });
  };

  /** For dropdown selection — receives term directly, avoids stale closure issue */
  const handleSearchWithTerm = (term: string) => {
    setSearchPrompt(term);
    setCurrentPage(1);
    setSelectCategory("全部");
    const params = new URLSearchParams();
    params.set("q", term.trim());
    params.set("dataset", buildDatasetParam());
    if (useEntryMode) {
      params.set("mode", "entry");
      if (urlMediaType) params.set("mediaType", urlMediaType);
    }
    router.push(`/search?${params.toString()}`, { scroll: false });
  };

  // Example search click handler -- navigates to /search
  const handleExampleSearch = (prompt: string) => {
    setSearchPrompt(prompt);
    setCurrentPage(1);
    setSelectCategory("全部");

    const params = new URLSearchParams();
    params.set("q", prompt);
    params.set("dataset", "all");
    if (useEntryMode) {
      params.set("mode", "entry");
      if (urlMediaType) params.set("mediaType", urlMediaType);
    }
    router.push(`/search?${params.toString()}`, { scroll: false });
  };

  const handleMediaTypeChange = (mediaType?: SearchMediaFilter) => {
    if (mediaType !== urlMediaType)
      track("media_filter_change", {
        query: urlKeyword,
        mediaType,
        previous: urlMediaType,
      });
    const params = new URLSearchParams(searchParams.toString());
    if (mediaType) {
      params.set("mediaType", mediaType);
    } else {
      params.delete("mediaType");
    }
    router.replace(`/search?${params.toString()}`, { scroll: false });
  };

  const handlePrimaryTermChange = (term: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (term === defaultPrimaryTerm) params.delete("primary");
    else params.set("primary", term);
    router.push(`/search?${params.toString()}`, { scroll: false });
  };

  // 在渲染层把原始 category name 映射为 nickname，不在 mutation 里 await
  const enrichedResults = useMemo(() => {
    if (!results || !categories) return results;
    const categoryMap = new Map(categories.map((c) => [c.name, c]));
    return results.map((result) => {
      const info = categoryMap.get(result.category);
      return {
        ...result,
        category: info?.nickname || result.category,
        editable_level: info?.editable_level ?? 0,
        category_name: result.category,
      };
    });
  }, [results, categories]);

  const filteredResults = useMemo(() => {
    if (!enrichedResults) return [];
    return enrichedResults.filter(
      (result) =>
        selectCategory === "全部" || result.category === selectCategory,
    );
  }, [enrichedResults, selectCategory]);

  const totalPages = Math.ceil((filteredResults?.length || 0) / itemsPerPage);
  const currentResults =
    filteredResults?.slice(
      (currentPage - 1) * itemsPerPage,
      currentPage * itemsPerPage,
    ) || [];

  // Helper function to generate page numbers with ellipsis
  const getPageNumbers = (): (number | string)[] => {
    const pages: (number | string)[] = [];
    const showPages = 5;

    if (totalPages <= showPages) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }

    pages.push(1);

    let startPage = Math.max(2, currentPage - 1);
    let endPage = Math.min(totalPages - 1, currentPage + 1);

    if (currentPage <= 3) {
      endPage = 4;
    } else if (currentPage >= totalPages - 2) {
      startPage = totalPages - 3;
    }

    if (startPage > 2) {
      pages.push("...");
    }

    for (let i = startPage; i <= endPage; i++) {
      pages.push(i);
    }

    if (endPage < totalPages - 1) {
      pages.push("...");
    }

    pages.push(totalPages);

    return pages;
  };

  return (
    <div className="flex flex-col min-h-screen">
      {/* ── Top spacer that disappears on scroll ─────────────────────── */}
      <div className="h-4" />

      {/* ── Sticky search header ─────────────────────────────────────── */}
      <SearchHeader
        searchPrompt={searchPrompt}
        onSearchPromptChange={setSearchPrompt}
        onSearch={handleSearch}
        onSearchTerm={handleSearchWithTerm}
        isPending={searchPending}
        selectedDataset={selectedDataset}
        onDatasetChange={setSelectedDataset}
        categories={fiter_not_in}
        searchPlaceholder={th("searchPlaceholder")}
        searchButtonLabel={th("searchButton")}
        searchingLabel={t("searching")}
        shadowActive={enrichedResults && enrichedResults.length > 0 ? tabsHidden : undefined}
      />

      {/* ── Main content ─────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col">
        {useEntryMode && primaryTerms.length > 0 && (
          <div className="px-4 pt-2 pb-1 sm:pl-[188px]">
            <div role="group" aria-label={t("primarySuggestions")} className="flex max-w-5xl flex-wrap gap-2">
              {primaryTerms.map((term) => (
                <button
                  key={term}
                  type="button"
                  title={term}
                  aria-pressed={activePrimaryTerm === term}
                  onClick={() => handlePrimaryTermChange(term)}
                  className={cn(
                    "inline-flex h-8 min-w-[3.25rem] max-w-full items-center justify-center rounded-full border px-3 text-sm font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    activePrimaryTerm === term
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <span className="min-w-0 truncate">{term}</span>
                </button>
              ))}
              {switchingPrimary && !primaryTerms.includes(defaultPrimaryTerm) && (
                <button type="button" onClick={() => handlePrimaryTermChange(defaultPrimaryTerm)} className="px-2 text-sm text-muted-foreground hover:text-foreground">
                  {t("resetPrimarySuggestion")}
                </button>
              )}
            </div>
          </div>
        )}
        {/* ── Category tabs ────────────────────────────────────────────── */}
        {enrichedResults && enrichedResults.length > 0 && !useEntryMode && (
          <div ref={tabsRef}>
            <CategoryTabs
              results={enrichedResults}
              selectedCategory={selectCategory}
              onSelect={(cat) => {
                setSelectCategory(cat);
                setCurrentPage(1);
              }}
              selectedDataset={selectedDataset}
            />
          </div>
        )}

        {/* ── Loading skeletons：仅首次加载（无旧结果时）显示 ──────────── */}
        {searchPending && !results && !entryResult && (
          <div className="px-4 py-6">
            {/* Desktop/Tablet: Align with search bar */}
            <div className="hidden sm:flex">
              <div className="shrink-0 w-[172px]">{/* Spacer */}</div>
              <div className="flex-1 max-w-3xl">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="py-5 border-b border-border">
                    <Skeleton className="h-5 w-2/5 mb-2" />
                    <Skeleton className="h-4 w-full mb-1.5" />
                    <Skeleton className="h-4 w-4/5 mb-3" />
                    <div className="flex gap-2">
                      <Skeleton className="h-5 w-16 rounded" />
                      <Skeleton className="h-5 w-14 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Mobile: Full width */}
            <div className="sm:hidden">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="py-5 border-b border-border">
                  <Skeleton className="h-5 w-2/5 mb-2" />
                  <Skeleton className="h-4 w-full mb-1.5" />
                  <Skeleton className="h-4 w-4/5 mb-3" />
                  <div className="flex gap-2">
                    <Skeleton className="h-5 w-16 rounded" />
                    <Skeleton className="h-5 w-14 rounded" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Results：重新搜索时保留旧结果并降低透明度 ────────────────── */}
        {useEntryMode && entryResult && (
          <div
            className={cn(
              "px-4 py-4 transition-opacity duration-200",
            )}
          >
            <div className="hidden sm:flex">
              <div className="shrink-0 w-[172px]">{/* Spacer */}</div>
              <div className="flex-1 max-w-5xl">
                <EntrySearchSections
                  result={entryResult}
                  primaryDatasetLabel={primaryDatasetLabel}
                  isLoadingPrimary={visiblePrimaryPending && !visiblePrimaryResult}
                  isLoadingSimilar={isInitialSimilarLoading}
                  isLoadingRecommended={isInitialRecommendedLoading}
                  isRefreshingSimilar={entrySimilarFetching}
                  isRefreshingRecommended={entryRecommendedFetching}
                  mediaType={urlMediaType}
                  onMediaTypeChange={handleMediaTypeChange}
                  onRefreshSimilar={() =>
                    setSimilarCursor(entryResult.cursors.similarNext)
                  }
                  onRefreshRecommended={() => {
                    setRecommendedBaseSimilarCursor(similarCursor);
                    setRecommendedCursor(entryResult.cursors.recommendedNext);
                  }}
                  setEditingResult={setEditingResult}
                  setUpdateDialogOpen={setUpdateDialogOpen}
                />
              </div>
            </div>
            <div className="sm:hidden">
              <EntrySearchSections
                result={entryResult}
                primaryDatasetLabel={primaryDatasetLabel}
                isLoadingPrimary={visiblePrimaryPending && !visiblePrimaryResult}
                isLoadingSimilar={isInitialSimilarLoading}
                isLoadingRecommended={isInitialRecommendedLoading}
                isRefreshingSimilar={entrySimilarFetching}
                isRefreshingRecommended={entryRecommendedFetching}
                mediaType={urlMediaType}
                onMediaTypeChange={handleMediaTypeChange}
                onRefreshSimilar={() =>
                  setSimilarCursor(entryResult.cursors.similarNext)
                }
                onRefreshRecommended={() => {
                  setRecommendedBaseSimilarCursor(similarCursor);
                  setRecommendedCursor(entryResult.cursors.recommendedNext);
                }}
                setEditingResult={setEditingResult}
                setUpdateDialogOpen={setUpdateDialogOpen}
              />
            </div>
          </div>
        )}

        {enrichedResults && enrichedResults.length > 0 && !useEntryMode && (
          <div
            className={cn(
              "px-4 py-4 transition-opacity duration-200",
              isPending && "opacity-40 pointer-events-none",
            )}
          >
            {/* Desktop/Tablet: Align with search bar */}
            <div className="hidden sm:flex">
              <div className="shrink-0 w-[172px]">{/* Spacer */}</div>
              <div className="flex-1 max-w-3xl">
                {/* Result count */}
                <p className="text-sm text-muted-foreground mb-1">
                  {t("resultCount", { count: filteredResults.length })}
                </p>

                {/* Result items */}
                <AnimatePresence mode="wait">
                  <motion.div
                    key={selectCategory}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.2 }}
                  >
                    {currentResults.map((result, index) => (
                      <motion.div
                        key={result.id}
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.35,
                          delay: index * 0.06,
                          ease: [0.16, 1, 0.3, 1],
                        }}
                      >
                        <SearchResultItem
                          result={result}
                          setEditingResult={setEditingResult}
                          setUpdateDialogOpen={setUpdateDialogOpen}
                          keyword={searchPrompt}
                        />
                      </motion.div>
                    ))}
                  </motion.div>
                </AnimatePresence>

                {/* ── Hot searches ──────────────────────────────────────────── */}
                <div className="mt-10">
                  <p className="text-sm text-muted-foreground mb-3">
                    {th("trending")}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {hotTermsLoading
                      ? [20, 24, 16, 28, 20, 24].map((w, i) => (
                          <Skeleton
                            key={i}
                            className={`h-9 w-${w} rounded-lg`}
                          />
                        ))
                      : (hotTerms ?? [])
                          .filter((term) => term !== searchPrompt)
                          .map((term) => (
                            <button
                              key={term}
                              onClick={() => {
                                if (isPending) return;
                                handleExampleSearch(term);
                              }}
                              className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border text-sm text-foreground hover:bg-accent transition-colors"
                            >
                              <Search className="h-3.5 w-3.5 text-muted-foreground" />
                              {term}
                            </button>
                          ))}
                  </div>
                </div>

                {/* ── Pagination ────────────────────────────────────────────── */}
                {totalPages > 1 && (
                  <div className="flex justify-start items-center gap-1 mt-8">
                    <button
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                      className="size-9 flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>

                    {getPageNumbers().map((page, idx) =>
                      page === "..." ? (
                        <span
                          key={`ellipsis-${idx}`}
                          className="size-9 flex items-center justify-center text-muted-foreground"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </span>
                      ) : (
                        <button
                          key={page}
                          onClick={() => setCurrentPage(page as number)}
                          className={cn(
                            "relative size-9 flex items-center justify-center rounded-md text-sm transition-colors",
                            currentPage === page
                              ? "text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {currentPage === page && (
                            <motion.span
                              layoutId="page-bubble-desktop"
                              className="absolute inset-0 bg-primary rounded-md"
                              transition={{
                                type: "spring",
                                stiffness: 380,
                                damping: 30,
                              }}
                            />
                          )}
                          <span className="relative z-10 font-medium">
                            {page}
                          </span>
                        </button>
                      ),
                    )}

                    <button
                      onClick={() =>
                        setCurrentPage((p) => Math.min(totalPages, p + 1))
                      }
                      disabled={currentPage === totalPages}
                      className="size-9 flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Mobile: Full width */}
            <div className="sm:hidden">
              {/* Result count */}
              <p className="text-sm text-muted-foreground mb-1">
                {t("resultCount", { count: filteredResults.length })}
              </p>

              {/* Result items */}
              <AnimatePresence mode="wait">
                <motion.div
                  key={selectCategory}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2 }}
                >
                  {currentResults.map((result, index) => (
                    <motion.div
                      key={result.id}
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.35,
                        delay: index * 0.06,
                        ease: [0.16, 1, 0.3, 1],
                      }}
                    >
                      <SearchResultItem
                        result={result}
                        setEditingResult={setEditingResult}
                        setUpdateDialogOpen={setUpdateDialogOpen}
                        keyword={searchPrompt}
                      />
                    </motion.div>
                  ))}
                </motion.div>
              </AnimatePresence>

              {/* ── Hot searches ──────────────────────────────────────────── */}
              <div className="mt-10">
                <p className="text-sm text-muted-foreground mb-3">
                  {th("trending")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {hotTermsLoading
                    ? [20, 24, 16, 28, 20, 24].map((w, i) => (
                        <Skeleton key={i} className={`h-9 w-${w} rounded-lg`} />
                      ))
                    : (hotTerms ?? [])
                        .filter((term) => term !== searchPrompt)
                        .map((term) => (
                          <button
                            key={term}
                            onClick={() => {
                              if (isPending) return;
                              handleExampleSearch(term);
                            }}
                            className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border text-sm text-foreground hover:bg-accent transition-colors"
                          >
                            <Search className="h-3.5 w-3.5 text-muted-foreground" />
                            {term}
                          </button>
                        ))}
                </div>
              </div>

              {/* ── Pagination ────────────────────────────────────────────── */}
              {totalPages > 1 && (
                <div className="flex justify-center items-center gap-1 mt-8">
                  <button
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="size-9 flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>

                  {getPageNumbers().map((page, idx) =>
                    page === "..." ? (
                      <span
                        key={`ellipsis-${idx}`}
                        className="size-9 flex items-center justify-center text-muted-foreground"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </span>
                    ) : (
                      <button
                        key={page}
                        onClick={() => setCurrentPage(page as number)}
                        className={cn(
                          "relative size-9 flex items-center justify-center rounded-md text-sm transition-colors",
                          currentPage === page
                            ? "text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {currentPage === page && (
                          <motion.span
                            layoutId="page-bubble-mobile"
                            className="absolute inset-0 bg-primary rounded-md"
                            transition={{
                              type: "spring",
                              stiffness: 380,
                              damping: 30,
                            }}
                          />
                        )}
                        <span className="relative z-10 font-medium">
                          {page}
                        </span>
                      </button>
                    ),
                  )}

                  <button
                    onClick={() =>
                      setCurrentPage((p) => Math.min(totalPages, p + 1))
                    }
                    disabled={currentPage === totalPages}
                    className="size-9 flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── No results ───────────────────────────────────────────────── */}
        {enrichedResults && enrichedResults.length === 0 && !isPending && !useEntryMode && (
          <div className="flex-1 flex flex-col justify-center px-4 pb-32">
            {/* Desktop/Tablet: Align with search bar */}
            <div className="hidden sm:flex">
              <div className="shrink-0 w-[172px]">{/* Spacer */}</div>
              <div className="flex-1 max-w-3xl flex flex-col gap-8">
                <div className="flex items-center gap-3">
                  <SearchX className="h-7 w-7 text-muted-foreground shrink-0" />
                  <div className="space-y-0.5">
                    <h3 className="text-base font-semibold text-foreground">
                      {t("noResultsTitle")}
                    </h3>
                    <p className="text-sm text-muted-foreground">
                      {t("noResultsDesc", { query: searchPrompt })}
                    </p>
                  </div>
                </div>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>• {t("noResultsTip1")}</li>
                  <li>• {t("noResultsTip2")}</li>
                </ul>
                <div>
                  <p className="text-sm text-muted-foreground mb-3">
                    {th("trending")}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {[
                      { title: t("exampleLyrics"), prompt: "落花流水" },
                      { title: t("exampleWords"), prompt: "姐姐" },
                      { title: t("exampleCharacter"), prompt: "行" },
                      { title: t("exampleVideo"), prompt: "歡聚一堂" },
                    ]
                      .filter((e) => e.prompt !== searchPrompt)
                      .map((example) => (
                        <button
                          key={example.prompt}
                          onClick={() => {
                            if (isPending) return;
                            handleExampleSearch(example.prompt);
                          }}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border text-sm text-foreground hover:bg-accent transition-colors"
                        >
                          <Search className="h-3.5 w-3.5 text-muted-foreground" />
                          {example.title}「{example.prompt}」
                        </button>
                      ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Mobile: Full width left-aligned */}
            <div className="sm:hidden flex flex-col gap-8">
              <div className="flex items-center gap-3">
                <SearchX className="h-7 w-7 text-muted-foreground shrink-0" />
                <div className="space-y-0.5">
                  <h3 className="text-base font-semibold text-foreground">
                    {t("noResultsTitle")}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {t("noResultsDesc", { query: searchPrompt })}
                  </p>
                </div>
              </div>
              <ul className="text-sm text-muted-foreground space-y-1">
                <li>• {t("noResultsTip1")}</li>
                <li>• {t("noResultsTip2")}</li>
              </ul>
              <div>
                <p className="text-sm text-muted-foreground mb-3">
                  {th("trending")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {hotTermsLoading
                    ? [20, 24, 16, 28, 20, 24].map((w, i) => (
                        <Skeleton key={i} className={`h-9 w-${w} rounded-lg`} />
                      ))
                    : (hotTerms ?? [])
                        .filter((term) => term !== searchPrompt)
                        .map((term) => (
                          <button
                            key={term}
                            onClick={() => {
                              if (isPending) return;
                              handleExampleSearch(term);
                            }}
                            className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border text-sm text-foreground hover:bg-accent transition-colors"
                          >
                            <Search className="h-3.5 w-3.5 text-muted-foreground" />
                            {term}
                          </button>
                        ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Edit dialog ──────────────────────────────────────────────── */}
        <EditCorpusDialog
          open={updateDialogOpen}
          onOpenChange={setUpdateDialogOpen}
          editingResult={editingResult}
        />
      </div>
      {/* end flex-1 */}

      {/* ── Footer ───────────────────────────────────────────────────── */}
      <MinimalFooter />
    </div>
  );
}
