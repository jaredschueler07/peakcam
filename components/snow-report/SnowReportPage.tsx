"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { Header } from "@/components/layout/Header";
import { ConditionBadge, HeadlineBadge, HeadlineChip } from "@/components/ui/Badge";
import { headlineRating, type HeadlineRating, type HeadlineScoreIndex } from "@/lib/headline-rating";
import { isOffSeason, OFF_SEASON_COLOR } from "@/lib/map-utils";
import { CONDITIONS_LABEL, CONDITIONS_TODAY_LABEL, SNOW_SCORE_LABEL, conditionsText, conditionsTitle, headlineStatusText, ratingWord } from "@/lib/rating-labels";
import { searchResorts } from "@/lib/resort-search";
import { recordBugAction } from "@/lib/bug-reports/client";
import { isModelEstimate } from "@/lib/snow-source";
import { resortDepthDisplay } from "@/lib/depth-display";
import { useDepthTime } from "@/lib/use-depth-time";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { PCT_OF_NORMAL_NULL_COPY, compareNullsLast, displayedPctOfNormal, pctOfNormalStatus } from "@/lib/resort-copy";
import type { ResortWithData } from "@/lib/types";

type SortKey = "name" | "base" | "24h" | "48h" | "trails" | "lifts" | "conditions" | "score" | "pctNormal" | "trend";
type SortDir = "asc" | "desc";

const CONDITION_ORDER: Record<string, number> = {
    great: 0, good: 1, fair: 2, poor: 3,
  };

/**
 * The Snow Score sort: by the number the cell prints, with rows that print
 * none last whichever way the column is sorted. Ties go to the deeper 24 h
 * snow, then the name (the rule of /api/v1/snow-report?sort=score).
 */
export function compareSnowScores(
  a: { score: number | null; newSnow24h: number | null; name: string },
  b: { score: number | null; newSnow24h: number | null; name: string },
  dir: SortDir,
): number {
  return compareNullsLast(a.score, b.score, dir) || (b.newSnow24h ?? -1) - (a.newSnow24h ?? -1) || a.name.localeCompare(b.name);
}

interface SnowReportPageProps {
  resorts: ResortWithData[];
  /**
   * Today's light Snow Scores keyed by resort id (lib/headline-scores.ts
   * loadHeadlineScores). Without it, or with no score among the rows, the
   * table has no Snow Score column and the conditions rating keeps its chip.
   */
  headlineScores?: HeadlineScoreIndex;
  /** Server render timestamp (ISO-8601) so official_depth freshness agrees between SSR and hydration. */
  nowIso?: string;
}

export function SnowReportPage({ resorts, headlineScores, nowIso }: SnowReportPageProps) {
  const { serverNow: now, depthNow } = useDepthTime(nowIso);
  const depths = useMemo(
    () => new Map(resorts.map((r) => [r.id, resortDepthDisplay(r.snow_report, depthNow)])),
    [resorts, depthNow],
  );
  const [sortKey, setSortKey] = useState<SortKey>("base");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [stateFilter, setStateFilter] = useState("All");
  const [query, setQuery] = useState("");

  const states = useMemo(() => [...new Set(resorts.map((r) => r.state))].sort(), [resorts]);
  const hasPctNormal = useMemo(() => resorts.some(r => displayedPctOfNormal(r, now) != null), [resorts, now]);
  const hasTrend = useMemo(() => resorts.some(r => r.snow_report?.trend_7d != null), [resorts]);
  const hasTrails = useMemo(() => resorts.some(r => r.snow_report?.trails_open != null), [resorts]);
  const hasLifts = useMemo(() => resorts.some(r => r.snow_report?.lifts_open != null), [resorts]);

  // Each row's verdict; null off-season, where the row says so instead.
  const verdicts = useMemo(
    () => new Map<string, HeadlineRating | null>(resorts.map((r) => [r.id, isOffSeason(r.lat, now) ? null : headlineRating(r, headlineScores?.[r.id])])),
    [resorts, headlineScores, now],
  );
  const hasScores = useMemo(() => resorts.some((r) => r.snow_report && verdicts.get(r.id)?.kind === "score"), [resorts, verdicts]);

  const sorted = useMemo(() => {
    const scoreRow = (r: ResortWithData) => {
      const verdict = verdicts.get(r.id);
      return { score: verdict?.kind === "score" ? verdict.score : null, newSnow24h: r.snow_report?.new_snow_24h ?? null, name: r.name };
    };
    // Beside a Snow Score column an off-season row prints a dash under "Conditions today", so it has no rank there.
    const conditionsRank = (r: ResortWithData) => (hasScores && isOffSeason(r.lat, now) ? null : CONDITION_ORDER[r.cond_rating] ?? 99);

    let list = searchResorts(resorts, query).filter((r) => r.snow_report);
    if (stateFilter !== "All") list = list.filter((r) => r.state === stateFilter);

    return [...list].sort((a, b) => {
      const sa = a.snow_report!;
      const sb = b.snow_report!;
      let diff = 0;

      switch (sortKey) {
        case "name": diff = a.name.localeCompare(b.name); break;
        case "base": {
          const da = depths.get(a.id)?.value ?? null;
          const db = depths.get(b.id)?.value ?? null;
          return compareNullsLast(da, db, sortDir);
        }
        case "24h": diff = (sa.new_snow_24h ?? -1) - (sb.new_snow_24h ?? -1); break;
        case "48h": diff = (sa.new_snow_48h ?? -1) - (sb.new_snow_48h ?? -1); break;
        case "trails": diff = (sa.trails_open ?? -1) - (sb.trails_open ?? -1); break;
        case "lifts": diff = (sa.lifts_open ?? -1) - (sb.lifts_open ?? -1); break;
        // What the cell prints, with rows that print no figure last whichever way the column is sorted.
        case "pctNormal": return compareNullsLast(displayedPctOfNormal(a, now), displayedPctOfNormal(b, now), sortDir);
        case "trend": {
          const tOrd: Record<string, number> = { rising: 2, stable: 1, falling: 0 };
          diff = (tOrd[sa.trend_7d ?? ""] ?? -1) - (tOrd[sb.trend_7d ?? ""] ?? -1); break;
        }
        case "conditions": return compareNullsLast(conditionsRank(a), conditionsRank(b), sortDir);
        case "score": return compareSnowScores(scoreRow(a), scoreRow(b), sortDir);
      }

      return sortDir === "desc" ? -diff : diff;
    });
  }, [resorts, sortKey, sortDir, stateFilter, query, now, verdicts, hasScores, depths]);

  function handleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "name" || key === "conditions" ? "asc" : "desc");
    }
  }

  function SortHeader({ label, field }: { label: string; field: SortKey }) {
    const active = sortKey === field;
    return (
      <button
        onClick={() => handleSort(field)}
        className={`flex items-center gap-1 py-2 pointer-coarse:min-h-11 text-xs uppercase tracking-wider font-semibold transition-colors
          ${active ? "text-alpen-dk" : "text-bark hover:text-ink"}`}
      >
        {label}
        {active && (
          <span className="text-[10px]">{sortDir === "desc" ? "▼" : "▲"}</span>
        )}
      </button>
    );
  }

  const resortsWithoutData = resorts.filter((r) => !r.snow_report).length;

  return (
    <div className="min-h-screen pc-paper">
      <Header onSearch={setQuery} searchValue={query} />

      <div className="max-w-screen-2xl mx-auto px-4 py-6 md:px-8">
        <div className="flex items-end justify-between mb-6">
          <div>
            <h1 className="text-2xl md:text-3xl font-heading font-bold text-ink uppercase tracking-wider">
              Snow Report
            </h1>
            <p role="status" className="text-bark text-sm mt-0.5">
              {sorted.length} {sorted.length === 1 ? "resort" : "resorts"} with snow data
              {resortsWithoutData > 0 && ` · ${resortsWithoutData} awaiting data`}
            </p>
          </div>
          <Link href="/" className="text-bark hover:text-alpen-dk text-sm py-2 px-1 pointer-coarse:min-h-11 inline-flex items-center transition-colors">
            ← Browse
          </Link>
        </div>

        <label className="mb-4 block text-sm font-bold text-ink sm:hidden" htmlFor="snow-search">Search snow reports
          <input id="snow-search" type="search" value={query} onChange={event => { setQuery(event.target.value); recordBugAction("search-edited"); }} placeholder="Resort, state or region" className="mt-2 min-h-11 w-full rounded-lg border border-ink bg-cream-50 px-3 text-base font-normal text-ink placeholder:text-bark" />
        </label>
        <label className="mb-4 block text-sm font-bold text-ink md:hidden">State or country
          <select value={stateFilter} onChange={e => setStateFilter(e.target.value)} className="mt-2 min-h-11 w-full rounded-lg border border-ink bg-cream-50 px-3 text-base text-ink">
            <option value="All">All states and countries</option>{states.map(state => <option key={state}>{state}</option>)}
          </select>
        </label>
        <label className="mb-4 block text-sm font-bold text-ink md:hidden">Sort reports
          <select value={sortKey} onChange={event => { const key = event.target.value as SortKey; setSortKey(key); setSortDir(key === "name" || key === "conditions" ? "asc" : "desc"); }} className="mt-2 min-h-11 w-full rounded-lg border border-ink bg-cream-50 px-3 text-base text-ink">
            {hasScores && <option value="score">{SNOW_SCORE_LABEL}</option>}<option value="base">Base depth</option><option value="24h">New snow: 24 hours</option><option value="48h">New snow: 48 hours</option><option value="conditions">{hasScores ? CONDITIONS_TODAY_LABEL : CONDITIONS_LABEL}</option><option value="name">Resort name</option>{hasTrails && <option value="trails">Open trails</option>}{hasLifts && <option value="lifts">Open lifts</option>}{hasPctNormal && <option value="pctNormal">Percent of normal</option>}{hasTrend && <option value="trend">Snow trend</option>}
          </select>
        </label>
        {/* State filter */}
        <div className="hidden md:flex items-center gap-2 flex-wrap mb-4">
          <button
            onClick={() => setStateFilter("All")}
            className={`text-xs font-semibold px-3 py-1 pointer-coarse:min-h-11 pointer-coarse:px-3.5 rounded-full border-[1.5px] transition-colors duration-150 ${
              stateFilter === "All"
                ? "bg-ink border-ink text-cream-50"
                : "bg-cream-50 border-bark text-ink hover:border-ink"
            }`}
          >
            All States
          </button>
          {states.map((s) => (
            <button
              key={s}
              onClick={() => setStateFilter(stateFilter === s ? "All" : s)}
              className={`text-xs font-semibold px-3 py-1 pointer-coarse:min-h-11 pointer-coarse:px-3.5 rounded-full border-[1.5px] transition-colors duration-150 ${
                stateFilter === s
                  ? "bg-ink border-ink text-cream-50"
                  : "bg-cream-50 border-bark text-ink hover:border-ink"
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        {/* Table */}
        <div className="overflow-x-auto rounded-[18px] border-[1.5px] border-ink shadow-stamp-sm bg-cream-50">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-cream border-b-[1.5px] border-ink">
                <th scope="col" className="text-left px-4 py-3"><SortHeader label="Resort" field="name" /></th>
                <th scope="col" className="text-left px-3 py-3 hidden sm:table-cell"><span className="text-xs uppercase tracking-wider text-bark font-semibold">State</span></th>
                <th scope="col" className="text-right px-3 py-3"><SortHeader label="Base" field="base" /></th>
                <th scope="col" className="text-right px-3 py-3"><SortHeader label="24h" field="24h" /></th>
                <th scope="col" className="text-right px-3 py-3 hidden md:table-cell"><SortHeader label="48h" field="48h" /></th>
                {hasTrails && <th scope="col" className="text-right px-3 py-3 hidden md:table-cell"><SortHeader label="Trails" field="trails" /></th>}
                {hasLifts && <th scope="col" className="text-right px-3 py-3 hidden lg:table-cell"><SortHeader label="Lifts" field="lifts" /></th>}
                {hasPctNormal && <th scope="col" className="text-right px-3 py-3 hidden lg:table-cell"><SortHeader label="% Normal" field="pctNormal" /></th>}
                {hasTrend && <th scope="col" className="text-center px-3 py-3 hidden lg:table-cell"><SortHeader label="Trend" field="trend" /></th>}
                <th scope="col" className="hidden md:table-cell text-center px-3 py-3"><SortHeader label={hasScores ? CONDITIONS_TODAY_LABEL : CONDITIONS_LABEL} field="conditions" /></th>
                {hasScores && <th scope="col" className="hidden md:table-cell text-center px-3 py-3"><SortHeader label={SNOW_SCORE_LABEL} field="score" /></th>}
              </tr>
            </thead>
            <tbody>
              {sorted.map((resort, i) => {
                const snow = resort.snow_report!;
                const depth = depths.get(resort.id) ?? resortDepthDisplay(snow, depthNow);
                const offSeason = isOffSeason(resort.lat, now);
                // The publishable figure, or why there is none (lib/resort-copy.ts): the same rule as the API.
                const pct = pctOfNormalStatus(snow, Boolean(resort.snotel_station_id));
                const pctNote = pct.status === "published" ? undefined : PCT_OF_NORMAL_NULL_COPY[pct.status];
                const verdict = verdicts.get(resort.id) ?? null;
                // The off-season pill, or the conditions chip of a table with no Snow Scores.
                const ratingChip = offSeason ? (
                  <span
                    className="inline-flex items-center rounded-full border border-ink px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-ink"
                    style={{ backgroundColor: OFF_SEASON_COLOR }}
                  >
                    Off-season
                  </span>
                ) : (
                  <ConditionBadge
                    rating={resort.cond_rating}
                    label={resort.cond_rating.charAt(0).toUpperCase() + resort.cond_rating.slice(1)}
                    bare
                  />
                );
                return (
                  <tr
                    key={resort.id}
                    className={`border-b border-dashed border-bark/35 last:border-b-0 hover:bg-cream transition-colors
                      ${i % 2 === 0 ? "bg-cream-50" : "bg-cream/40"}`}
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={`/resorts/${resort.slug}`}
                        className="text-ink font-semibold hover:text-alpen-dk transition-colors inline-block py-1.5"
                      >
                        {resort.name}
                      </Link>
                      {/* The rating columns are hidden below md, so the phone row
                          carries the verdict with its name. Without scores that is
                          the conditions chip; its name wraps above it at 320px. */}
                      {hasScores && verdict ? (
                        <div className="mt-1 md:hidden">
                          <HeadlineBadge headline={verdict} align="start" conditionsRating={resort.cond_rating} />
                        </div>
                      ) : (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 md:hidden">
                          {!offSeason && <span className="pc-eyebrow" style={{ fontSize: 9.5 }}>{CONDITIONS_LABEL}</span>}
                          {ratingChip}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-bark hidden sm:table-cell">{resort.state}</td>
                    <td className="px-3 py-3 text-right">
                      <div data-testid="report-depth" className="inline-flex flex-col items-end">
                        <span
                          title={depth.label === "Base" ? depth.title : undefined}
                          className="text-ink font-bold tabular-nums whitespace-nowrap"
                        >
                          {depth.formatted}
                        </span>
                        {depth.value != null && depth.label !== "Base" && (
                          <span
                            title={depth.title}
                            className="font-mono text-[10px] font-normal uppercase tracking-[0.06em] text-bark whitespace-nowrap"
                          >
                            {depth.label}
                            {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
                          </span>
                        )}
                        {depth.value != null && depth.label === "Base" && depth.srNote && (
                          <span className="sr-only">{depth.srNote}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right">
                      <span className={`font-bold tabular-nums ${(snow.new_snow_24h ?? 0) >= 8 ? "text-alpen-dk" : "text-bark-dk"}`}>
                        {snow.new_snow_24h != null ? `${snow.new_snow_24h}″` : "—"}
                      </span>
                      {snow.new_snow_24h != null && isModelEstimate(snow.source) && <ModelBadge short className="block" />}
                    </td>
                    <td className="px-3 py-3 text-right hidden md:table-cell">
                      <span className="text-bark-dk tabular-nums">
                        {snow.new_snow_48h != null ? `${snow.new_snow_48h}″` : "—"}
                      </span>
                      {snow.new_snow_48h != null && isModelEstimate(snow.source) && <ModelBadge short className="block" />}
                    </td>
                    {hasTrails && (
                    <td className="px-3 py-3 text-right hidden md:table-cell">
                      <span className="text-ink tabular-nums">
                        {snow.trails_open != null && snow.trails_total != null
                          ? `${snow.trails_open}/${snow.trails_total}` : "—"}
                      </span>
                    </td>
                    )}
                    {hasLifts && (
                    <td className="px-3 py-3 text-right hidden lg:table-cell">
                      <span className="text-ink tabular-nums">
                        {snow.lifts_open != null && snow.lifts_total != null
                          ? `${snow.lifts_open}/${snow.lifts_total}` : "—"}
                      </span>
                    </td>
                    )}
                    {hasPctNormal && (
                    <td className="px-3 py-3 text-right hidden lg:table-cell">
                      {!offSeason && pct.pct != null ? (
                        <span className={`font-bold tabular-nums ${
                          pct.pct >= 110 ? "text-forest" :
                          pct.pct >= 90 ? "text-ink" :
                          pct.pct >= 70 ? "text-mustard-dk" : "text-alpen-dk"
                        }`}>
                          {pct.pct}%
                        </span>
                      ) : !offSeason && pctNote && pct.status !== "no_station" ? (
                        <span className="text-[11px] text-bark" title={pctNote.note}>{pctNote.short}</span>
                      ) : (
                        <span className="text-bark" title={offSeason ? undefined : pctNote?.note}>—</span>
                      )}
                    </td>
                    )}
                    {hasTrend && (
                    <td className="px-3 py-3 text-center hidden lg:table-cell">
                      {!offSeason && snow.trend_7d ? (
                        <span className={`text-sm font-bold ${
                          snow.trend_7d === "rising" ? "text-forest" :
                          snow.trend_7d === "falling" ? "text-alpen-dk" : "text-bark-dk"
                        }`}>
                          {snow.trend_7d === "rising" ? "↑" : snow.trend_7d === "falling" ? "↓" : "→"}
                        </span>
                      ) : (
                        <span className="text-bark">—</span>
                      )}
                    </td>
                    )}
                    {/* Beside a Snow Score the conditions rating is the second fact: a word, not a chip. */}
                    <td className="hidden md:table-cell px-3 py-3 text-center">
                      {!hasScores ? ratingChip : offSeason ? (
                        <span className="text-bark">—</span>
                      ) : (
                        <span className="text-bark-dk" title={conditionsTitle(resort.cond_rating)}>{ratingWord(resort.cond_rating)}</span>
                      )}
                    </td>
                    {hasScores && (
                    <td className="hidden md:table-cell px-3 py-3 text-center">
                      {verdict?.kind === "score" ? (
                        <>
                          <HeadlineChip headline={verdict} conditionsRating={resort.cond_rating} />
                          {verdict.status && (
                            <span className="mx-auto mt-1 block max-w-[7rem] text-balance text-[11px] leading-tight text-bark">{headlineStatusText(verdict.status)}</span>
                          )}
                        </>
                      ) : offSeason ? ratingChip : (
                        /* No usable score: the verdict is the conditions rating, so it names itself under this header. */
                        <span className="text-bark-dk" title={conditionsTitle(resort.cond_rating)}>{conditionsText(resort.cond_rating)}</span>
                      )}
                    </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {sorted.length === 0 && (
          <div className="text-center py-20 text-bark">
            <div className="text-4xl mb-3">❄️</div>
            <p className="text-lg font-medium text-bark-dk">{query.trim() || stateFilter !== "All" ? "No matching snow reports" : "No snow data available"}</p>
            <p className="text-sm mt-1">{query.trim() || stateFilter !== "All" ? "Try another search or clear your filters." : "Snow reports will appear once data starts flowing in."}</p>
            {(query.trim() || stateFilter !== "All") && <button type="button" onClick={() => { setQuery(""); setStateFilter("All"); }} className="mt-4 min-h-11 rounded-full border border-ink bg-cream-50 px-5 font-bold text-ink">Clear filters</button>}
          </div>
        )}
      </div>
    </div>
  );
}
