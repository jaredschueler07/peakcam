"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { Header } from "@/components/layout/Header";
import { ConditionBadge } from "@/components/ui/Badge";
import { isOffSeason, OFF_SEASON_COLOR } from "@/lib/map-utils";
import { CONDITIONS_LABEL } from "@/lib/rating-labels";
import { matchesResortSearch } from "@/lib/resort-search";
import { recordBugAction } from "@/lib/bug-reports/client";
import { isModelEstimate } from "@/lib/snow-source";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { PCT_OF_NORMAL_NULL_COPY, compareNullsLast, displayedPctOfNormal, pctOfNormalStatus } from "@/lib/resort-copy";
import type { ResortWithData } from "@/lib/types";

type SortKey = "name" | "base" | "24h" | "48h" | "trails" | "lifts" | "conditions" | "pctNormal" | "trend";
type SortDir = "asc" | "desc";

const CONDITION_ORDER: Record<string, number> = {
    great: 0, good: 1, fair: 2, poor: 3,
  };

export function SnowReportPage({ resorts }: { resorts: ResortWithData[] }) {
  const [now] = useState(() => new Date());
  const [sortKey, setSortKey] = useState<SortKey>("base");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [stateFilter, setStateFilter] = useState("All");
  const [query, setQuery] = useState("");

  const states = useMemo(() => [...new Set(resorts.map((r) => r.state))].sort(), [resorts]);
  const hasPctNormal = useMemo(() => resorts.some(r => displayedPctOfNormal(r, now) != null), [resorts, now]);
  const hasTrend = useMemo(() => resorts.some(r => r.snow_report?.trend_7d != null), [resorts]);
  const hasTrails = useMemo(() => resorts.some(r => r.snow_report?.trails_open != null), [resorts]);
  const hasLifts = useMemo(() => resorts.some(r => r.snow_report?.lifts_open != null), [resorts]);

  const sorted = useMemo(() => {
    let list = resorts.filter((r) => r.snow_report && matchesResortSearch(r, query));
    if (stateFilter !== "All") list = list.filter((r) => r.state === stateFilter);

    return [...list].sort((a, b) => {
      const sa = a.snow_report!;
      const sb = b.snow_report!;
      let diff = 0;

      switch (sortKey) {
        case "name": diff = a.name.localeCompare(b.name); break;
        case "base": diff = (sa.base_depth ?? -1) - (sb.base_depth ?? -1); break;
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
        case "conditions": diff = (CONDITION_ORDER[a.cond_rating] ?? 99) - (CONDITION_ORDER[b.cond_rating] ?? 99); break;
      }

      return sortDir === "desc" ? -diff : diff;
    });
  }, [resorts, sortKey, sortDir, stateFilter, query, now]);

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
            <option value="base">Base depth</option><option value="24h">New snow: 24 hours</option><option value="48h">New snow: 48 hours</option><option value="conditions">Conditions</option><option value="name">Resort name</option>{hasTrails && <option value="trails">Open trails</option>}{hasLifts && <option value="lifts">Open lifts</option>}{hasPctNormal && <option value="pctNormal">Percent of normal</option>}{hasTrend && <option value="trend">Snow trend</option>}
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
                <th scope="col" className="hidden md:table-cell text-center px-3 py-3"><SortHeader label="Conditions" field="conditions" /></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((resort, i) => {
                const snow = resort.snow_report!;
                const offSeason = isOffSeason(resort.lat, now);
                // The publishable figure, or why there is none (lib/resort-copy.ts): the same rule as the API.
                const pct = pctOfNormalStatus(snow, Boolean(resort.snotel_station_id));
                const pctNote = pct.status === "published" ? undefined : PCT_OF_NORMAL_NULL_COPY[pct.status];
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
                      {isModelEstimate(snow.source) && <ModelBadge className="ml-1.5" />}
                      {/* The Conditions column is hidden below md, so the phone row
                          carries the name beside the chip; it wraps above it at 320px. */}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 md:hidden">
                        {!offSeason && <span className="pc-eyebrow" style={{ fontSize: 9.5 }}>{CONDITIONS_LABEL}</span>}
                        {ratingChip}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-bark hidden sm:table-cell">{resort.state}</td>
                    <td className="px-3 py-3 text-right">
                      <span className="text-ink font-bold tabular-nums">
                        {snow.base_depth != null ? `${snow.base_depth}″` : "—"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right">
                      <span className={`font-bold tabular-nums ${(snow.new_snow_24h ?? 0) >= 8 ? "text-alpen-dk" : "text-bark-dk"}`}>
                        {snow.new_snow_24h != null ? `${snow.new_snow_24h}″` : "—"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right hidden md:table-cell">
                      <span className="text-bark-dk tabular-nums">
                        {snow.new_snow_48h != null ? `${snow.new_snow_48h}″` : "—"}
                      </span>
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
                    <td className="hidden md:table-cell px-3 py-3 text-center">
                      {ratingChip}
                    </td>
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
