"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { X } from "lucide-react";
import { useForecastTime } from "@/lib/use-forecast-time";
import { hasFreshSnowForecast } from "@/lib/snow-forecast";
import type { ResortWithData, ConditionRating } from "@/lib/types";
import { isOffSeason, timeAgo, OFF_SEASON_COLOR } from "@/lib/map-utils";
import { CONDITIONS_LABEL, conditionsTitle } from "@/lib/rating-labels";
import { isModelEstimate } from "@/lib/snow-source";
import { isDropInEnabled, isDropInResort } from "@/lib/drop-in-flag";
const DropInLink = dynamic(() => import("@/components/drop-in/DropInLink"));
import MapCamPreview from "./MapCamPreview";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";

// Condition chip palette — matches MapPopupCard / ConditionBadge.
const conditionChip: Record<ConditionRating, string> = {
  great: "bg-great text-cream-50 border-forest-dk",
  good:  "bg-good text-cream-50 border-forest-dk",
  fair:  "bg-fair text-ink border-bark-dk",
  poor:  "bg-poor text-cream-50 border-bark-dk",
};

interface MapBottomSheetProps {
  resort: ResortWithData;
  onClose: () => void;
  onViewResort: (slug: string) => void;
}

// Mobile detail sheet — poster paper card sliding up from the bottom. The
// desktop equivalent is MapPopupCard; this mirrors its content and tokens so
// mobile users get the same on-brand treatment (it used to be legacy dark-theme
// tokens rendering only by the tailwind alias-layer coincidence).
export default function MapBottomSheet({
  resort,
  onClose,
  onViewResort,
}: MapBottomSheetProps) {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  useBodyScrollLock(!isDesktop);

  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const prevFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      prevFocus?.focus();
    };
  }, []);

  const snow = resort.snow_report;
  const forecastTime = useForecastTime();
  const camCount = resort.cams.length;
  const chipCls = conditionChip[resort.cond_rating] ?? "bg-cream-50 text-ink border-bark";
  const ratingLabel =
    resort.cond_rating.charAt(0).toUpperCase() + resort.cond_rating.slice(1);
  const offSeason = isOffSeason(resort.lat, new Date());
  const updated = timeAgo(snow?.updated_at);
  // Spelled out, not the "Model" mark: a phone has no hover for its tooltip.
  const sourceNote = isModelEstimate(snow?.source) ? "Model estimate" : null;

  const stats: { label: string; value: string; accent?: boolean }[] = [
    { label: "Base", value: snow?.base_depth != null ? `${snow.base_depth}"` : "—" },
    { label: "24h", value: snow?.new_snow_24h != null ? `${snow.new_snow_24h}"` : "—", accent: true },
    { label: "48h", value: snow?.new_snow_48h != null ? `${snow.new_snow_48h}"` : "—" },
    // No production feed writes trail counts: the stat is left out when the
    // count is unknown instead of showing a dash (audit #16).
    ...(snow?.trails_open != null && snow?.trails_total != null
      ? [{ label: "Trails", value: `${snow.trails_open}/${snow.trails_total}` }]
      : []),
  ];

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-ink/40 lg:hidden"
        onClick={onClose}
      />

      {/* Bottom sheet */}
      <div
        className="fixed bottom-0 left-0 right-0 z-50 lg:hidden animate-slide-up"
        role="dialog"
        aria-modal="true"
        aria-label={`${resort.name} conditions`}
      >
        <div className="bg-cream-50 border-t-[1.5px] border-ink rounded-t-[18px] px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] max-h-[80dvh] overflow-y-auto shadow-[0_-6px_20px_-8px_rgba(42,31,20,0.35)]">
          {/* Drag handle + Close */}
          <div className="relative flex justify-center items-center mb-2 min-h-8">
            <div className="w-10 h-1 bg-bark/40 rounded-full" />
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Close resort details"
              className="absolute right-0 top-1/2 -translate-y-1/2 min-h-11 min-w-11 -mr-2 inline-flex items-center justify-center rounded-full text-bark hover:text-ink transition-colors"
            >
              <X className="w-4 h-4" aria-hidden />
            </button>
          </div>

          {/* Header */}
          <div className="flex items-start justify-between gap-2 mb-4">
            <div className="min-w-0">
              <h3 className="font-display font-black text-ink text-[19px] leading-[1.05] tracking-[-0.01em]">
                {resort.name}
              </h3>
              <p className="font-mono text-bark text-[10.5px] uppercase tracking-[0.12em] mt-0.5">
                {resort.region} · {resort.state}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              {offSeason ? (
                <span
                  className="rounded-full border-[1.5px] border-ink px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] leading-tight text-ink"
                  style={{ backgroundColor: OFF_SEASON_COLOR }}
                >
                  Off-season
                </span>
              ) : (
                <>
                  {/* Caption: the word below is the conditions rating, not the Snow Score. */}
                  <span className="pc-eyebrow whitespace-nowrap" style={{ fontSize: 9.5 }}>{CONDITIONS_LABEL}</span>
                  <span
                    title={conditionsTitle(resort.cond_rating)}
                    className={`rounded-full border-[1.5px] px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] leading-tight ${chipCls}`}
                  >
                    {ratingLabel}
                  </span>
                </>
              )}
              {!offSeason && hasFreshSnowForecast(snow, forecastTime ?? NaN) && (
                <span className="inline-flex items-center gap-1 rounded-full border-[1.5px] border-ink bg-sky px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] leading-tight text-ink">
                  <span aria-hidden>❄</span> Snow forecast
                </span>
              )}
            </div>
          </div>

          {/* Snow stats — dashed bark rule strip */}
          <div className={`grid ${stats.length === 4 ? "grid-cols-4" : "grid-cols-3"} gap-2 py-3 border-t-[1.5px] border-b-[1.5px] border-dashed border-bark/60 mb-4`}>
            {stats.map((s) => (
              <div key={s.label} className="text-center">
                <p
                  className={`font-display font-black text-2xl leading-none tabular-nums ${
                    s.accent ? "text-alpen" : "text-ink"
                  }`}
                >
                  {s.value}
                </p>
                <p className="pc-eyebrow mt-1" style={{ fontSize: 9.5 }}>
                  {s.label}
                </p>
              </div>
            ))}
          </div>

          {/* Live cam glance — conditions + map + webcam in one view.
              key: full remount on resort switch — resets the internal `failed`
              state and re-busts the snapshot cache. */}
          <MapCamPreview
            key={resort.id}
            cams={resort.cams}
            resortName={resort.name}
            onClick={() => onViewResort(resort.slug)}
            className="mb-4"
          />

          {/* Drop In — pilot resorts only, above the standard actions so the
              existing View resort / Cams pair keeps its familiar shape. */}
          {isDropInEnabled() && isDropInResort(resort.slug) && (
            <DropInLink slug={resort.slug} variant="block" className="mb-3" />
          )}

          {/* Actions */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => onViewResort(resort.slug)}
              className="flex-1 px-4 py-2.5 min-h-11 rounded-full bg-ink text-cream-50 border-[1.5px] border-ink text-sm font-bold uppercase tracking-[0.06em] shadow-stamp-sm hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px] transition-[transform,box-shadow] duration-100"
            >
              View resort
            </button>
            <button
              onClick={() => onViewResort(resort.slug)}
              className="px-4 py-2.5 min-h-11 rounded-full bg-cream-50 text-ink border-[1.5px] border-ink text-sm font-bold uppercase tracking-[0.06em] shadow-stamp-sm hover:shadow-stamp hover:-translate-x-[1px] hover:-translate-y-[1px] transition-[transform,box-shadow] duration-100"
            >
              {camCount} {camCount === 1 ? "Cam" : "Cams"}
            </button>
          </div>

          {(updated || sourceNote) && (
            <p className="mt-3 text-center font-mono text-bark text-[10.5px] uppercase tracking-[0.1em]">
              {[updated ? `Updated ${updated}` : null, sourceNote].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
