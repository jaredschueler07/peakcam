import Link from "next/link";
import type { HubResortStat, HubSummary, HubTopScore } from "@/lib/hubs";
import { headlineStatusText } from "@/lib/rating-labels";
import { isModelEstimate } from "@/lib/snow-source";
import { depthDisplay } from "@/lib/depth-display";
import { HeadlineChip } from "@/components/ui/Badge";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { formatUtcDate } from "@/lib/format-date";
import { HubRatingPill } from "./HubRatingPill";

interface Props {
  summary: HubSummary;
  /** With resort reports the latest timestamp can refer to an observation, not a telemetry sync. */
  syncLabel: string;
  offSeason: boolean;
  /** lib/hubs.ts hubTopScore. Null or absent (no resort here has a usable score): the tile is "Best conditions". */
  topScore?: HubTopScore | null;
}

const stat = "min-w-0 rounded-[18px] border-[1.5px] border-ink bg-cream-50 px-4 py-3 shadow-stamp-sm";
const big = "font-display text-2xl font-black leading-none text-ink";
const resortLink = "mt-1 block truncate text-sm font-bold text-forest underline-offset-2 hover:underline";

function ResortStat({
  value,
  name,
  slug,
  source,
  resortDepth,
  empty,
  showDepthOrigin = false,
}: {
  value: number | null;
  name?: string;
  slug?: string;
  source?: HubResortStat["source"];
  resortDepth?: HubResortStat["depth"];
  empty: string;
  showDepthOrigin?: boolean;
}) {
  const depth = showDepthOrigin ? resortDepth ?? depthDisplay(value, source) : null;
  if ((depth ? depth.value : value) == null || !slug) return <span className="text-sm text-bark">{empty}</span>;
  return (
    <>
      <span className={`${big} whitespace-nowrap`}>{depth ? depth.formatted : `${value}″`}</span>
      {depth ? (
        <>
          {" "}
          <span
            title={depth.title}
            className="font-mono text-[10px] uppercase tracking-[0.08em] text-bark"
          >
            {depth.label}
            {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
          </span>
        </>
      ) : (
        isModelEstimate(source) && <>{" "}<ModelBadge /></>
      )}
      <Link href={`/resorts/${slug}`} className={resortLink}>
        {name}
      </Link>
    </>
  );
}

/**
 * The current numbers above the table, server-rendered from the same rows the
 * table uses so the two can never disagree. The timestamp is a `<time>` with
 * the ISO in `dateTime` and a deterministic UTC date as its text — this page
 * has no client render to upgrade it in, and a locale string here would differ
 * between the ISR server and a browser (see lib/format-date.ts).
 */
export function HubSummaryStrip({ summary, syncLabel, offSeason, topScore = null }: Props) {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-5" aria-label="Summary">
      <div className={stat}>
        <dt className="pc-eyebrow">Resorts tracked</dt>
        <dd className={`mt-1.5 ${big}`}>{summary.count}</dd>
      </div>
      <div className={stat}>
        <dt className="pc-eyebrow">Deepest base</dt>
        <dd className="mt-1.5">
          <ResortStat
            value={summary.deepestBase?.value ?? null}
            name={summary.deepestBase?.name}
            slug={summary.deepestBase?.slug}
            source={summary.deepestBase?.source}
            resortDepth={summary.deepestBase?.depth}
            empty={offSeason ? "Off-season · no base" : "No base reported"}
            showDepthOrigin
          />
        </dd>
      </div>
      <div className={stat}>
        <dt className="pc-eyebrow">Most new snow · 24h</dt>
        <dd className="mt-1.5">
          <ResortStat
            value={summary.mostNewSnow24h?.value ?? null}
            name={summary.mostNewSnow24h?.name}
            slug={summary.mostNewSnow24h?.slug}
            source={summary.mostNewSnow24h?.source}
            empty="Nothing in the last 24h"
          />
        </dd>
      </div>
      {topScore && !offSeason ? (
        <div className={stat}>
          <dt className="pc-eyebrow">Top Snow Score</dt>
          <dd className="mt-2">
            <HeadlineChip headline={topScore.headline} conditionsRating={topScore.conditionsRating} />
            {topScore.headline.status && <span className="mt-1 block text-xs text-bark">{headlineStatusText(topScore.headline.status)}</span>}
            <Link href={`/resorts/${topScore.slug}`} className={resortLink}>
              {topScore.name}
            </Link>
          </dd>
        </div>
      ) : (
        <div className={stat}>
          <dt className="pc-eyebrow">Best conditions</dt>
          <dd className="mt-2">
            <HubRatingPill rating={summary.bestRating} offSeason={offSeason} size="md" />
          </dd>
        </div>
      )}
      <div className={stat}>
        <dt className="pc-eyebrow">{syncLabel}</dt>
        <dd className="mt-1.5 font-mono text-sm font-bold text-ink">
          {summary.newestReportAt ? (
            <time dateTime={summary.newestReportAt}>{formatUtcDate(summary.newestReportAt)}</time>
          ) : (
            <span aria-label="No report yet">—</span>
          )}
        </dd>
      </div>
    </dl>
  );
}
