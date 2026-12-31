"use client";

import { useDepthTime } from "@/lib/use-depth-time";
import { hasFreshSnowForecast } from "@/lib/snow-forecast";
import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { Play, ArrowLeftRight, TrendingUp, TrendingDown, Minus, Snowflake, Sun, Thermometer, Heart } from "lucide-react";
import dynamic from "next/dynamic";
import { availableCameras } from "@/lib/cam-preview";
import { CardCameraPreview } from "./CardCameraPreview";
import type { ResortWithData, SnowTrend, SnowOutlook } from "@/lib/types";
import { isOffSeason, OFF_SEASON_COLOR } from "@/lib/map-utils";
import { headlineRating, type HeadlineScoreInput } from "@/lib/headline-rating";
import { isModelEstimate } from "@/lib/snow-source";
import { resortDepthDisplay } from "@/lib/depth-display";
import { HeadlineBadge } from "@/components/ui/Badge";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { publishablePctOfNormal } from "@/lib/resort-copy";
import { trackResortCardClick } from "@/lib/posthog";

const CamLightbox = dynamic(() => import("@/components/cam/CamLightbox").then(module => module.CamLightbox), { ssr: false });

// ── Trend indicator ──────────────────────────────────────────────────────────

const trendConfig: Record<SnowTrend, { icon: typeof TrendingUp; color: string; label: string }> = {
  rising:  { icon: TrendingUp,   color: "#3c5a3a", label: "Rising"  },
  stable:  { icon: Minus,        color: "#63482d", label: "Stable"  },
  falling: { icon: TrendingDown, color: "#a93f20", label: "Falling" },
};

function TrendBadge({ trend }: { trend: SnowTrend }) {
  const cfg = trendConfig[trend];
  const Icon = cfg.icon;
  return (
    <span className="inline-flex items-center gap-0.5" style={{ color: cfg.color }} title={`7-day trend: ${cfg.label}`} role="img" aria-label={`7-day trend: ${cfg.label}`}>
      <Icon size={13} strokeWidth={2.5} />
    </span>
  );
}

// ── Outlook indicator ────────────────────────────────────────────────────────

const outlookConfig: Record<SnowOutlook, { icon: typeof Snowflake; color: string; label: string }> = {
  more_snow:  { icon: Snowflake,  color: "#3c5a3a", label: "More snow" },
  stable:     { icon: Minus,      color: "#63482d", label: "Stable"    },
  warming:    { icon: Sun,        color: "#e2a740", label: "Warming"   },
  melt_risk:  { icon: Thermometer,color: "#a93f20", label: "Melt risk" },
};

// ── SummitResortCard (pc-cam-tile) ───────────────────────────────────────────

interface Props {
  resort: ResortWithData;
  /**
   * The resort's entry in the light score index (lib/headline-scores.ts). With
   * it the card's verdict is the Snow Score; without it, or with a score that
   * is not usable, the labelled conditions rating (lib/headline-rating.ts).
   */
  score?: HeadlineScoreInput | null;
  favorited?: boolean;
  onToggleFavorite?: () => void;
  onNavigate?: () => void;
  /**
   * Entrance animation. Only the first screenful of cards should
   * animate. It is a CSS keyframe that describes the start state only
   * ("enter-rise" in tailwind.config.ts), so the card is at its visible
   * resting style in the server HTML, without JS and under Reduce Motion.
   */
  animate?: boolean;
  /** Server render timestamp (ISO-8601) so official_depth freshness agrees between SSR and hydration. */
  nowIso?: string;
}

export function SummitResortCard({ resort, score, favorited, onToggleFavorite, onNavigate, animate = true, nowIso }: Props) {
  // Motion drives the hover lift only. `useReducedMotion()` is null/false
  // until after hydration, so nothing that decides whether the card is
  // visible may depend on it: the entrance is the CSS class below.
  const reducedMotion = useReducedMotion();
  const snow = resort.snow_report;
  const { forecastTime, serverNow, depthNow } = useDepthTime(nowIso);
  const depth = resortDepthDisplay(snow, depthNow);
  const snow24h = snow?.new_snow_24h ?? 0;
  const snow48h = snow?.new_snow_48h ?? 0;
  const trailsOpen = snow?.trails_open;
  const trailsTotal = snow?.trails_total;
  // No production feed writes trail counts (operator lift data lives in
  // operator_status, not snow_reports), so the Runs stat is hidden when the
  // count is unknown instead of printing a dash on every card (audit #16).
  const hasRuns = trailsOpen != null && trailsTotal != null;
  const cams = availableCameras(resort.cams);
  const router = useRouter();
  const [cameraIndex, setCameraIndex] = useState<number | null>(null);
  const closeCamera = useCallback(() => setCameraIndex(null), []);
  const openCamera = (id?: string) => { if (cams.length) setCameraIndex(Math.max(0, cams.findIndex(cam => cam.id === id))); };
  // Off-season (display heuristic, matches the map): a verdict is meaningless
  // in the local summer — show a neutral chip instead, whatever the score or
  // the rating engine says, and suppress fresh/snowing/trend/outlook/pctNormal
  // badges. Lazy-initialized so the impure new Date() runs once per mount, not
  // on every grid re-render.
  const [offSeason] = useState(() => isOffSeason(resort.lat, serverNow));
  const isFresh = !offSeason && snow24h >= 8;
  // The card's one verdict: the Snow Score, or the conditions rating for a
  // resort with no usable score. Null when it has neither.
  const headline = headlineRating(resort, score);
  const pctNormal = publishablePctOfNormal(snow, Boolean(resort.snotel_station_id));
  const trend = snow?.trend_7d as SnowTrend | null;
  const outlook = snow?.outlook as SnowOutlook | null;
  const hasSnowForecast = hasFreshSnowForecast(snow, forecastTime ?? NaN) && !offSeason;
  const hasIndicators = !offSeason && Boolean(trend || pctNormal != null || (outlook && outlook !== "stable"));

  return (
    <motion.div
      data-testid="resort-card" data-resort-slug={resort.slug}
      className={`group relative rounded-[18px] ${animate ? "motion-safe:animate-enter-rise" : ""}`}
      whileHover={reducedMotion ? undefined : { y: -4, x: -1 }}
      transition={{ duration: 0.15 }}
    >
      {/* Card paper — cream-50 bg, ink border, stamp shadow */}
      <div className="relative bg-cream-50 border-[1.5px] border-ink rounded-[18px]
        shadow-stamp group-hover:shadow-stamp-hover transition-shadow duration-150
        overflow-hidden">

        <CardCameraPreview key={cams.map(cam => `${cam.id}:${cam.embed_url}:${cam.youtube_id}`).join("|")} cams={cams} resortName={resort.name} onOpen={openCamera} />
        {onToggleFavorite && <button type="button" onClick={event => { event.currentTarget.focus(); onToggleFavorite(); }}
          aria-label={favorited ? `Remove ${resort.name} from favorites` : `Add ${resort.name} to favorites`}
          aria-pressed={Boolean(favorited)}
          className="absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full border border-ink bg-cream-50 text-ink shadow-stamp-sm focus-visible:ring-2 focus-visible:ring-alpen">
          <Heart size={17} className={favorited ? "text-alpen" : ""} fill={favorited ? "currentColor" : "none"} aria-hidden />
        </button>}

        {/* Main card link */}
        <Link
          href={`/resorts/${resort.slug}`}
          className="block px-5 pt-5 pb-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-alpen"
          onClick={() => trackResortCardClick(resort.name, resort.slug)}
          onNavigate={onNavigate}
        >
          <div className="relative space-y-3">
            {/* Eyebrow: state / region */}
            <div className="flex items-center gap-2 font-mono font-bold text-[10.5px] text-bark uppercase tracking-[0.14em]">
              <span className="px-2 py-0.5 bg-ink text-cream-50 rounded-full">
                {resort.state}
              </span>
              <span className="text-bark">{resort.region}</span>
            </div>

            {/* Resort name — Fraunces 900, tight */}
            <h3 className="font-display font-black text-[28px] leading-[0.95] tracking-[-0.02em] text-ink [overflow-wrap:anywhere]">
              {resort.name}
            </h3>

            {(isFresh || hasSnowForecast) && <span className="inline-flex items-center gap-1 rounded-full border border-alpen-dk bg-alpen-dk px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wide text-white"><Snowflake size={11} aria-hidden />{isFresh ? (isModelEstimate(snow?.source) ? "Fresh snow · est." : "Fresh snow") : "Snow forecast"}</span>}

            {/* Data strip — dashed bark rule top/bottom, mono numbers */}
            <div data-testid="resort-card-stats" className={`grid ${hasRuns ? "grid-cols-4" : "grid-cols-3"} gap-2 py-3 border-t border-b border-dashed border-bark/60`}>
              <div className="text-center">
                <div data-testid="card-depth" className={`font-mono font-bold ${depth.formatted.includes("–") ? "text-base sm:text-lg" : "text-lg"} text-ink tabular-nums whitespace-nowrap`}>{depth.formatted}</div>
                <div data-testid="card-depth-origin" title={depth.title} className="font-mono text-[10px] text-bark uppercase tracking-widest mt-0.5">
                  {depth.label}
                  {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
                </div>
              </div>
              <div className="text-center">
                <div className="font-mono font-bold text-lg text-ink tabular-nums">{snow?.new_snow_24h != null ? `${snow24h}″` : "—"}</div>
                <div className="font-mono text-[10px] text-bark uppercase tracking-widest mt-0.5">24H</div>
              </div>
              <div className="text-center">
                <div className="font-mono font-bold text-lg text-ink tabular-nums">{snow?.new_snow_48h != null ? `${snow48h}″` : "—"}</div>
                <div className="font-mono text-[10px] text-bark uppercase tracking-widest mt-0.5">48H</div>
              </div>
              {hasRuns && (
                <div className="text-center">
                  <div className="font-mono font-bold text-lg text-ink tabular-nums">
                    {`${trailsOpen}/${trailsTotal}`}
                  </div>
                  <div className="font-mono text-[10px] text-bark uppercase tracking-widest mt-0.5">Runs</div>
                </div>
              )}
            </div>

            {/* The verdict and the outlook. One chip: the badge names its
                system above it ("Snow Score", or "Conditions" for a resort
                with no usable score), adds the status a score counted, and
                keeps the conditions rating a scored card no longer shows in
                the chip's tooltip, or on a line under the chip when it
                outranks the score's word (components/ui/Badge.tsx). The row
                lines up on its bottom edge: the chip, or that line on the few
                cards that have it. The marks beside it sit in a box of the
                chip's height. */}
            <div className="flex items-end justify-between gap-2 pt-1">
              <div className="flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1">
                {offSeason ? (
                  /* border matches MapPopupCard/MapBottomSheet's off-season chip */
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full
                      border-[1.5px] border-ink font-bold text-[11.5px] tracking-[0.08em] uppercase text-ink"
                    style={{ backgroundColor: OFF_SEASON_COLOR }}
                  >
                    Off-season
                  </span>
                ) : headline ? (
                  <HeadlineBadge headline={headline} align="start" conditionsRating={resort.cond_rating} />
                ) : (
                  <span className="flex h-7 items-center text-bark text-xs">&mdash;</span>
                )}
                {hasIndicators && (
                  <div className="flex h-7 items-center gap-2">
                    {trend && <TrendBadge trend={trend} />}
                    {/* mustard-dk, not mustard: raw mustard is 1.74:1 on the cream
                        card — unreadable for an 11px readout. */}
                    {pctNormal != null && (
                      <span className={`font-mono font-bold text-[11px] tabular-nums ${pctNormal >= 110 ? "text-forest" : pctNormal >= 90 ? "text-bark-dk" : pctNormal >= 70 ? "text-mustard-dk" : "text-alpen-dk"}`}>
                        {pctNormal}%
                      </span>
                    )}
                    {outlook && outlook !== "stable" && (
                      <span title={outlookConfig[outlook].label} style={{ color: outlookConfig[outlook].color }} role="img" aria-label={outlookConfig[outlook].label}>
                        {(() => { const Icon = outlookConfig[outlook].icon; return <Icon size={13} strokeWidth={2.5} />; })()}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {isModelEstimate(snow?.source) && <span className="flex h-7 shrink-0 items-center"><ModelBadge /></span>}
            </div>
          </div>
        </Link>

        {/* Ghost compare button — separate link outside main card link */}
        <div className="grid grid-cols-[1fr_auto] gap-2 px-5 pb-5 pt-1">
          <button type="button" disabled={!cams.length} onClick={event => { event.currentTarget.focus(); openCamera(); }}
            className="flex min-h-11 items-center justify-center gap-2 rounded-full border-[1.5px] border-ink bg-alpen-dk px-4 text-sm font-bold text-white shadow-stamp-sm transition-colors hover:bg-ink disabled:bg-cream disabled:text-bark disabled:shadow-none focus-visible:ring-2 focus-visible:ring-alpen">
            <Play size={14} aria-hidden />{cams.length ? "Live look" : "No cameras yet"}
          </button>
          {/* A button, not an <a>: 24 crawlable `/compare?resorts=<slug>`
              links on the home page got those stubs indexed and ranking in
              place of the resort pages (SEO audit, Oct 13, 2026). The route
              is also noindex now, but a link crawlers never see is cheaper
              than one they have to be told to ignore. */}
          <button
            type="button"
            onClick={() => router.push(`/compare?resorts=${resort.slug}`)}
            aria-label={`Compare ${resort.name} with other resorts`}
            className="flex items-center justify-center gap-1.5 min-h-11 px-3 py-2 rounded-full
              border-[1.5px] border-ink/20 text-bark hover:text-ink hover:border-ink
              hover:bg-ink/5 transition-colors duration-150
              text-[12px] font-bold tracking-wide uppercase focus-visible:ring-2 focus-visible:ring-alpen"
          >
            <ArrowLeftRight size={12} strokeWidth={2.5} />
            Compare
          </button>
        </div>

      </div>
      {cameraIndex !== null && cams.length > 0 && <CamLightbox cams={cams} initialIndex={cameraIndex} resortSlug={resort.slug} resortName={resort.name} resortUrl={resort.cam_page_url || resort.website_url} onClose={closeCamera} />}
    </motion.div>
  );
}
