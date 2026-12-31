"use client";

import { useState, useEffect, useRef } from "react";
import type { HeadlineKind } from "@/lib/headline-rating";
import { MODEL_MARKER_PREFIX, type MapMetric } from "@/lib/map-utils";
import { CONDITIONS_RATING_LABEL, SNOW_SCORE_LABEL } from "@/lib/rating-labels";

// Categorical rating swatches — matches MapView marker colors.
const RATING_ITEMS = [
  { color: "#3c5a3a", label: "Great" },       // pc-forest
  { color: "#5a753c", label: "Good" },        // pc-good (moss)
  { color: "#e2a740", label: "Fair" },        // pc-mustard
  { color: "#a93f20", label: "Poor" },        // pc-alpen-dk
] as const;
const OFF_SEASON = { color: "#b59b74", label: "Off-season" }; // neutral bark

// The Snow Scores each word covers: lib/score.ts SCORE_RATING_LADDER (great
// from 75, good from 55, fair from 35). Literals, because a client component
// must not import lib/score.ts; tests/map-headline.test.ts fails if they drift.
const SCORE_RANGES: Record<string, string> = {
  Great: "75–100",
  Good: "55–74",
  Fair: "35–54",
  Poor: "0–34",
};

// Sequential ramp legend — mirrors MapView's METRIC_RAMP + RAMP_LIGHT..DARK.
const RAMP_CSS = "linear-gradient(90deg, #dbe6d4, #1f3322)";
const METRIC_LEGEND: Record<
  Exclude<MapMetric, "headline">,
  { title: string; max: string }
> = {
  baseDepth: { title: "Base depth", max: "100″+" },
  snow24h: { title: "24h snow", max: "20″+" },
};

interface MapLegendProps {
  metric: MapMetric;
  /**
   * Which system the map's verdicts come from (MapView: headlineBasis of the
   * page's scores): the Snow Score, or the conditions rating when no resort
   * has a score. It heads the rating swatches and the cluster key.
   */
  basis?: HeadlineKind;
  /** Some in-season pin has no Snow Score while others do: the verdict mode explains its word. */
  unscoredPins?: boolean;
}

/**
 * The open legend's content: what a pin's colour means in the current mode,
 * and what a cluster's colour means in every mode (clusters are painted by
 * rating whatever the pins show; MapView clusterProperties).
 */
export function MapLegendKey({ metric, basis = "conditions", unscoredPins = false }: MapLegendProps) {
  // Narrow the metric so the sequential-legend lookup is type-safe.
  const seq = metric !== "headline" ? METRIC_LEGEND[metric] : null;
  const system = basis === "score" ? SNOW_SCORE_LABEL : CONDITIONS_RATING_LABEL;

  return (
    <>
      {seq ? (
        // Sequential ramp: gradient bar + endpoints, plus the off-season swatch.
        <div className="flex flex-col gap-2">
          <div className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
            {seq.title}
          </div>
          <div
            className="w-40 h-3 rounded-full border-[1.5px] border-ink"
            style={{ background: RAMP_CSS }}
          />
          <div className="flex justify-between font-mono text-[10px] text-bark tabular-nums">
            <span>0″</span>
            <span>{seq.max}</span>
          </div>
          <div className="flex items-center gap-2 pt-1.5 border-t-[1.5px] border-dashed border-bark/50">
            <span
              className="inline-block w-3 h-3 rounded-full shrink-0 border-[1.5px] border-ink"
              style={{ backgroundColor: OFF_SEASON.color }}
            />
            <span className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
              {OFF_SEASON.label}
            </span>
          </div>
          {/* Markers print this before a weather-model number (MapView textFieldExpr). */}
          <div className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
            {MODEL_MARKER_PREFIX} model estimate
          </div>
        </div>
      ) : (
        // Categorical rating swatches, headed by the system they belong to. A
        // Snow Score pin prints its number, so each word carries its range.
        <div className="flex flex-col gap-1.5" data-testid="map-legend-ratings">
          <div className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
            {system}
          </div>
          {[...RATING_ITEMS, OFF_SEASON].map(({ color, label }) => (
            <div key={label} className="flex items-center gap-2">
              <span
                className="inline-block w-3 h-3 rounded-full shrink-0 border-[1.5px] border-ink"
                style={{ backgroundColor: color }}
              />
              <span className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
                {label}
              </span>
              {basis === "score" && SCORE_RANGES[label] && (
                <span className="ml-auto pl-3 font-mono text-[10px] text-bark tabular-nums">{SCORE_RANGES[label]}</span>
              )}
            </div>
          ))}
          {unscoredPins && (
            <p className="max-w-40 text-[11px] leading-snug text-bark" data-testid="map-legend-unscored">
              A word in place of a number: no {SNOW_SCORE_LABEL} yet, so the pin shows the conditions rating.
            </p>
          )}
        </div>
      )}

      {/* Cluster key. In a ramp mode the four rating colours are on the map
          only as clusters, so the swatches are repeated here. */}
      <div className="mt-2 flex flex-col gap-1.5 border-t-[1.5px] border-dashed border-bark/50 pt-2" data-testid="map-legend-clusters">
        <div className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
          Clusters · {system}
        </div>
        {seq && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-1">
            {RATING_ITEMS.map(({ color, label }) => (
              <div key={label} className="flex items-center gap-2">
                <span
                  className="inline-block w-3 h-3 rounded-full shrink-0 border-[1.5px] border-ink"
                  style={{ backgroundColor: color }}
                />
                <span className="font-mono font-bold text-[11px] text-ink uppercase tracking-[0.1em]">
                  {label}
                </span>
              </div>
            ))}
          </div>
        )}
        <p className="max-w-40 text-[11px] leading-snug text-bark">
          The number on a cluster is how many resorts it holds. Its color is their most common rating; a tie goes to the better one.
        </p>
      </div>
    </>
  );
}

export default function MapLegend({ metric, basis = "conditions", unscoredPins = false }: MapLegendProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="absolute bottom-12 right-3 z-20 max-w-[calc(100%_-_1.5rem)] pointer-coarse:bottom-16">
      <div className={open ? "rounded-[14px] border-[1.5px] border-ink bg-cream-50 p-3 shadow-stamp" : undefined}>
        <button ref={button} type="button" aria-expanded={open}
          onClick={() => setOpen(value => !value)}
          className={open
            ? "pc-eyebrow mb-2 min-h-11 min-w-11 py-1 text-left text-bark hover:text-ink"
            : "bg-cream-50 border-[1.5px] border-ink rounded-full px-3 py-1.5 pointer-coarse:min-h-11 pointer-coarse:px-4 text-ink text-[11px] font-bold uppercase tracking-[0.14em] shadow-stamp-sm hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px] transition-[transform,box-shadow] duration-100"}
        >
          <span className="flex items-center gap-1.5">
            <svg width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden>
              <circle cx="3" cy="3" r="2" fill="#3c5a3a" stroke="#2a1f14" strokeWidth="0.75" />
              <circle cx="9" cy="3" r="2" fill="#5a753c" stroke="#2a1f14" strokeWidth="0.75" />
              <circle cx="3" cy="9" r="2" fill="#e2a740" stroke="#2a1f14" strokeWidth="0.75" />
              <circle cx="9" cy="9" r="2" fill="#a93f20" stroke="#2a1f14" strokeWidth="0.75" />
            </svg>
            Legend{open && <span aria-hidden>×</span>}
          </span>
        </button>
        {open && (
          <div className="max-h-[min(40dvh,20rem)] overflow-y-auto overscroll-contain sm:max-h-[min(50dvh,20rem)]" tabIndex={0} role="region" aria-label="Map legend">
            <MapLegendKey metric={metric} basis={basis} unscoredPins={unscoredPins} />
          </div>
        )}
      </div>
    </div>
  );
}
