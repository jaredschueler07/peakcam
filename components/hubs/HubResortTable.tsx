import Link from "next/link";
import type { ResortWithData } from "@/lib/types";
import { headlineRating, type HeadlineKind, type HeadlineScoreIndex, type HeadlineScoreInput } from "@/lib/headline-rating";
import { isOffSeason } from "@/lib/map-utils";
import { regionHubPath, slugifyHub, stateHubPath, stateLabel } from "@/lib/hubs";
import { hasOpenLifts, hubDisplayRating, liftsCellLabel, liftsCellText, liftsFootnote, liftsMobileText, opensToday, type HubLiftsIndex } from "@/lib/hub-lifts";
import { conditionsText, headlineCaption, headlineStatusText } from "@/lib/rating-labels";
import { isModelEstimate } from "@/lib/snow-source";
import { resortDepthDisplay, visibleBaseDepth } from "@/lib/depth-display";
import { HeadlineChip } from "@/components/ui/Badge";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { HubRatingPill } from "./HubRatingPill";
import { OpenPerFeedChip } from "./OpenPerFeedChip";

interface Props {
  /** Already in display order — lib/hub-copy.ts sortHubTable (base desc, then name). */
  resorts: ResortWithData[];
  /** State hubs show each resort's region; region hubs (whose region is the page) show the state. */
  placeColumn: "region" | "state";
  /** Region slugs that have a hub page of their own, so a region cell can link to it. */
  linkedRegionSlugs: ReadonlySet<string>;
  /** One clock read per render, shared with the strip and the prose. */
  now: Date;
  /** Current operator lift counts by resort id (lib/hub-lifts.ts); absent rows show a dash. */
  lifts?: HubLiftsIndex;
  /** The page's light Snow Score index (lib/headline-scores.ts). Empty or absent: the last column is the conditions rating. */
  scores?: HeadlineScoreIndex;
}

const num = "font-mono text-[13px] font-bold tabular-nums";
// The same three tracks align the mobile header and every first line. The
// second line holds the camera link and rating, in the same DOM reading order.
const compactRow = "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_4.75rem_3rem] max-sm:items-start max-sm:gap-y-1 max-sm:px-3 max-sm:py-3 max-sm:[&>*]:p-0";

function Inches({
  value,
  formatted,
  strong = false,
  label,
  title,
  srNote,
}: {
  value: number | null | undefined;
  formatted?: string;
  strong?: boolean;
  label?: string;
  title?: string;
  srNote?: string;
}) {
  if (value == null) {
    return (
      <span aria-label={title ?? "No reading"} title={title} className={`${num} text-bark`}>
        {label === "Stale" ? "Stale" : "—"}
      </span>
    );
  }
  return (
    <span className={`${num} ${strong && value > 0 ? "text-ink" : "text-bark-dk"}`}>
      {formatted ?? `${value}″`}
      {label && (
        <span title={title} className="max-sm:block sm:ml-1 font-mono text-[10px] font-normal uppercase tracking-[0.06em] text-bark">
          {label}
          {srNote && <span className="sr-only">{srNote}</span>}
        </span>
      )}
    </span>
  );
}

function PlaceCell({ resort, placeColumn, linkedRegionSlugs }: Pick<Props, "placeColumn" | "linkedRegionSlugs"> & { resort: ResortWithData }) {
  if (placeColumn === "state") {
    return (
      <Link href={stateHubPath(resort.state)} className="text-bark underline-offset-2 hover:text-ink hover:underline">
        {stateLabel(resort.state)}
      </Link>
    );
  }
  const region = (resort.region ?? "").trim();
  if (!region) return <span className="text-bark">—</span>;
  if (!linkedRegionSlugs.has(slugifyHub(region))) return <span className="text-bark">{region}</span>;
  return (
    <Link href={regionHubPath(region)} className="text-bark underline-offset-2 hover:text-ink hover:underline">
      {region}
    </Link>
  );
}

/**
 * The row's one verdict under the column's header. Under "Snow Score" a resort
 * with no usable score says which other rating it shows, as text, so the
 * column's chips are all scores. A row with no base depth has no conditions
 * rating to show (hubDisplayRating); its score, when it has one, stands.
 */
function VerdictCell({ resort, score, basis, offSeason }: { resort: ResortWithData; score?: HeadlineScoreInput; basis: HeadlineKind; offSeason: boolean }) {
  const rating = hubDisplayRating(resort.cond_rating, visibleBaseDepth(resort.snow_report));
  const headline = offSeason ? null : headlineRating({ cond_rating: rating }, score);
  // On phones the first-line headings stay over the snow columns. Name
  // the second-line badge in place without relabelling a fallback as a score.
  const caption = (
    <span aria-hidden="true" className="mb-0.5 block font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-bark sm:hidden">
      {headlineCaption(basis)}
    </span>
  );
  if (offSeason || basis === "conditions") return <>{caption}<HubRatingPill rating={rating} offSeason={offSeason} /></>;
  if (headline?.kind === "conditions") {
    return <span className="text-xs text-bark-dk sm:whitespace-nowrap">{conditionsText(headline.rating)}</span>;
  }
  if (!headline) {
    return (
      <>
        {caption}
        <span aria-label="No Snow Score yet" className="font-mono text-[13px] text-bark">—</span>
      </>
    );
  }
  return (
    <>
      {caption}
      <HeadlineChip headline={headline} conditionsRating={rating} />
      {headline.status && <span className="mt-1 block text-xs text-bark">{headlineStatusText(headline.status)}</span>}
    </>
  );
}

/**
 * Every resort in the hub, one row each. A Server Component: the order is
 * decided once per ISR render, there is nothing to hydrate, and the rows are
 * what crawlers index. No sort controls on purpose — the sortable version of
 * this table is /snow-report; this one exists to rank a place.
 */
export function HubResortTable({ resorts, placeColumn, linkedRegionSlugs, now, lifts = {}, scores = {} }: Props) {
  const liftsNote = liftsFootnote(resorts.map((r) => lifts[r.id]));
  // The column is headed by the system its verdicts come from: the Snow Score once any in-season row has one.
  const basis: HeadlineKind = resorts.some((r) => !isOffSeason(r.lat, now) && headlineRating(r, scores[r.id])?.kind === "score") ? "score" : "conditions";
  return (
    <>
    {/* Keep absolutely positioned screen reader notes inside the scrollable table. */}
    <div role="region" aria-label="Resort conditions and cameras" tabIndex={0} className="relative overflow-x-auto rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp">
      {/* Preserve table semantics in browsers that drop them for CSS grids. */}
      <table role="table" className="w-full text-left text-sm max-sm:block sm:min-w-[34rem]">
        <thead role="rowgroup" className="max-sm:block">
          <tr role="row" className={`${compactRow} border-b border-ink/15`}>
            <th role="columnheader" scope="col" className="pc-eyebrow px-4 py-3">
              Resort
            </th>
            <th role="columnheader" scope="col" className="pc-eyebrow hidden px-3 py-3 md:table-cell">
              {placeColumn === "state" ? "State" : "Region"}
            </th>
            <th role="columnheader" scope="col" className="pc-eyebrow px-3 py-3 text-right">
              Base
            </th>
            <th role="columnheader" scope="col" className="pc-eyebrow px-3 py-3 text-right">
              24h
            </th>
            <th role="columnheader" scope="col" className="pc-eyebrow hidden px-3 py-3 text-right sm:table-cell">
              Lifts
            </th>
            <th role="columnheader" scope="col" className="pc-eyebrow max-sm:sr-only px-3 py-3 text-right">
              Cams
            </th>
            <th role="columnheader" scope="col" className="pc-eyebrow max-sm:sr-only px-4 py-3 text-right">
              {headlineCaption(basis)}
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="divide-y divide-ink/10 max-sm:block">
          {resorts.map((resort) => {
            const snow = resort.snow_report;
            const base = resortDepthDisplay(snow, now);
            const cams = resort.cams.filter((cam) => cam.is_active).length;
            const resortLifts = lifts[resort.id];
            return (
              <tr key={resort.id} role="row" className={compactRow}>
                <td role="cell" className="px-4 py-3 max-sm:[overflow-wrap:anywhere]">
                  <Link href={`/resorts/${resort.slug}`} className="font-bold text-ink underline-offset-2 hover:underline">
                    {resort.name}
                  </Link>
                  {/* The 24h figure can still be a model estimate alongside a resort-reported depth. */}
                  {base.label !== "Resort" && isModelEstimate(snow?.source) && <>{" "}<ModelBadge /></>}
                  {resortLifts && (hasOpenLifts(resortLifts) || opensToday(resortLifts)) && (
                    <>
                      {" "}
                      <OpenPerFeedChip label={liftsCellLabel(resortLifts, resort.name)} variant={opensToday(resortLifts) ? "opens-today" : "open"} />
                      <span className={`block text-xs font-bold sm:hidden ${opensToday(resortLifts) ? "text-bark" : "text-forest-dk"}`}>{liftsMobileText(resortLifts)}</span>
                    </>
                  )}
                  <span className="block text-xs text-bark md:hidden">
                    {placeColumn === "state" ? stateLabel(resort.state) : resort.region}
                  </span>
                </td>
                <td role="cell" className="hidden px-3 py-3 md:table-cell">
                  <PlaceCell resort={resort} placeColumn={placeColumn} linkedRegionSlugs={linkedRegionSlugs} />
                </td>
                <td role="cell" className="whitespace-nowrap px-3 py-3 text-right">
                  <Inches
                    value={base.value}
                    formatted={base.formatted}
                    strong
                    label={base.label}
                    title={base.title}
                    srNote={base.srNote}
                  />
                </td>
                <td role="cell" className="px-3 py-3 text-right">
                  <Inches value={snow?.new_snow_24h} strong />
                  {base.label === "Resort" && isModelEstimate(snow?.source) && snow?.new_snow_24h != null && (
                    <>{" "}<ModelBadge short className="max-sm:block" /></>
                  )}
                </td>
                <td role="cell" className={`${num} hidden whitespace-nowrap px-3 py-3 text-right sm:table-cell ${hasOpenLifts(resortLifts) ? "text-ink" : "text-bark"}`}>
                  {liftsCellText(resortLifts) ?? "—"}
                </td>
                <td role="cell" className="self-center px-3 py-3 sm:text-right">
                  {cams > 0 ? (
                    <Link
                      href={`/resorts/${resort.slug}#cameras`}
                      className={`${num} whitespace-nowrap text-forest underline-offset-2 hover:underline max-sm:inline-block max-sm:min-h-11 max-sm:min-w-11 max-sm:py-3 max-sm:underline`}
                    >
                      {cams}
                      <span className="sm:sr-only"> {cams === 1 ? "cam" : "cams"}</span>
                      <span className="sr-only"> at {resort.name}</span>
                    </Link>
                  ) : (
                    <span aria-label="No cams" className={`${num} text-bark`}>
                      <span className="sm:hidden">No cams</span>
                      <span className="hidden sm:inline">—</span>
                    </span>
                  )}
                </td>
                <td role="cell" className="col-span-2 self-center px-4 py-3 text-right">
                  <VerdictCell resort={resort} score={scores[resort.id]} basis={basis} offSeason={isOffSeason(resort.lat, now)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    {liftsNote && (
      <p data-testid="hub-lifts-note" className="mt-3 text-xs leading-relaxed text-bark">
        {liftsNote}
      </p>
    )}
    </>
  );
}
