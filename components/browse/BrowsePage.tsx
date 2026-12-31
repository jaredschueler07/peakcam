"use client";

import { Fragment, useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { STATE_NAMES } from "@/lib/hubs";
import { DEFAULT_FILTERS, PAGE_SIZE, readBrowseFilters, readBrowsePosition, rememberBrowseFilters, type BrowseFilters, type BrowsePosition, type SortOption } from "./browse-history";
import { useHydrated } from "@/lib/use-hydrated";
import { searchResorts } from "@/lib/resort-search";
import { Search, SlidersHorizontal, MapPin, ChevronDown, Snowflake } from "lucide-react";
import { Header } from "@/components/layout/Header";
import { SummitResortCard } from "@/components/browse/SummitResortCard";
import { PowderAlertSignup } from "@/components/alerts/PowderAlertSignup";
import { useFavorites } from "@/lib/useFavorites";
import { Modal } from "@/components/ui/Modal";
import { AuthModal } from "@/components/auth/AuthModal";
import { stageGuestLineup } from "@/components/auth/lineup-gate";
import type { ResortWithData } from "@/lib/types";
import type { RadarFrame } from "@/lib/weather-radar";
import { pickFeatured } from "@/lib/featured-resorts";
import { compareHeadline, headlineBasis, headlineRating, matchesHeadlineFilter, type HeadlineFilter, type HeadlineKind, type HeadlineScoreIndex } from "@/lib/headline-rating";
import type { Quotable } from "@/lib/quotable";
import { isModelEstimate } from "@/lib/snow-source";
import { resortDepthDisplay } from "@/lib/depth-display";
import { useDepthTime } from "@/lib/use-depth-time";
import type { PowderTickerRow } from "@/lib/powder-ticker";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { HeadlineBadge } from "@/components/ui/Badge";
// Curated popularity ranking — order matters, top of list = top of grid. Based
// on brand recognition / skier visits; SA heroes featured for Andes season.
// Shared with the 404 page, so it can't live in this "use client" module.
import { POPULAR_RANK } from "@/lib/popular-resorts";
import { isOffSeason } from "@/lib/map-utils";
import { SNOW_SCORES_UNAVAILABLE_NOTICE, anyRatingFilterLabel, bestSortTitle, goodsFilterActive, goodsFilterDescription, goodsFilterHint, goodsFilterTitle, headlineCaption, ratingFilterTitle } from "@/lib/rating-labels";
import { trackSearch, trackFilter } from "@/lib/posthog";

// MapLibre map — dynamic import, no SSR (requires window)
const MapView = dynamic(() => import("@/components/map/MapView"), {
  ssr: false,
  loading: () => (
    <div className="pc-topo h-full w-full motion-safe:animate-pulse rounded-[18px] border-[1.5px] border-ink flex items-center justify-center">
      <span className="font-mono text-bark text-xs uppercase tracking-[0.14em]">Loading map…</span>
    </div>
  ),
});

// ── Types ────────────────────────────────────────────────────────────────────

interface Props {
  resorts: ResortWithData[];
  /** RainViewer radar frames for the sidebar map's radar loop (best-effort). */
  radarFrames?: RadarFrame[];
  /**
   * Today's light Snow Score per resort id and the dated leaders sentence
   * (app/page.tsx). The scores are the headline verdict of every card and of
   * the sidebar map, and what the "Best right now" strip ranks on. Null when no
   * resort has a usable score: every verdict is then the labelled conditions
   * rating.
   */
  featured?: FeaturedScores | null;
  /** Server-rendered block shown under the "Best right now" strip from md up, and after the second resort card on phones (the homepage's feature showcase). */
  afterFeatured?: React.ReactNode;
  /** The ticker's rows (lib/powder-ticker.ts), computed on the server; the "Pow Day" banner shows the first four. */
  powderRows?: PowderTickerRow[];
  /** Server render timestamp (ISO-8601) so official_depth freshness agrees between SSR and hydration. */
  nowIso?: string;
}

export interface FeaturedScores {
  /** Keyed by resort id; built by lib/headline-scores.ts. Never the raw score rows. */
  scores: HeadlineScoreIndex;
  sentence: Pick<Quotable, "segments">;
}

type StateFilter = string;
// "goods" is a one-tap shortcut for great OR good — the core "which resort has
// the goods right now" job, surfaced as its own prominent chip. The six values
// filter on each resort's headline verdict (its Snow Score, or its conditions
// rating when it has no usable score) and are also the analytics values, so
// they keep their names.
type ConditionFilter = HeadlineFilter;
const BROWSE_SORTS: SortOption[] = ["popular", "best", "snow", "name"];
const SEARCH_SORTS: SortOption[] = ["relevance", ...BROWSE_SORTS];

const SORT_LABEL: Record<SortOption, string> = {
  relevance: "Relevance",
  popular: "Popular",
  best:    "Best",
  snow:    "Snow",
  name:    "Name",
};

/**
 * What a sort puts first, as its button's tooltip, for the two whose label
 * does not say: "Best" reads the page's headline rating, and "Snow" is the
 * base depth, not the Snow Score.
 */
function sortTitle(sort: SortOption, basis: HeadlineKind): string | undefined {
  if (sort === "best") return bestSortTitle(basis);
  if (sort === "snow") return "Deepest base first";
  return undefined;
}

// ── Constants ────────────────────────────────────────────────────────────────

/** Full-country state values (not US/CA abbreviations). */
const SA_STATES = new Set(["Chile", "Argentina"]);

function stateButtonLabel(stateFilter: string): string {
  if (stateFilter === "All") return "All States";
  // Full-country values (Chile, Argentina) — no "CODE — Name" redundancy
  if (SA_STATES.has(stateFilter) || stateFilter.length > 2) return stateFilter;
  const full = STATE_NAMES[stateFilter];
  return full ? `${stateFilter} — ${full}` : stateFilter;
}

// ── Filter chip ──────────────────────────────────────────────────────────────

function FilterChip({
  label,
  active,
  onClick,
  icon,
  title,
  describedBy,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  icon?: React.ReactNode;
  title?: string;
  /** id of an element that says what the chip filters: a `title` is hover-only. */
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      aria-describedby={describedBy}
      className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 min-h-[40px] pointer-coarse:min-h-11 text-[13px] font-semibold border-[1.5px] cursor-pointer select-none transition-colors duration-150 whitespace-nowrap ${
        active
          ? "bg-ink border-ink text-cream-50"
          : "bg-cream-50 border-bark text-ink hover:border-ink hover:bg-cream"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

// ── Mobile filter sheet ──────────────────────────────────────────────────────
// Below md the chip stack wraps to ~5 rows and eats a third of the viewport
// while sticky; on phones everything but state + "The Goods" lives in here.

function FilterSheet({
  open,
  onClose,
  basis,
  condFilter,
  setCondFilter,
  freshSnow,
  setFreshSnow,
  hasLiveCams,
  setHasLiveCams,
  showFavorites,
  setShowFavorites,
  canFavorite,
  sortOptions,
  sort,
  setSort,
}: {
  open: boolean;
  onClose: () => void;
  /** Which rating the page's filters read: the Snow Score, or the conditions rating when no resort is scored. */
  basis: HeadlineKind;
  condFilter: ConditionFilter;
  setCondFilter: (c: ConditionFilter) => void;
  freshSnow: boolean;
  setFreshSnow: (v: boolean) => void;
  hasLiveCams: boolean;
  setHasLiveCams: (v: boolean) => void;
  showFavorites: boolean;
  setShowFavorites: (v: boolean) => void;
  canFavorite: boolean;
  sortOptions: SortOption[];
  sort: SortOption;
  setSort: (s: SortOption) => void;
}) {
  if (!open) return null;

  return (
    <Modal onClose={onClose} label="Filters and sort" className="inset-x-0 bottom-0 top-auto m-0 w-full max-w-none rounded-t-[18px]">
        <div className="bg-cream-50 border-t-[1.5px] border-ink rounded-t-[18px] px-5 pt-3
                        pb-[max(1.5rem,env(safe-area-inset-bottom))] max-h-[85dvh] overflow-y-auto
                        shadow-[0_-6px_20px_-8px_rgba(42,31,20,0.35)]">
          <div className="flex justify-center mb-4">
            <div className="w-10 h-1 bg-bark/40 rounded-full" />
          </div>

          <div className="pc-eyebrow mb-2" style={{ color: "var(--pc-bark)" }}>{headlineCaption(basis)}</div>
          {/* A phone has no hover for the chip's tooltip, so the sheet says it. */}
          <p id="goods-filter-hint" className="text-bark text-xs mb-2">{goodsFilterHint(basis)}</p>
          <div className="flex flex-wrap gap-2 mb-5">
            <FilterChip
              label="The Goods"
              icon={<Snowflake size={14} />}
              active={condFilter === "goods"}
              onClick={() => setCondFilter(condFilter === "goods" ? "all" : "goods")}
              title={goodsFilterTitle(basis)}
              describedBy="goods-filter-hint"
            />
            {(["all", "great", "good", "fair", "poor"] as ConditionFilter[]).map((c) => (
              <FilterChip
                key={c}
                label={c === "all" ? anyRatingFilterLabel(basis) : c.charAt(0).toUpperCase() + c.slice(1)}
                active={condFilter === c}
                onClick={() => setCondFilter(condFilter === c ? "all" : c)}
                title={c === "all" ? undefined : ratingFilterTitle(c, basis)}
              />
            ))}
          </div>

          <div className="pc-eyebrow mb-2" style={{ color: "var(--pc-bark)" }}>Features</div>
          <div className="flex flex-wrap gap-2 mb-5">
            <FilterChip label="Fresh Snow" active={freshSnow} onClick={() => setFreshSnow(!freshSnow)} />
            <FilterChip label="Live Cams" active={hasLiveCams} onClick={() => setHasLiveCams(!hasLiveCams)} />
            {canFavorite && (
              <FilterChip label="My Favorites" active={showFavorites} onClick={() => setShowFavorites(!showFavorites)} />
            )}
          </div>

          <div className="pc-eyebrow mb-2" style={{ color: "var(--pc-bark)" }}>Sort by</div>
          <div className="flex flex-wrap gap-2 mb-6">
            {sortOptions.map((opt) => (
              <FilterChip key={opt} label={SORT_LABEL[opt]} active={sort === opt} onClick={() => setSort(opt)} title={sortTitle(opt, basis)} />
            ))}
          </div>

          <button
            onClick={onClose}
            className="w-full py-3 min-h-11 bg-ink text-cream-50 border-[1.5px] border-ink rounded-full
                       font-bold text-[14px] uppercase tracking-[0.06em] shadow-stamp-sm"
          >
            Done
          </button>
        </div>
    </Modal>
  );
}

function AlertSignupBanner({ resorts }: { resorts: ResortWithData[] }) {
  return (
<div className="pc-on-ink flex flex-wrap items-center justify-between gap-4 px-6 py-5 bg-forest text-cream-50
                        border-[1.5px] border-ink rounded-[18px] shadow-stamp mb-8">
          <div>
            <p className="font-display font-black text-lg leading-tight">
              Never miss a <em className="text-cream italic">storm day</em>.
            </p>
            <p className="text-cream-50/80 text-sm mt-1">Free email alerts when fresh snow meets your threshold — no account required.</p>
          </div>
          <PowderAlertSignup resorts={resorts} />
        </div>
  );
}

// ── TODAY'S TOP CONDITIONS — editorial strip ─────────────────────────────────

// Exported for tests/rating-badges.test.ts, which renders its three caption branches.
export function FeaturedRow({
  resorts,
  scores,
  nowIso,
}: {
  resorts: ResortWithData[];
  scores?: FeaturedScores | null;
  nowIso?: string;
}) {
  const { serverNow, depthNow } = useDepthTime(nowIso);
  const byScore = headlineBasis(scores?.scores) === "score";
  // Candidates and order live in lib/featured-resorts.ts (in season, at least
  // two active resort cams, the score did not count a mountain that is not
  // open; ranked on today's Snow Score when there is one).
  const featured = useMemo(
    () => pickFeatured(resorts, byScore ? scores?.scores : null, serverNow),
    [resorts, scores, byScore, serverNow],
  );

  if (featured.length === 0) return null;

  return (
    <div className="mb-10">
      <div className="pc-eyebrow mb-1" style={{ color: "var(--pc-bark)" }}>
        Today&apos;s Top
      </div>
      <h2 className="font-display font-black text-4xl md:text-5xl text-ink mb-1 leading-[0.95] tracking-[-0.02em]">
        Best <em className="text-alpen not-italic font-bold italic">right now</em>.
      </h2>
      {byScore && scores ? (
        <p className="text-bark text-sm mb-5" data-testid="featured-score-sentence">
          {scores.sentence.segments.map((segment, index) =>
            segment.href ? (
              <Link key={index} href={segment.href} prefetch={false} className="font-bold text-ink underline decoration-alpen/60 decoration-2 underline-offset-[3px] hover:decoration-alpen">
                {segment.text}
              </Link>
            ) : (
              <span key={index}>{segment.text}</span>
            ),
          )}{" "}
          <Link href="/methodology#score" className="underline underline-offset-2 hover:text-ink">
            How the score works
          </Link>
          .
        </p>
      ) : (
        <p className="text-bark text-sm mb-5">Ranked by conditions rating and recent snowfall.</p>
      )}
      <div className="flex gap-4 overflow-x-auto pb-4 -mx-2 px-2 scrollbar-hide">
        {featured.map((resort) => {
          const snow = resort.snow_report;
          const depth = resortDepthDisplay(snow, depthNow);
          // The card's one verdict: its Snow Score, or its conditions rating
          // when it has no usable score (lib/headline-rating.ts).
          const headline = headlineRating(resort, scores?.scores[resort.id]);
          // Hidden when unknown, like the resort cards (audit #16).
          const hasRuns = snow?.trails_open != null && snow?.trails_total != null;
          return (
            <Link
              key={resort.id}
              href={`/resorts/${resort.slug}`}
              className="group relative flex-shrink-0 w-72 bg-cream-50 border-[1.5px] border-ink rounded-[18px] overflow-hidden
                         shadow-stamp hover:shadow-stamp-hover hover:-translate-x-[1px] hover:-translate-y-[1px]
                         transition-[transform,box-shadow] duration-150"
            >
              <div className="p-5">
                <div className="flex items-start justify-between gap-2 mb-4">
                  <div className="min-w-0">
                    <div className="inline-flex items-center gap-2 font-mono font-bold text-[10.5px] text-bark uppercase tracking-[0.14em] mb-1.5">
                      <span className="px-2 py-0.5 bg-ink text-cream-50 rounded-full">{resort.state}</span>
                    </div>
                    <h3 className="font-display font-black text-[20px] leading-[1.05] tracking-[-0.01em] text-ink [overflow-wrap:anywhere]">
                      {resort.name}
                    </h3>
                    <p className="text-bark text-xs mt-1">{resort.region}</p>
                  </div>
                  {/* The badge's caption says which system the word belongs to:
                      the Snow Score when this resort is scored, else the
                      conditions rating. The strip is in season by its gate, so
                      the conditions rating goes in as the secondary fact. */}
                  {headline && <HeadlineBadge headline={headline} conditionsRating={resort.cond_rating} />}
                </div>

                {snow && (
                  <div className={`grid ${hasRuns ? "grid-cols-3" : "grid-cols-2"} gap-2 pt-3 border-t-[1.5px] border-dashed border-bark/60`}>
                    <div className="text-center">
                      <div className={`font-display font-black text-ink ${depth.formatted.includes("–") ? "text-xl" : "text-2xl"} leading-none tabular-nums whitespace-nowrap`}>
                        {depth.formatted}
                      </div>
                      <div title={depth.title} className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>
                        {depth.label}
                        {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
                      </div>
                    </div>
                    <div className="text-center">
                      <div className="font-display font-black text-alpen text-2xl leading-none tabular-nums">
                        {snow.new_snow_24h != null ? `${snow.new_snow_24h}″` : "\u2014"}
                      </div>
                      <div className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>24h</div>
                    </div>
                    {hasRuns && (
                      <div className="text-center">
                        <div className="font-display font-black text-ink text-2xl leading-none tabular-nums">
                          {`${snow.trails_open}/${snow.trails_total}`}
                        </div>
                        <div className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>Runs</div>
                      </div>
                    )}
                  </div>
                )}
                {isModelEstimate(snow?.source) && <p className="mt-2 text-right"><ModelBadge /></p>}
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

// ── Powder Alert banner ──────────────────────────────────────────────────────

// The rows come from the server (lib/powder-ticker.ts), the same list as the
// ticker: 8″ or more in the latest report, resorts whose dates say they are not
// operating left out, weather-model numbers marked "est.".
function PowderAlert({ rows }: { rows: PowderTickerRow[] }) {
  const alerts = rows.slice(0, 4);

  if (alerts.length === 0) return null;

  return (
    /* pc-on-ink: alpen-dk fill (cream text is 5.6:1 on it, 3.6:1 on bright
       alpen) — the default ember focus ring is 1.2:1 against it, so links
       inside get the cream ring (5.6:1) instead. */
    <div className="pc-on-ink flex items-center gap-3 px-5 py-3 bg-alpen-dk text-cream-50 border-[1.5px] border-ink rounded-full shadow-stamp mb-8">
      <span className="relative flex h-3 w-3 shrink-0">
        <span className="motion-safe:animate-ping absolute inline-flex h-full w-full rounded-full bg-cream-50 opacity-75" />
        <span className="relative inline-flex rounded-full h-3 w-3 bg-cream-50" />
      </span>
      <div className="flex items-center gap-3 flex-wrap">
        <span className="font-mono font-bold text-[11px] uppercase tracking-[0.16em]">Pow Day</span>
        {alerts.map((r) => (
          <Link
            key={r.slug}
            href={`/resorts/${r.slug}`}
            className="text-cream-50 text-sm font-semibold hover:underline decoration-2 underline-offset-2"
          >
            {r.name}{" "}
            <span className="font-mono font-bold tabular-nums">+{r.snow24h}″</span>
            {r.modelEstimate && <>{" "}<ModelBadge short tone="cream" /></>}
          </Link>
        ))}
      </div>
    </div>
  );
}

// ── Southern Hemisphere season callout ───────────────────────────────────────
// Uses the same FilterChip setState pattern — no new filter system.
// Visible only when Chile/Argentina resorts exist in the dataset.

function SouthernSeasonBanner({
  saCount,
  offSeason,
  stateFilter,
  onFilterChile,
  onFilterArgentina,
}: {
  saCount: number;
  offSeason: boolean;
  stateFilter: string;
  onFilterChile: () => void;
  onFilterArgentina: () => void;
}) {
  if (saCount === 0 || offSeason) return null;

  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-4 mb-8
                    bg-cream-50 border-[1.5px] border-ink rounded-[18px] shadow-stamp-sm">
      <div className="min-w-0">
        <div className="font-mono font-bold text-[10.5px] text-bark uppercase tracking-[0.14em] mb-1">
          Southern Hemisphere · in season now
        </div>
        <p className="text-ink text-sm font-medium">
          Chile &amp; Argentina are live — {saCount} Andes resorts with cams and snow reports.
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <FilterChip label="Chile" active={stateFilter === "Chile"} onClick={onFilterChile} />
        <FilterChip label="Argentina" active={stateFilter === "Argentina"} onClick={onFilterArgentina} />
      </div>
    </div>
  );
}

// ── Main BrowsePage ──────────────────────────────────────────────────────────

function listKey(f: BrowseFilters, favoritesOnly: boolean) {
  return JSON.stringify([f.search, f.stateFilter, f.condFilter, f.hasLiveCams, f.freshSnow, favoritesOnly, f.search.trim() ? f.searchSort : f.sort]);
}

function saveBrowseEntry(filters: BrowseFilters, position?: BrowsePosition) {
  try {
    rememberBrowseFilters(window.history, new URL(window.location.href), filters, position);
  } catch {
    // A browser history write limit must leave filtering functional.
  }
}

export function BrowsePage({ resorts, radarFrames = [], featured = null, afterFeatured = null, powderRows = [], nowIso }: Props) {
  const { serverNow, depthNow } = useDepthTime(nowIso);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const { search, stateFilter, condFilter, hasLiveCams, freshSnow, sort: browseSort, searchSort } = filters;
  const query = search.trim();
  const searchResults = useRef<HTMLHeadingElement>(null);
  const conditionsRef = useRef<HTMLDivElement>(null);

  // A query can start on a deep link or many cards down the page. Bring
  // the matches below the sticky filters without stealing focus while typing.
  const showResults = useCallback(() => {
    conditionsRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);
  useEffect(() => {
    if (query) showResults();
  }, [query, showResults]);
  const [southOffSeason] = useState(() => isOffSeason(-33, serverNow));

  const searchPending = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const firstRestore = useRef(true);
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const hydrated = useHydrated();
  const filterKey = listKey(filters, showFavoritesOnly);
  const [pagination, setPagination] = useState<BrowsePosition & { key: string }>({ key: filterKey, count: PAGE_SIZE });
  const sortOptions = query ? SEARCH_SORTS : BROWSE_SORTS;
  const sort = query ? searchSort : browseSort;
  const setSort = (value: SortOption) => updateFilters(query ? { searchSort: value } : { sort: value });
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [showStates, setShowStates] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authResortName, setAuthResortName] = useState<string | null>(null);
  const [authIntentNote, setAuthIntentNote] = useState<string | null>(null);
  const [authIntentWarning, setAuthIntentWarning] = useState<string | null>(null);
  const [showFilterSheet, setShowFilterSheet] = useState(false);

  // Badge on the mobile "Filters" trigger — non-default choices hidden in the sheet
  const activeFilterCount =
    (condFilter !== "all" && condFilter !== "goods" ? 1 : 0) +
    (freshSnow ? 1 : 0) +
    (hasLiveCams ? 1 : 0) +
    (showFavoritesOnly ? 1 : 0) +
    (sort !== sortOptions[0] ? 1 : 0);
  const { user, isFavorite, toggle: toggleFav } = useFavorites();

  // One verdict per resort for its card, the rating filters and the Best sort
  // (lib/headline-rating.ts): the Snow Score, or the conditions rating for a
  // resort with no usable score. `basis` is what the filters and their copy
  // name: the Snow Score once any resort has one.
  const scores = featured?.scores ?? null;
  const basis = headlineBasis(scores);
  const headlines = useMemo(() => new Map(resorts.map((r) => [r.id, headlineRating(r, scores?.[r.id])])), [resorts, scores]);

  // SA full-country labels first, then US/CA abbreviations alphabetically
  const availableStates = useMemo(() => {
    const states = [...new Set(resorts.map((r) => r.state))];
    return states.sort((a, b) => {
      const aSa = SA_STATES.has(a) ? 0 : 1;
      const bSa = SA_STATES.has(b) ? 0 : 1;
      if (aSa !== bSa) return aSa - bSa;
      return a.localeCompare(b);
    });
  }, [resorts]);

  // The server-rendered field is usable before the scripts arrive. Read an
  // early edit before a controlled render can replace it. Later Back/Forward
  // visits must take their own entry instead of the departing field's value.
  useLayoutEffect(() => {
    function restore() {
      const url = new URL(window.location.href);
      if (url.pathname !== "/") return;
      const saved = window.history.state?.peakcamBrowse;
      const restored = readBrowseFilters(url, saved, availableStates);
      const typed = firstRestore.current && searchInputRef.current?.value;
      firstRestore.current = false;
      if (typed && typed !== restored.search) {
        const next = { ...restored, search: typed, searchSort: "relevance" as const };
        searchPending.current = Boolean(typed.trim());
        setFilters(next);
        saveBrowseEntry(next);
        return;
      }
      searchPending.current = !saved && Boolean(restored.search);
      const position = readBrowsePosition(saved && window.history.state?.peakcamPosition, resorts.length);
      setPagination({ ...position, key: listKey(restored, false) });
      setFilters(restored);
      if (!saved && restored.search) searchInputRef.current?.focus({ preventScroll: true });
      if (!position.anchor && (saved || restored.search || url.hash === "#conditions")) showResults();
    }
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [availableStates, resorts.length, showResults]);

  // Let Next restore the route and the expanded grid mount before returning
  // to the actual link. Card heights and column counts vary across screens.
  useEffect(() => {
    if (!pagination.anchor || pagination.key !== filterKey) return;
    const frame = requestAnimationFrame(() => {
      const link = document.querySelector<HTMLAnchorElement>(`[data-resort-slug="${pagination.anchor}"] a[href="/resorts/${pagination.anchor}"]`);
      if (!link) return showResults();
      link.focus({ preventScroll: true });
      link.scrollIntoView({ behavior: "instant", block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [pagination, filterKey, showResults]);

  // Record edits synchronously so an immediate link click cannot outrun them.
  function updateFilters(changes: Partial<BrowseFilters>) {
    const next = { ...filters, ...changes };
    if (changes.search !== undefined) searchPending.current = Boolean(changes.search.trim());
    setPagination({ key: listKey(next, showFavoritesOnly), count: PAGE_SIZE });
    setFilters(next);
    saveBrowseEntry(next);
  }

  const saCount = useMemo(
    () => resorts.filter((r) => SA_STATES.has(r.state)).length,
    [resorts],
  );

  const matches = useMemo(() => query ? searchResorts(resorts, query) : resorts, [resorts, query]);

  const filtered = useMemo(() => {
    let list = matches;

    if (stateFilter !== "All") list = list.filter((r) => r.state === stateFilter);
    // "The Goods" and the four tier chips read the verdict's word, whichever
    // system supplied it. Literal: a pre-season resort with a Good score stays
    // in, under its caption.
    if (condFilter !== "all") list = list.filter((r) => matchesHeadlineFilter(headlines.get(r.id), condFilter));
    if (hasLiveCams) list = list.filter((r) => r.cams.some((c) => c.is_active));
    if (freshSnow) list = list.filter((r) => (r.snow_report?.new_snow_24h ?? 0) >= 8);
    if (showFavoritesOnly) list = list.filter((r) => isFavorite(r.id));

    // "Best": the headline verdict (tier, then a scored resort by its number,
    // no verdict last), then 24h fresh snow desc so powder rises among equals,
    // then name. With no scores this is the conditions-rating order it was.
    const byBest = (a: ResortWithData, b: ResortWithData) =>
      compareHeadline(headlines.get(a.id), headlines.get(b.id)) ||
      (b.snow_report?.new_snow_24h ?? -1) - (a.snow_report?.new_snow_24h ?? -1) ||
      a.name.localeCompare(b.name);

    if (sort === "popular") {
      // Curated list first (in configured order), then the rest by "best".
      list = [...list].sort((a, b) => {
        const aPop = POPULAR_RANK[a.slug];
        const bPop = POPULAR_RANK[b.slug];
        if (aPop != null && bPop != null) return aPop - bPop;
        if (aPop != null) return -1;
        if (bPop != null) return 1;
        return byBest(a, b);
      });
    } else if (sort === "best") {
      list = [...list].sort(byBest);
    } else if (sort === "snow") {
      const inches = new Map(list.map(r => [r.id, resortDepthDisplay(r.snow_report, depthNow).value ?? -1]));
      list = [...list].sort((a, b) => inches.get(b.id)! - inches.get(a.id)!);
    } else if (sort === "name") {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    }

    return list;
  }, [matches, stateFilter, condFilter, hasLiveCams, freshSnow, showFavoritesOnly, isFavorite, sort, headlines, depthNow]);

  function handleClearSearch() {
    updateFilters({ search: "", searchSort: "relevance" });
    searchInputRef.current?.focus({ preventScroll: true });
  }

  // Progressive disclosure: render one group of cards at a time.
  // Full-list SEO is preserved by the server-rendered ItemList JSON-LD in
  // app/page.tsx and per-resort SSG pages; the grid is a browsing surface.
  const visibleCount = pagination.key === filterKey ? pagination.count : PAGE_SIZE;
  function showMore() {
    const count = Math.min(visibleCount + PAGE_SIZE, filtered.length);
    setPagination({ key: filterKey, count });
    if (!showFavoritesOnly) saveBrowseEntry(filters, { count });
  }
  const visibleResorts = useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount],
  );

  // Debounce real searches without counting a restored search again.
  useEffect(() => {
    if (!search.trim() || !searchPending.current) return;
    const timer = setTimeout(() => {
      searchPending.current = false;
      trackSearch(search.trim(), filtered.length);
    }, 1000);
    return () => clearTimeout(timer);
  }, [search, filtered.length]);

  // Track edits here so restoring an entry doesn't double-count filter taps.
  function setStateFilter(stateFilter: StateFilter) {
    updateFilters({ stateFilter });
    if (stateFilter !== "All") trackFilter("state", stateFilter);
  }

  function setCondFilter(condFilter: ConditionFilter) {
    updateFilters({ condFilter });
    if (condFilter !== "all") trackFilter("condition", condFilter);
  }

  function setFreshSnow(freshSnow: boolean) {
    updateFilters({ freshSnow });
    if (freshSnow) trackFilter("fresh_snow", "true");
  }

  function setHasLiveCams(hasLiveCams: boolean) {
    updateFilters({ hasLiveCams });
    if (hasLiveCams) trackFilter("live_cams", "true");
  }

  return (
    <div id="conditions" ref={conditionsRef} className="min-h-screen pc-paper">
      {/* Single Header for the home page: sticky on mobile (the hero has no nav
          below md), unwrapped on desktop where the Header is sticky by itself. */}
      <div className="sticky top-0 z-50 md:contents"><Header showSearch={false} /></div>

      {/* ── Sticky paper search + filter bar ─────────────────── */}
      <div id="main-content" tabIndex={-1} className="sticky top-[64px] scroll-mt-[64px] z-30 border-b-[1.5px] border-ink bg-cream/95 backdrop-blur-md">
        <div className="max-w-screen-2xl mx-auto px-4 py-3 md:py-5 md:px-8">
          {/* Top row: search input (pc-input style) */}
          <div className="flex items-center gap-4 mb-2 md:mb-4">
            {/* The page's only search (the Header is mounted without its own):
                a search landmark and a real name, since a placeholder is not a
                label. type="text" on purpose: type="search" adds a second,
                native clear button beside the one below. */}
            <div className="flex-1 relative" role="search">
              <Search
                className="absolute left-5 top-1/2 -translate-y-1/2 text-bark pointer-events-none"
                size={18}
              />
              <input
                ref={searchInputRef}
                id="resort-search"
                name="q"
                type="text"
                aria-label="Search resorts"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                value={search}
                onChange={event => {
                  const value = event.target.value;
                  updateFilters({ search: value, searchSort: value.trim() ? searchSort : "relevance" });
                  setShowStates(false);
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || !query) return;
                  if (event.key === "Escape") handleClearSearch();
                  if (event.key === "Enter") {
                    event.preventDefault();
                    searchResults.current?.focus({ preventScroll: true });
                    showResults();
                  }
                }}
                placeholder={`Search ${resorts.length} resorts…`}
                className="w-full pl-12 pr-10 pointer-coarse:pr-14 py-3 bg-snow text-ink placeholder:text-bark
                           border-[1.5px] border-ink rounded-full shadow-stamp
                           focus:shadow-[4px_4px_0_#a93f20] focus:border-alpen-dk
                           transition-shadow duration-100 font-medium"
              />
              {search && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center p-2 pointer-coarse:p-3 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-bark hover:text-ink transition-colors"
                  aria-label="Clear search"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {/* What "The Goods" means, for both chips below: referenced by
              aria-describedby, so it is announced with the chip and never read
              in browse order. */}
          <p id="goods-filter-desc" hidden>{goodsFilterDescription(basis)}</p>

          {/* Mobile: single compact row — state, The Goods, everything else in the sheet */}
          <div className="flex md:hidden items-center gap-2">
            <button
              onClick={() => setShowStates(v => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 min-h-[44px] text-[13px] font-semibold border-[1.5px] cursor-pointer select-none transition-colors duration-150 whitespace-nowrap min-w-0 ${
                stateFilter !== "All"
                  ? "bg-ink border-ink text-cream-50"
                  : "bg-cream-50 border-bark text-ink"
              }`}
            >
              <MapPin size={14} className="shrink-0" />
              <span className="truncate">{stateFilter === "All" ? "All States" : stateFilter}</span>
              <ChevronDown size={14} className={`shrink-0 transition-transform ${showStates ? "rotate-180" : ""}`} />
            </button>
            <FilterChip
              label="The Goods"
              icon={<Snowflake size={14} />}
              active={condFilter === "goods"}
              onClick={() => setCondFilter(condFilter === "goods" ? "all" : "goods")}
              title={goodsFilterTitle(basis)}
              describedBy="goods-filter-desc"
            />
            <button
              onClick={event => { event.currentTarget.focus(); setShowFilterSheet(true); }}
              className={`ml-auto inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 min-h-[44px] text-[13px] font-semibold border-[1.5px] cursor-pointer select-none transition-colors duration-150 whitespace-nowrap ${
                activeFilterCount > 0
                  ? "bg-ink border-ink text-cream-50"
                  : "bg-cream-50 border-bark text-ink"
              }`}
            >
              <SlidersHorizontal size={14} />
              Filters
              {activeFilterCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full bg-alpen-dk text-cream-50 font-mono text-[11px] font-bold">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>

          {/* Filter chips row (md+) */}
          <div className="hidden md:flex items-center gap-2 flex-wrap">
            {/* State dropdown */}
            <button
              onClick={() => setShowStates(v => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 min-h-[40px] pointer-coarse:min-h-11 text-[13px] font-semibold border-[1.5px] cursor-pointer select-none transition-colors duration-150 whitespace-nowrap ${
                stateFilter !== "All"
                  ? "bg-ink border-ink text-cream-50"
                  : "bg-cream-50 border-bark text-ink hover:border-ink hover:bg-cream"
              }`}
            >
              <MapPin size={14} />
              {stateButtonLabel(stateFilter)}
              <ChevronDown size={14} className={`transition-transform ${showStates ? "rotate-180" : ""}`} />
            </button>

            <span className="w-px h-5 bg-bark/40 mx-1 hidden sm:block" />

            {/* Feature filters */}
            <FilterChip label="Fresh Snow" active={freshSnow} onClick={() => setFreshSnow(!freshSnow)} />
            <FilterChip label="Live Cams" active={hasLiveCams} onClick={() => setHasLiveCams(!hasLiveCams)} />
            {user && (
              <FilterChip label="My Favorites" active={showFavoritesOnly} onClick={() => setShowFavoritesOnly((v) => !v)} />
            )}

            <span className="w-px h-5 bg-bark/40 mx-1 hidden sm:block" />

            {/* Rating filters — "The Goods" (great+good) is the headline
                one-tap shortcut for the core user job, then the granular
                rating chips. They filter on each resort's headline verdict,
                the same rating its card shows, and the row names it: "Snow
                Score", or "Conditions" when no resort is scored. */}
            <span className="inline-flex items-center gap-2">
              <span className="pc-eyebrow" style={{ fontSize: 10 }} data-testid="rating-filter-basis">{headlineCaption(basis)}</span>
              <FilterChip
                label="The Goods"
                icon={<Snowflake size={14} />}
                active={condFilter === "goods"}
                onClick={() => setCondFilter(condFilter === "goods" ? "all" : "goods")}
                title={goodsFilterTitle(basis)}
                describedBy="goods-filter-desc"
              />
            </span>
            {(["all", "great", "good", "fair", "poor"] as ConditionFilter[]).map((c) => (
              <FilterChip
                key={c}
                label={c === "all" ? anyRatingFilterLabel(basis) : c.charAt(0).toUpperCase() + c.slice(1)}
                active={condFilter === c}
                onClick={() => setCondFilter(condFilter === c ? "all" : c)}
                title={c === "all" ? undefined : ratingFilterTitle(c, basis)}
              />
            ))}

            {/* Sort + Map toggle */}
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {/* lg: matches the map wrapper's `hidden lg:block` — the toggle
                  is only shown when the map can actually appear, so there's no
                  dead tap on 768–1023px tablets. */}
              <button
                onClick={() => setShowMap((v) => !v)}
                className="hidden lg:flex items-center gap-2 text-ink text-[13px] font-semibold
                           bg-cream-50 border-[1.5px] border-ink rounded-full px-3.5 py-2 pointer-coarse:min-h-11 shadow-stamp-sm
                           hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px]
                           transition-[transform,box-shadow] duration-100 mr-2"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8}
                    d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 13l4.553 2.276A1 1 0 0021 21.382V10.618a1 1 0 00-1.447-.894L15 12m0 8V12m0 0L9 7" />
                </svg>
                {showMap ? "Hide map" : "Show map"}
              </button>
              <SlidersHorizontal size={14} className="text-bark" />
              <span className="font-mono text-[11px] text-bark uppercase tracking-[0.14em] hidden sm:block">Sort:</span>
              {sortOptions.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={sort === opt}
                  onClick={() => setSort(opt)}
                  className={`text-[12px] font-semibold px-3 py-1 pointer-coarse:min-h-11 pointer-coarse:px-4 rounded-full border-[1.5px] transition-colors duration-150 ${
                    sort === opt
                      ? "bg-ink border-ink text-cream-50"
                      : "border-bark text-ink hover:border-ink hover:bg-cream-50"
                  }`}
                  title={sortTitle(opt, basis)}
                >
                  {SORT_LABEL[opt]}
                </button>
              ))}
            </div>
          </div>
          {showStates && (
            <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t-[1.5px] border-dashed border-bark">
              <FilterChip label="All" active={stateFilter === "All"} onClick={() => { setStateFilter("All"); setShowStates(false); }} />
              {availableStates.map((s) => (
                <FilterChip
                  key={s}
                  label={s}
                  active={stateFilter === s}
                  onClick={() => { setStateFilter(stateFilter === s ? "All" : s); setShowStates(false); }}
                  title={STATE_NAMES[s] ?? s}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Body ──────────────────────────────────────────────── */}
      <div className="max-w-screen-2xl mx-auto flex flex-col px-4 py-5 md:py-8 md:px-8">
        {/* No resort has a usable Snow Score (the index was unreadable or
            empty): every chip, filter and sort above and below is on the
            labelled conditions rating, and this line, right under the filter
            bar at every width, says why. */}
        {basis === "conditions" && resorts.length > 0 && (
          <p className="order-first mb-5 text-sm text-bark" data-testid="snow-scores-unavailable">{SNOW_SCORES_UNAVAILABLE_NOTICE}</p>
        )}
        {!query && <div className="order-last mt-8 md:order-first md:mt-0">
          <SouthernSeasonBanner
            saCount={saCount}
            offSeason={southOffSeason}
            stateFilter={stateFilter}
            onFilterChile={() => {
              setStateFilter(stateFilter === "Chile" ? "All" : "Chile");
              setShowStates(false);
            }}
            onFilterArgentina={() => {
              setStateFilter(stateFilter === "Argentina" ? "All" : "Argentina");
              setShowStates(false);
            }}
          />
          <FeaturedRow resorts={resorts} scores={featured} nowIso={nowIso} />
          {/* This block sits under the grid on phones (order-last), so the slot is
              repeated inside the grid there; see the md:hidden copy below. */}
          {afterFeatured ? <div className="hidden md:block" data-testid="feature-showcase-wide">{afterFeatured}</div> : null}
          <PowderAlert rows={powderRows} />

          <div className="hidden md:block"><AlertSignupBanner resorts={resorts} /></div>
        </div>}

        {/* Section header */}
        {query ? (
          <h2 ref={searchResults} tabIndex={-1} aria-live="polite" aria-atomic="true"
            className="mb-4 min-w-0 font-display text-xl font-black leading-tight text-ink [overflow-wrap:anywhere] md:text-2xl">
            {filtered.length} {filtered.length === 1 ? "resort" : "resorts"} for “{query}”
          </h2>
        ) : (
          <div className="flex items-end justify-between gap-4 mb-5 md:mb-8 flex-wrap">
            <div>
              <div className="pc-eyebrow mb-1" style={{ color: "var(--pc-bark)" }}>
                Latest reports · {filtered.length} of {resorts.length}{condFilter === "goods" ? ` · ${goodsFilterActive(basis)}` : ""}
              </div>
              <h2 className="font-display font-black text-3xl md:text-6xl text-ink leading-[0.95] tracking-[-0.02em]">
                Today&apos;s <em className="text-alpen italic font-bold">conditions</em>.
              </h2>
            </div>
          </div>
        )}

        <div className={`grid gap-6 ${showMap ? "lg:grid-cols-[1fr_380px]" : ""}`}>
          {/* Resort grid */}
          <div>
            {filtered.length === 0 ? (
              <div className="text-center py-20 text-bark">
                <p className="font-display font-black text-2xl text-ink">No resorts found.</p>
                <p className="text-sm mt-1 text-bark">
                  {matches.length ? "Try clearing your filters." : "Try a different resort, state or region."}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (!matches.length) return handleClearSearch();
                    updateFilters({ stateFilter: "All", condFilter: "all", hasLiveCams: false, freshSnow: false });
                    setShowFavoritesOnly(false);
                  }}
                  className="mt-4 inline-flex items-center gap-2 font-semibold text-[13px] pointer-coarse:min-h-11
                             bg-ink text-cream-50 border-[1.5px] border-ink rounded-full px-4 py-2
                             shadow-stamp-sm hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px]
                             transition-[transform,box-shadow] duration-100"
                >
                  {matches.length ? "Clear all filters →" : "Clear search →"}
                </button>
              </div>
            ) : (
              <>
                <div className={`grid grid-cols-1 gap-6 md:grid-cols-2 ${showMap ? "lg:grid-cols-1 min-[76rem]:grid-cols-2" : "min-[70rem]:grid-cols-3"}`}>
                  {visibleResorts.map((resort, i) => (
                    <Fragment key={resort.id}><div
                      onMouseEnter={() => setHoveredSlug(resort.slug)}
                      onMouseLeave={() => setHoveredSlug(null)}
                      style={{ contentVisibility: "auto", containIntrinsicSize: "0 560px" }}
                    >
                      <SummitResortCard
                        resort={resort}
                        onNavigate={visibleCount > PAGE_SIZE && !showFavoritesOnly
                          ? () => saveBrowseEntry(filters, { count: visibleCount, anchor: resort.slug })
                          : undefined}
                        score={scores?.[resort.id]}
                        favorited={isFavorite(resort.id)}
                        onToggleFavorite={user ? () => toggleFav(resort.id) : () => {
                          const staged = stageGuestLineup(
                            { item_type: "resort", item_id: resort.id },
                            { source: "browse_card", noun: "mountain" },
                          );
                          setAuthResortName(resort.name);
                          setAuthIntentNote(staged.stored ? staged.note : null);
                          setAuthIntentWarning(staged.stored ? null : staged.message);
                          setShowAuthModal(true);
                        }}
                        animate={i < 12}
                        nowIso={nowIso}
                      />
                    </div>
                    {!query && afterFeatured && i === Math.min(1, visibleResorts.length - 1) && <div className="md:hidden min-w-0" data-testid="feature-showcase-inline">{afterFeatured}</div>}
                    {!query && i === Math.min(3, visibleResorts.length - 1) && <div className="md:hidden"><AlertSignupBanner resorts={resorts} /></div>}
                    </Fragment>
                  ))}
                </div>
                {visibleCount < filtered.length && (
                  <div className="flex justify-center mt-10">
                    <button
                      type="button"
                      disabled={!hydrated}
                      onClick={showMore}
                      className="inline-flex items-center gap-2 px-7 py-3 min-h-11 bg-cream-50 text-ink [@media(scripting:none)]:hidden
                                 border-[1.5px] border-ink rounded-full shadow-stamp font-bold text-[14px]
                                 hover:shadow-stamp-hover hover:-translate-x-[1px] hover:-translate-y-[1px]
                                 active:translate-x-[2px] active:translate-y-[2px] active:shadow-stamp-sm
                                 transition-transform duration-100 disabled:opacity-60 disabled:cursor-wait"
                    >
                      Show more
                      <span className="font-mono text-[11px] text-bark uppercase tracking-[0.1em]">
                        {filtered.length - visibleCount} left
                      </span>
                    </button>
                    <noscript><Link href="/snow-report" prefetch={false} className="font-bold text-forest underline">See all resorts in the snow report</Link></noscript>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Map sidebar — top clears header (64px) + pinned filter bar (~191px) + gap */}
          {showMap && (
            <div className="hidden lg:block sticky top-[271px] h-[calc(100vh-287px)] rounded-[18px] overflow-hidden border-[1.5px] border-ink shadow-stamp">
              <MapView
                resorts={filtered}
                headlineScores={scores ?? undefined}
                hoveredSlug={hoveredSlug}
                onResortHover={setHoveredSlug}
                onViewResort={(slug) => { window.location.href = `/resorts/${slug}`; }}
                radarFrames={radarFrames}
                variant="sidebar"
              />
            </div>
          )}
        </div>
      </div>

      {showAuthModal && (
        <AuthModal
          onClose={() => {
            setShowAuthModal(false);
            setAuthResortName(null);
            setAuthIntentNote(null);
            setAuthIntentWarning(null);
          }}
          source="browse_card"
          heading={authResortName ? `Save ${authResortName}.` : undefined}
          intentNote={authIntentNote ?? undefined}
          intentWarning={authIntentWarning ?? undefined}
          lineup={authIntentNote ? { lineup_source: "browse_card", lineup_count: 1 } : null}
        />
      )}
      <FilterSheet
        open={showFilterSheet}
        onClose={() => setShowFilterSheet(false)}
        basis={basis}
        condFilter={condFilter}
        setCondFilter={setCondFilter}
        freshSnow={freshSnow}
        setFreshSnow={setFreshSnow}
        hasLiveCams={hasLiveCams}
        setHasLiveCams={setHasLiveCams}
        showFavorites={showFavoritesOnly}
        setShowFavorites={setShowFavoritesOnly}
        canFavorite={!!user}
        sortOptions={sortOptions}
        sort={sort}
        setSort={setSort}
      />
    </div>
  );
}
