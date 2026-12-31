import type { HeadlineFilter } from "@/lib/headline-rating";

export type SortOption = "relevance" | "popular" | "best" | "snow" | "name";

export const PAGE_SIZE = 24;
export interface BrowsePosition {
  count: number;
  anchor?: string;
}

export function readBrowsePosition(saved: unknown, total: number): BrowsePosition {
  const { count, anchor } = (saved ?? {}) as Partial<BrowsePosition>;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count <= PAGE_SIZE) return { count: PAGE_SIZE };
  return {
    count: Math.min(count, Math.max(PAGE_SIZE, total)),
    anchor: typeof anchor === "string" && /^[a-z0-9-]{1,128}$/.test(anchor) ? anchor : undefined,
  };
}

/** Only public browsing choices belong here. Favorites depend on the account. */
export interface BrowseFilters {
  search: string;
  stateFilter: string;
  condFilter: HeadlineFilter;
  hasLiveCams: boolean;
  freshSnow: boolean;
  sort: SortOption;
  searchSort: SortOption;
}

export const DEFAULT_FILTERS: BrowseFilters = {
  search: "",
  stateFilter: "All",
  condFilter: "all",
  hasLiveCams: false,
  freshSnow: false,
  sort: "popular",
  searchSort: "relevance",
};

/** A history entry can outlive a deployment or a change to the catalog. */
export function readBrowseFilters(url: URL, saved: unknown, states: readonly string[]): BrowseFilters {
  const query = url.searchParams.get("q")?.trim();
  if (!saved && !query) return DEFAULT_FILTERS;
  const previous = (saved ?? {}) as Partial<BrowseFilters>;
  const { search, stateFilter, condFilter, sort, searchSort } = previous;
  return {
    search: query ?? (typeof search === "string" ? search : ""),
    stateFilter: stateFilter && states.includes(stateFilter) ? stateFilter : "All",
    condFilter: condFilter && ["goods", "great", "good", "fair", "poor"].includes(condFilter) ? condFilter : "all",
    hasLiveCams: previous.hasLiveCams === true,
    freshSnow: previous.freshSnow === true,
    searchSort: searchSort && ["popular", "best", "snow", "name"].includes(searchSort) ? searchSort : "relevance",
    sort: sort && ["best", "snow", "name"].includes(sort) ? sort : "popular",
  };
}

/**
 * Keep each visit independent. Replacing just the state keeps Next's route
 * information and avoids a navigation (and analytics pageview) per keystroke.
 * Keep a header search link intact until the visitor edits its query.
 */
export function rememberBrowseFilters(history: Pick<History, "state" | "replaceState">, url: URL, filters: BrowseFilters, position?: BrowsePosition) {
  const entry = { ...history.state, peakcamBrowse: filters };
  if (position) entry.peakcamPosition = position;
  else delete entry.peakcamPosition;
  const query = url.searchParams.get("q");
  if (query !== null && query.trim() !== filters.search) {
    url.searchParams.delete("q");
    history.replaceState(entry, "", url);
  } else {
    history.replaceState(entry, "");
  }
}
