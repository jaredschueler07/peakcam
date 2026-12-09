"use client";

import { ModelBadge } from "@/components/ui/ModelBadge";
import type { PowderTickerRow } from "@/lib/powder-ticker";

interface PowderTickerProps {
  /** lib/powder-ticker.ts powderTickerRows: the same list the "Pow Day" banner shows. */
  rows: PowderTickerRow[];
}

// Poster ticker: ink bar, alpen eyebrow, mono data. The label says what the
// number is (new snow in the report's last 24 h), never "live": a snow report
// is hours old, and a weather-model row carries "est." after its number.
// Alpen text on the bar is alpen-50, the on-ink tint (4.70:1 on ink; bright
// alpen is 4.06:1). The dots are not text and stay bright alpen.
export function PowderTicker({ rows }: PowderTickerProps) {
  if (rows.length === 0) return null;

  return (
    <div className="relative bg-ink text-cream-50 border-y-[1.5px] border-ink py-3 overflow-hidden">
      <div className="flex items-center gap-8">
        {/* Pow day label */}
        <div className="flex items-center gap-3 px-6 shrink-0">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2 w-2">
              <span className="motion-safe:animate-ping absolute inline-flex h-full w-full rounded-full bg-alpen opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-alpen" />
            </span>
            <span className="font-display font-black italic text-[18px] text-alpen-50 tracking-[-0.01em]">
              Pow day
            </span>
            <span className="font-mono font-bold text-[10px] uppercase tracking-[0.18em] text-cream-50/70">
              · last 24 h
            </span>
          </div>
        </div>

        {/* Scrolling ticker — duplicated for seamless loop */}
        <div className="flex-1 overflow-hidden">
          <div className="flex gap-6 whitespace-nowrap motion-safe:animate-ticker motion-reduce:flex-wrap motion-reduce:whitespace-normal">
            {[...rows, ...rows].map((row, index) => (
              /* The second copy only closes the marquee loop: hidden from screen
                 readers, and not displayed under Reduce Motion, where the row
                 wraps instead of scrolling and both copies would be on screen. */
              <div key={index} aria-hidden={index >= rows.length ? true : undefined} className={`flex items-center gap-2 shrink-0${index >= rows.length ? " motion-reduce:hidden" : ""}`}>
                <span aria-hidden className="text-alpen-50 text-lg leading-none">&#10052;</span>
                <span className="font-semibold text-cream-50 text-[14px] uppercase">{row.name}</span>
                <span className="font-mono font-bold text-alpen-50 text-[13px] tabular-nums">
                  +{row.snow24h}″
                </span>
                {row.modelEstimate && <ModelBadge short tone="cream" />}
                <span className="font-mono text-cream-50/40 text-[11px]">·</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
