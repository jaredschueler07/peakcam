"use client";

import React, { useState, useMemo, useRef, useEffect } from "react";
import Link from "next/link";
import { searchResorts } from "@/lib/resort-search";
import { cameraPreviews } from "@/lib/cam-preview";
import { useCameraPreview } from "@/lib/use-camera-preview";
import { useSearchParams } from "next/navigation";
import { X, Plus, Share2, Camera, ArrowLeft, AlertTriangle } from "lucide-react";
import { Header } from "@/components/layout/Header";
import { MAX_COMPARE_RESORTS, buildCompareHref, compareTitle, parseCompareSlugs, resolveCompareResorts } from "@/lib/compare-params";
import { isOffSeason, OFF_SEASON_COLOR, parseConditionsString } from "@/lib/map-utils";
import { headlineRating, type HeadlineRating, type HeadlineScoreIndex } from "@/lib/headline-rating";
import { CONDITIONS_LABEL, CONDITIONS_TODAY_LABEL, SNOW_SCORE_LABEL, headlineStatusText, ratingWord } from "@/lib/rating-labels";
import { sourceLabel } from "@/lib/snow-source";
import { useDepthTime } from "@/lib/use-depth-time";
import { resortDepthDisplay } from "@/lib/depth-display";
import { HeadlineBadge } from "@/components/ui/Badge";
import { ModelBadge } from "@/components/ui/ModelBadge";
import type { ResortWithData, ConditionRating } from "@/lib/types";

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_RESORTS = MAX_COMPARE_RESORTS;

const CONDITION_ORDER: Record<ConditionRating, number> = {
  great: 0,
  good: 1,
  fair: 2,
  poor: 3,
};

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Returns true if `value` is the highest among `allValues` (with 2+ valid entries). */
function isBestHigh(value: number | null, allValues: (number | null)[]): boolean {
  if (value === null) return false;
  const valid = allValues.filter((v): v is number => v !== null);
  if (valid.length < 2) return false;
  const max = Math.max(...valid);
  if (max === 0) return false;
  const countAtMax = valid.filter(v => v === max).length;
  if (countAtMax === valid.length) return false;
  return value === max;
}

/** Returns true if `value` is the lowest (best rank) among `allValues`. */
function isBestLow(value: number | null, allValues: (number | null)[]): boolean {
  if (value === null) return false;
  const valid = allValues.filter((v): v is number => v !== null);
  if (valid.length < 2) return false;
  const min = Math.min(...valid);
  const countAtMin = valid.filter(v => v === min).length;
  if (countAtMin === valid.length) return false;
  return value === min;
}

/** Cams are always an array from getAllResorts(), but never trust partial data. */
function camsOf(resort: ResortWithData) {
  return Array.isArray(resort?.cams) ? resort.cams : [];
}

// ── Resort picker ─────────────────────────────────────────────────────────────

function ResortPicker({
  allResorts,
  selectedSlugs,
  onAdd,
}: {
  allResorts: ResortWithData[];
  selectedSlugs: string[];
  onAdd: (resort: ResortWithData) => void;
}) {
  const { depthNow } = useDepthTime();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const available = useMemo(
    () => allResorts.filter((r) => !selectedSlugs.includes(r.slug)),
    [allResorts, selectedSlugs]
  );

  const results = useMemo(
    () => (query.trim() ? searchResorts(available, query) : available).slice(0, 8),
    [query, available],
  );

  const choose = (resort: ResortWithData) => {
    onAdd(resort);
    setQuery("");
    setOpen(false);
  };

  useEffect(() => {
    function onOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  return (
    <div ref={containerRef} className="relative w-full max-w-xs">
      <div className="relative">
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") setOpen(false);
            if (event.key === "Enter" && open && query.trim() && results[0]) {
              event.preventDefault();
              choose(results[0]);
            }
          }}
          placeholder="Add a resort…"
          aria-label="Add a resort to compare"
          className="w-full pl-4 pr-9 py-2.5 bg-snow text-ink placeholder:text-bark
                     border-[1.5px] border-ink rounded-full shadow-stamp-sm
                     focus:shadow-[3px_3px_0_#a93f20] focus:border-alpen-dk
                     outline-none text-[16px] md:text-sm font-medium transition-shadow duration-100"
        />
        <Plus
          size={15}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-bark pointer-events-none"
        />
      </div>

      {open && query.trim() && results.length === 0 && (
        <p role="status" className="absolute left-0 right-0 top-full z-50 mt-2 rounded-xl border border-ink bg-cream-50 p-3 text-sm text-bark">
          No matching resorts to add.
        </p>
      )}
      {open && results.length > 0 && (
        <div className="absolute top-full left-0 right-0 mt-2 bg-cream-50 border-[1.5px] border-ink rounded-[14px] shadow-stamp z-50 max-h-60 overflow-y-auto">
          {results.map((resort) => {
            const depth = resortDepthDisplay(resort.snow_report, depthNow);
            return (
              <button
                key={resort.slug}
                onClick={() => choose(resort)}
                className="w-full text-left px-4 py-2.5 min-h-11 hover:bg-cream transition-colors flex items-center justify-between gap-2 border-b border-dashed border-bark/30 last:border-b-0"
              >
                <div>
                  <span className="font-display font-black text-ink text-[14px]">{resort.name}</span>
                  <span className="font-mono text-[10.5px] text-bark uppercase tracking-[0.12em] ml-2">{resort.state}</span>
                </div>
                {resort.snow_report && depth.value != null && (
                  <span
                    title={depth.title}
                    className="font-mono font-bold text-alpen-dk text-[12px] shrink-0 tabular-nums"
                  >
                    {depth.formatted}
                    {depth.isEstimated && <>{" "}<ModelBadge short /></>}
                    {!depth.isEstimated && (
                      <span className="ml-1 font-mono text-[10px] font-normal uppercase tracking-[0.06em] text-bark">
                        {depth.label}
                        {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
                      </span>
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Column header (resort name + webcam thumbnail) ────────────────────────────

function ResortColumnHeader({
  resort,
  headline,
  offSeason,
  onRemove,
}: {
  resort: ResortWithData;
  /** The resort's one verdict; null off-season, where the pill says so instead. */
  headline: HeadlineRating | null;
  offSeason: boolean;
  onRemove: () => void;
}) {
  const candidates = useMemo(() => cameraPreviews(camsOf(resort)), [resort]);
  const { preview: thumb, loading, attachImg } = useCameraPreview(candidates);
  const activeCamCount = camsOf(resort).filter((c) => c.is_active).length;

  return (
    <div className="flex flex-col gap-3 p-4">
      {/*
        Webcam thumbnail. The box is a fixed 16:9 flex item with `shrink-0` and
        `min-h-0` so a late-loading cam image can never stretch it — in a column
        flex container `min-height: auto` would otherwise let the loaded image
        grow the box and shove the Remove button out from under the cursor
        mid-click. Every child is absolutely positioned inside the same box, so
        the placeholder and the loaded image occupy identical space.
      */}
      <div className="relative w-full aspect-video shrink-0 min-h-0 rounded-[14px] overflow-hidden bg-cream border-[1.5px] border-ink shadow-stamp-sm">
        {(!thumb || loading) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-bark" aria-hidden={loading || undefined}>
            <Camera size={18} />
            <span className="font-mono text-[10.5px] uppercase tracking-[0.12em]">
              {activeCamCount} cam{activeCamCount !== 1 ? "s" : ""}
            </span>
          </div>
        )}
        {thumb && (
          <Link href={`/resorts/${resort.slug}`} tabIndex={-1} className="absolute inset-0 block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={attachImg}
              key={thumb.src}
              src={thumb.src}
              alt={`${resort.name} webcam`}
              loading="lazy"
              width={320}
              height={180}
              decoding="async"
              className={`absolute inset-0 w-full h-full bg-cream object-contain ${loading ? "pc-preview-pending" : ""}`}
            />
            <div className="absolute inset-0 bg-ink/30 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
              <Camera size={20} className="text-cream-50" />
            </div>
          </Link>
        )}
      </div>

      {/* Resort info + remove button */}
      <div className="relative z-10">
        <div className="flex items-start justify-between gap-1">
          <Link href={`/resorts/${resort.slug}`} className="hover:text-alpen transition-colors flex-1 min-w-0">
            <h3 className="font-display font-black text-ink text-[16px] leading-[1.05] tracking-[-0.01em]">{resort.name}</h3>
          </Link>
          {/* Sits above the cam panel in stacking order, with a 32px hit target
              that grows to 40px on coarse pointers. */}
          <button
            type="button"
            onClick={onRemove}
            className="relative z-10 shrink-0 w-11 h-11 flex items-center justify-center rounded-full bg-cream-50 border-[1.5px] border-ink text-ink hover:bg-alpen hover:text-cream-50 shadow-[2px_2px_0_#2a1f14] transition-colors touch-manipulation"
            aria-label={`Remove ${resort.name} from comparison`}
          >
            <X size={14} strokeWidth={2.5} />
          </button>
        </div>
        <p className="font-mono text-[10.5px] text-bark uppercase tracking-[0.12em] mt-1">
          {resort.region} · {resort.state}
        </p>
        {offSeason ? (
          <span
            className="inline-flex mt-2 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold uppercase tracking-[0.08em] border-[1.5px] border-ink text-ink"
            style={{ backgroundColor: OFF_SEASON_COLOR }}
          >
            Off-season
          </span>
        ) : headline && (
          <div className="mt-2">
            <HeadlineBadge headline={headline} align="start" conditionsRating={resort.cond_rating} />
          </div>
        )}
      </div>
    </div>
  );
}

// ── Stat cell ─────────────────────────────────────────────────────────────────

function StatCell({
  value,
  note,
  noteTitle,
  noteSr,
  isBest,
}: {
  value: string;
  note?: string;
  noteTitle?: string;
  noteSr?: string;
  isBest: boolean;
}) {
  return (
    <div
      className={`px-4 py-4 text-center h-full flex flex-col items-center justify-center transition-colors ${
        isBest ? "bg-alpen/10" : ""
      }`}
    >
      <span
        className={`font-display font-black text-2xl tabular-nums tracking-[-0.01em] ${
          isBest ? "text-alpen" : "text-ink"
        }`}
      >
        {value}
        {isBest && (
          <span className="ml-1.5 text-[10px] font-sans font-bold text-alpen-dk align-middle">
            ▲
          </span>
        )}
      </span>
      {note && (
        <span title={noteTitle} className="mt-1 text-[11px] leading-tight text-bark">
          {note}
          {noteSr && <span className="sr-only">{noteSr}</span>}
        </span>
      )}
    </div>
  );
}

// ── Main ComparePage ──────────────────────────────────────────────────────────

interface Props {
  allResorts: ResortWithData[];
  initialResorts: ResortWithData[];
  /** Slugs from the URL that didn't match any resort (shown as a soft notice). */
  missingSlugs?: string[];
  /** True when the resort catalog couldn't be fetched at all. */
  loadFailed?: boolean;
  /**
   * Today's light Snow Scores for the whole catalogue, keyed by resort id
   * (lib/headline-scores.ts loadHeadlineScores): the picker can add any resort.
   * Without it every verdict is the conditions rating.
   */
  headlineScores?: HeadlineScoreIndex;
}

export function ComparePage({
  allResorts,
  initialResorts,
  missingSlugs: initialMissingSlugs = [],
  loadFailed = false,
  headlineScores,
}: Props) {
  const { serverNow: now, depthNow } = useDepthTime();
  // Back can restore a cached server render from before the last edit. Read
  // the live URL as soon as the router is ready and never write it on mount.
  const params = useSearchParams();
  const selection = useMemo(() => {
    if (!params || loadFailed) return null;
    return resolveCompareResorts(allResorts, parseCompareSlugs(params.getAll("resorts")));
  }, [allResorts, loadFailed, params]);
  const resorts = selection?.resorts ?? initialResorts;
  const missingSlugs = selection?.missingSlugs ?? initialMissingSlugs;
  const [copied, setCopied] = useState(false);
  const [dismissedNotice, setDismissedNotice] = useState(false);

  // In-place edits reuse the loaded catalog and skip server metadata.
  useEffect(() => {
    document.title = compareTitle(resorts.length);
  }, [resorts.length]);

  function replaceSelection(next: ResortWithData[]) {
    window.history.replaceState(null, "", buildCompareHref(next.map((r) => r.slug)));
  }

  function addResort(resort: ResortWithData) {
    if (resorts.length >= MAX_RESORTS || resorts.some((r) => r.slug === resort.slug)) return;
    replaceSelection([...resorts, resort]);
  }

  function removeResort(slug: string) {
    replaceSelection(resorts.filter((r) => r.slug !== slug));
  }

  async function handleShare() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard not available — silent fail
    }
  }

  // Pre-compute arrays for "best" highlighting
  const baseDisplays = resorts.map((r) => resortDepthDisplay(r.snow_report, depthNow));
  const baseDepths = baseDisplays.map((d) => d.value);
  const snow24hVals = resorts.map((r) => r.snow_report?.new_snow_24h ?? null);
  const snow48hVals = resorts.map((r) => r.snow_report?.new_snow_48h ?? null);
  const trailsRatios = resorts.map((r) => {
    const o = r.snow_report?.trails_open;
    const t = r.snow_report?.trails_total;
    return o != null && t != null && t > 0 ? o / t : null;
  });
  const liftsRatios = resorts.map((r) => {
    const o = r.snow_report?.lifts_open;
    const t = r.snow_report?.lifts_total;
    return o != null && t != null && t > 0 ? o / t : null;
  });
  const hasTrails = resorts.some((r) => r.snow_report?.trails_open != null && r.snow_report?.trails_total != null);
  const hasLifts = resorts.some((r) => r.snow_report?.lifts_open != null && r.snow_report?.lifts_total != null);
  const showNotice = !dismissedNotice && (loadFailed || missingSlugs.length > 0);
  const offSeasonFlags = resorts.map((r) => isOffSeason(r.lat, now));

  const condRanks = resorts.map((r, i) =>
    !offSeasonFlags[i] && r.cond_rating != null ? CONDITION_ORDER[r.cond_rating] : null
  );

  // One verdict per resort: the header's chip. While any compared resort has a
  // Snow Score, the score row carries the table's one rating "best" mark and the
  // conditions row is a named secondary fact without one.
  const headlines = resorts.map((r, i) => (offSeasonFlags[i] ? null : headlineRating(r, headlineScores?.[r.id])));
  const scoreVals = headlines.map((h) => (h?.kind === "score" ? h.score : null));
  const hasScore = scoreVals.some((score) => score != null);

  type StatRow = {
    label: string;
    values: { display: string; note?: string; noteTitle?: string; noteSr?: string; isBest: boolean }[];
  };

  const statRows: StatRow[] = [
    ...(hasScore ? [{
      label: SNOW_SCORE_LABEL.toUpperCase(),
      values: headlines.map((h, i) => ({
        display: offSeasonFlags[i] ? "Off-season" : h?.kind === "score" ? `${h.score} · ${ratingWord(h.rating)}` : "—",
        // The status the score counted: the phone table has no header chip to say it.
        note: h?.kind === "score" && h.status ? headlineStatusText(h.status) : undefined,
        isBest: isBestHigh(scoreVals[i], scoreVals),
      })),
    }] : []),
    {
      label: baseDisplays.some(d => d.label === "Resort" && d.formatted.includes("–"))
        ? "BASE DEPTH (ranked by low end)" : "BASE DEPTH",
      values: baseDisplays.map((d, i) => ({
        display: d.formatted,
        note: d.value != null ? d.label : undefined,
        noteTitle: d.title,
        noteSr: d.srNote,
        isBest: isBestHigh(baseDepths[i], baseDepths),
      })),
    },
    {
      label: "24H SNOW",
      values: resorts.map((r, i) => ({
        display: r.snow_report?.new_snow_24h != null ? `${r.snow_report.new_snow_24h}″` : "—",
        isBest: isBestHigh(snow24hVals[i], snow24hVals),
      })),
    },
    {
      label: "48H SNOW",
      values: resorts.map((r, i) => ({
        display: r.snow_report?.new_snow_48h != null ? `${r.snow_report.new_snow_48h}″` : "—",
        isBest: isBestHigh(snow48hVals[i], snow48hVals),
      })),
    },
    {
      // Base depth has its own source. These labels apply to snowfall only.
      label: "24H / 48H SNOW SOURCE",
      values: resorts.map((r) => ({
        display: r.snow_report ? sourceLabel(r.snow_report.source) : "—",
        isBest: false,
      })),
    },
    // A count row is left out when no compared resort reports the count
    // (audit #16; the same gate as SnowReportPage's hasTrails / hasLifts).
    ...(hasTrails ? [{
      label: "TRAILS OPEN",
      values: resorts.map((r, i) => {
        const o = r.snow_report?.trails_open;
        const t = r.snow_report?.trails_total;
        return {
          display: o != null && t != null ? `${o}/${t}` : "—",
          isBest: isBestHigh(trailsRatios[i], trailsRatios),
        };
      }),
    }] : []),
    ...(hasLifts ? [{
      label: "LIFTS OPEN",
      values: resorts.map((r, i) => {
        const o = r.snow_report?.lifts_open;
        const t = r.snow_report?.lifts_total;
        return {
          display: o != null && t != null ? `${o}/${t}` : "—",
          isBest: isBestHigh(liftsRatios[i], liftsRatios),
        };
      }),
    }] : []),
    {
      label: (hasScore ? CONDITIONS_TODAY_LABEL : CONDITIONS_LABEL).toUpperCase(),
      values: resorts.map((r, i) => ({
        display: (() => {
          if (offSeasonFlags[i]) return "Off-season";
          const { tags, narrative } = parseConditionsString(r.snow_report?.conditions);
          const report = narrative || tags.join(", ");
          // Beside a Snow Score this row is where the conditions rating shows, so its word leads the narrative.
          if (hasScore) return [r.cond_rating && ratingWord(r.cond_rating), report].filter(Boolean).join(" · ") || "—";
          return report || r.cond_rating?.toUpperCase() || "—";
        })(),
        isBest: !hasScore && isBestLow(condRanks[i], condRanks),
      })),
    },
    {
      label: "WEBCAMS",
      values: resorts.map((r) => ({
        display: `${camsOf(r).filter((c) => c.is_active).length}`,
        isBest: false,
      })),
    },
  ];

  return (
    <div className="min-h-screen pc-paper">
      <Header showSearch={false} />

      <div className="max-w-screen-xl mx-auto px-4 py-5 md:py-8 md:px-8">
        {/* Page header */}
        <div className="mb-5 md:mb-8">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-bark hover:text-ink text-[13px] font-semibold mb-5 py-2 px-1 min-h-11 transition-colors"
          >
            <ArrowLeft size={14} />
            Back to resorts
          </Link>
          <div className="pc-eyebrow mb-1" style={{ color: "var(--pc-bark)" }}>
            Side-by-side · up to {MAX_RESORTS}
          </div>
          <h1 className="font-display font-black text-4xl md:text-6xl text-ink leading-[0.95] tracking-[-0.02em]">
            Compare <em className="text-alpen italic font-bold">resorts</em>.
          </h1>
        </div>

        {/* Soft failure notices — never a blank page, never a 500 */}
        {showNotice && (
          <div
            role="status"
            className="mb-8 flex items-start gap-3 rounded-[14px] border-[1.5px] border-ink bg-cream-50 px-4 py-3 shadow-stamp-sm"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-alpen-dk" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-ink">
                {loadFailed
                  ? "We couldn’t load resort data just now."
                  : `We couldn’t find ${missingSlugs.length === 1 ? "that resort" : "those resorts"}.`}
              </p>
              <p className="mt-0.5 text-[12.5px] text-bark break-words">
                {loadFailed ? (
                  <>Snow reports are temporarily unavailable — please try again in a moment.</>
                ) : (
                  <>
                    Skipped{" "}
                    <span className="font-mono text-[11.5px] text-ink break-all">
                      {missingSlugs
                        .map((s) => (s.length > 40 ? `${s.slice(0, 40)}…` : s))
                        .join(", ")}
                    </span>
                    . {resorts.length > 0 ? "The rest are shown below." : "Search below to pick resorts."}
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDismissedNotice(true)}
              className="relative z-10 -mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-bark transition-colors hover:bg-cream hover:text-ink"
              aria-label="Dismiss notice"
            >
              <X size={14} strokeWidth={2.5} />
            </button>
          </div>
        )}

        {/* Toolbar */}
        <div className="flex items-center gap-3 flex-wrap mb-5 md:mb-8">
          {resorts.length < MAX_RESORTS && (
            <ResortPicker
              allResorts={allResorts}
              selectedSlugs={resorts.map((r) => r.slug)}
              onAdd={addResort}
            />
          )}

          {resorts.length > 0 && (
            <>
              <button
                onClick={handleShare}
                className="inline-flex items-center gap-2 px-4 py-2 min-h-11 bg-cream-50 text-ink
                           border-[1.5px] border-ink rounded-full shadow-stamp-sm
                           hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px]
                           transition-[transform,box-shadow] duration-100 text-[13px] font-semibold"
              >
                <Share2 size={14} />
                {copied ? "Copied!" : "Share"}
              </button>
              <button
                onClick={() => replaceSelection([])}
                className="text-bark hover:text-ink text-[13px] font-semibold px-3 py-2 min-h-11 transition-colors"
              >
                Clear all
              </button>
            </>
          )}
        </div>

        {/* Empty state */}
        {resorts.length === 0 && (
          <div className="text-center py-16">
            <div className="text-5xl mb-4">⛷</div>
            <h2 className="font-display font-black text-ink text-2xl leading-tight">No resorts selected.</h2>
            <p className="text-bark text-sm mt-2 mb-8">
              Search above to add resorts, or try a popular comparison:
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              {[["alta", "snowbird"], ["jackson-hole", "big-sky"], ["vail", "breckenridge"]].map(([a, b]) => {
                const ra = allResorts.find(r => r.slug === a);
                const rb = allResorts.find(r => r.slug === b);
                if (!ra || !rb) return null;
                return (
                  <button key={`${a}-${b}`}
                    onClick={() => replaceSelection([ra, rb])}
                    className="px-4 py-2 min-h-11 bg-cream-50 text-ink border-[1.5px] border-ink rounded-full
                               shadow-stamp-sm hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px]
                               transition-[transform,box-shadow] duration-100 text-[13px] font-semibold">
                    {ra.name} <span className="text-bark font-normal italic">vs</span> {rb.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Single resort prompt */}
        {resorts.length === 1 && (
          <p className="text-bark text-sm mb-6 text-center italic">
            Add at least one more resort to start comparing.
          </p>
        )}

        {resorts.length > 0 && <section aria-label="Mobile resort comparison" className="md:hidden">
          {resorts.length > 2 && <p className="mb-3 text-sm text-bark">Swipe across to compare all {resorts.length} resorts.</p>}
          <div className="overflow-x-auto rounded-xl border border-ink bg-cream-50" tabIndex={0} aria-label="Comparison values">
            <div style={{ width: `${Math.max(1, resorts.length / 2) * 100}%` }}>
              <div className="grid bg-cream" style={{ gridTemplateColumns: `repeat(${resorts.length}, minmax(0, 1fr))` }}>
                {resorts.map(resort => <div key={resort.slug} className="min-w-0 border-b border-r border-ink/20 p-3">
                  <Link href={`/resorts/${resort.slug}`} className="block min-h-11 break-words font-display text-base font-bold">{resort.name}</Link>
                  <button onClick={() => removeResort(resort.slug)} aria-label={`Remove ${resort.name} from comparison`} className="mt-2 min-h-11 rounded-full border border-bark px-3 text-xs font-bold">Remove</button>
                </div>)}
              </div>
              {statRows.map(row => <div key={row.label} className="border-b border-ink/20 last:border-0">
                <h2 className="sticky left-0 w-max max-w-[calc(100vw-3rem)] px-3 pt-3 text-xs font-bold text-bark">{row.label}</h2>
                <div className="grid" style={{ gridTemplateColumns: `repeat(${resorts.length}, minmax(0, 1fr))` }}>{row.values.map((cell, i) => <div key={resorts[i].slug} className={`break-words px-3 pb-3 pt-1 text-base font-bold ${cell.isBest ? "text-forest" : "text-ink"}`}>{cell.display}{cell.note && <span title={cell.noteTitle} className="block text-xs font-medium text-bark">{cell.note}{cell.noteSr && <span className="sr-only">{cell.noteSr}</span>}</span>}</div>)}</div>
              </div>)}
            </div>
          </div>
        </section>}

        {/* Comparison grid */}
        {resorts.length > 0 && (
          <div className="hidden md:block overflow-x-auto -mx-4 px-4 pb-4">
            <div
              className="min-w-fit rounded-[18px] border-[1.5px] border-ink shadow-stamp overflow-hidden bg-cream-50"
              style={{
                display: "grid",
                gridTemplateColumns: `minmax(96px, max-content) repeat(${resorts.length}, minmax(180px, 1fr))`,
              }}
            >
              {/* Header row — the corner cell labels the row-header column */}
              <div className="bg-cream sticky left-0 z-10 border-b-[1.5px] border-r-[1.5px] border-dashed border-bark flex items-end px-4 py-3">
                <span className="font-mono font-bold text-[11px] tracking-[0.14em] uppercase text-bark">
                  Stat
                </span>
              </div>
              {resorts.map((resort, i) => (
                <div
                  key={resort.slug}
                  className={`bg-cream border-b-[1.5px] border-dashed border-bark ${
                    i < resorts.length - 1 ? "border-r-[1.5px]" : ""
                  }`}
                >
                  <ResortColumnHeader
                    resort={resort}
                    headline={headlines[i]}
                    offSeason={offSeasonFlags[i]}
                    onRemove={() => removeResort(resort.slug)}
                  />
                </div>
              ))}

              {/* Stat rows */}
              {statRows.map((row, rowIdx) => {
                const isLast = rowIdx === statRows.length - 1;
                return (
                  <React.Fragment key={row.label}>
                    {/* Label cell */}
                    <div
                      className={`bg-cream-50 sticky left-0 z-10 flex items-center px-4 py-4 border-r-[1.5px] border-dashed border-bark ${
                        isLast ? "" : "border-b"
                      }`}
                    >
                      <span className="font-mono font-bold text-[11px] tracking-[0.14em] uppercase text-bark">
                        {row.label}
                      </span>
                    </div>

                    {/* Value cells */}
                    {row.values.map((cell, resortIdx) => (
                      <div
                        key={`${row.label}-${resorts[resortIdx].slug}`}
                        aria-label={`${row.label}, ${resorts[resortIdx].name}`}
                        className={`bg-cream-50 border-dashed border-bark ${
                          resortIdx < resorts.length - 1 ? "border-r-[1.5px]" : ""
                        } ${isLast ? "" : "border-b"}`}
                      >
                        <StatCell value={cell.display} note={cell.note} noteTitle={cell.noteTitle} noteSr={cell.noteSr} isBest={cell.isBest} />
                      </div>
                    ))}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
