"use client";

import { hasFreshSnowForecast } from "@/lib/snow-forecast";
import type { MouseEvent } from "react";
import type { ResortWithData } from "@/lib/types";
import { headlineRating, type HeadlineScoreIndex } from "@/lib/headline-rating";
import { isOffSeason, timeAgo, OFF_SEASON_COLOR } from "@/lib/map-utils";
import { isModelEstimate } from "@/lib/snow-source";
import { useDepthTime } from "@/lib/use-depth-time";
import { resortDepthDisplay } from "@/lib/depth-display";
import { HeadlineBadge } from "@/components/ui/Badge";
import { ModelBadge } from "@/components/ui/ModelBadge";
import dynamic from "next/dynamic";
import { isDropInEnabled, isDropInResort } from "@/lib/drop-in-flag";
const DropInLink = dynamic(() => import("@/components/drop-in/DropInLink"));
import MapCamPreview from "./MapCamPreview";

interface MapPopupCardProps {
  resort: ResortWithData;
  /**
   * Today's light Snow Scores keyed by resort id (the map's `headlineScores`).
   * With a usable score for this resort the card's verdict is the Snow Score;
   * without one, or without the index, it is the conditions rating.
   */
  headlineScores?: HeadlineScoreIndex;
  onViewResort?: (slug: string) => void;
}

// Poster popup — paper bg is applied by the wrapping maplibregl popup CSS in globals.css
export default function MapPopupCard({ resort, headlineScores, onViewResort }: MapPopupCardProps) {
  const snow = resort.snow_report;
  const { forecastTime, depthNow } = useDepthTime();
  const depth = resortDepthDisplay(snow, depthNow);
  // The one verdict, the same one the pin and the resort's card show.
  const headline = headlineRating(resort, headlineScores?.[resort.id]);

  const resortHref = `/resorts/${resort.slug}`;
  const updated = timeAgo(snow?.updated_at);
  const offSeason = isOffSeason(resort.lat, new Date());
  // No production feed writes trail counts: the stat is left out when the
  // count is unknown instead of showing a dash (audit #16).
  const hasTrails = snow?.trails_open != null && snow?.trails_total != null;

  // Prefer SPA navigation when the parent provides it (/map uses next/router);
  // otherwise the anchor's href handles a normal navigation. Let modifier /
  // middle clicks fall through to the browser so "open in new tab/window"
  // still works — only intercept a plain left click.
  const handleNav = (e: MouseEvent<HTMLAnchorElement>) => {
    if (
      onViewResort &&
      e.button === 0 &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey
    ) {
      e.preventDefault();
      onViewResort(resort.slug);
    }
  };

  return (
    <div className="min-w-[240px] cursor-default">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h3 className="font-display font-black text-ink text-[17px] leading-[1.05] tracking-[-0.01em]">
            <a href={resortHref} onClick={handleNav} className="hover:text-alpen transition-colors">
              {resort.name}
            </a>
          </h3>
          <p className="font-mono text-bark text-[10.5px] uppercase tracking-[0.12em] mt-0.5">
            {resort.region} · {resort.state}
          </p>
        </div>
        {/* pr-1.5 keeps the caption clear of the popup's close button (globals.css: 8px in from the corner). */}
        <div className="flex shrink-0 flex-col items-end gap-1 pr-1.5">
          {offSeason ? (
            /* Neutral bark pill — matches the off-season map marker; the rating
               engine's "poor" is meaningless in the local summer. */
            <span
              className="rounded-full border-[1.5px] border-ink px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.08em] leading-tight text-ink"
              style={{ backgroundColor: OFF_SEASON_COLOR }}
            >
              Off-season
            </span>
          ) : headline ? (
            /* Captioned with its system; the conditions rating is in the tooltip, and under the chip when it is ahead of the score. */
            <HeadlineBadge headline={headline} conditionsRating={resort.cond_rating} />
          ) : null}
          {!offSeason && hasFreshSnowForecast(snow, forecastTime ?? NaN) && (
            /* pale "sky/snow" pill, ink text — deliberately NOT a rating hue
               so it never collides with the forest "great" chip above it. */
            <span className="inline-flex items-center gap-1 rounded-full border-[1.5px] border-ink bg-sky px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] leading-tight text-ink">
              <span aria-hidden>❄</span> Snow forecast
            </span>
          )}
        </div>
      </div>

      {/* Snow stats — dashed bark rule strip */}
      <div className={`grid ${hasTrails ? "grid-cols-3" : "grid-cols-2"} gap-2 py-2 border-t-[1.5px] border-b-[1.5px] border-dashed border-bark/60 mb-3`}>
        <div className="text-center">
          <p className="font-display font-black text-ink text-xl leading-none tabular-nums">
            {depth.formatted}
          </p>
          <p title={depth.title} className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>
            {depth.label}
            {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
          </p>
        </div>
        <div className="text-center">
          <p className="font-display font-black text-alpen text-xl leading-none tabular-nums">
            {snow?.new_snow_24h != null ? `${snow.new_snow_24h}″` : "—"}
          </p>
          <p className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>24h</p>
        </div>
        {hasTrails && (
          <div className="text-center">
            <p className="font-display font-black text-ink text-xl leading-none tabular-nums">
              {`${snow?.trails_open}/${snow?.trails_total}`}
            </p>
            <p className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>Trails</p>
          </div>
        )}
      </div>

      {/* Live cam glance — conditions + map + webcam in one view.
          key: full remount on resort switch — resets the internal `failed`
          state (a broken cam on resort A must not suppress resort B's
          preview) and re-busts the snapshot cache. */}
      <MapCamPreview
        key={resort.id}
        cams={resort.cams}
        resortName={resort.name}
        onClick={() => (onViewResort ? onViewResort(resort.slug) : (window.location.href = resortHref))}
        className="mb-3"
      />

      {/* Drop In — pilot resorts only. Its own row so it never competes with
          the "View resort" link for the footer's attention. */}
      {isDropInEnabled() && isDropInResort(resort.slug) && (
        <DropInLink slug={resort.slug} variant="pill" className="mb-3" />
      )}

      {/* Footer */}
      <div className="flex items-center justify-between">
        <span className="font-mono text-bark text-[11px] uppercase tracking-[0.1em]">
          {resort.cams.length} cam{resort.cams.length !== 1 ? "s" : ""}
          {updated && <> · Updated {updated}</>}
          {isModelEstimate(snow?.source) && <> · <ModelBadge /></>}
        </span>
        <a
          href={resortHref}
          onClick={handleNav}
          className="text-alpen-dk text-[12px] font-bold hover:text-alpen transition-colors uppercase tracking-[0.06em] cursor-pointer inline-flex items-center py-2 pointer-coarse:min-h-11"
        >
          View resort &rarr;
        </a>
      </div>
    </div>
  );
}
