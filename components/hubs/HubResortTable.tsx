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
        <span title={title} className="ml-1 font-mono text-[10px] font-normal uppercase tracking-[0.06em] text-bark">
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
  if (offSeason || basis === "conditions") return <HubRatingPill rating={rating} offSeason={offSeason} />;
  if (!headline) {
    return (
      <span aria-label="No Snow Score yet" className="font-mono text-[13px] text-bark">
        —
      </span>
    );
  }
  if (headline.kind === "conditions") return <span className="whitespace-nowrap text-xs text-bark-dk">{conditionsText(headline.rating)}</span>;
  return (
    <>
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
    <div className="overflow-x-auto rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp">
      <table className="w-full min-w-[34rem] text-left text-sm">
        <thead>
          <tr className="border-b border-ink/15">
            <th scope="col" className="pc-eyebrow px-4 py-3">
              Resort
            </th>
            <th scope="col" className="pc-eyebrow hidden px-3 py-3 md:table-cell">
              {placeColumn === "state" ? "State" : "Region"}
            </th>
            <th scope="col" className="pc-eyebrow px-3 py-3 text-right">
              Base
            </th>
            <th scope="col" className="pc-eyebrow px-3 py-3 text-right">
              24h
            </th>
            <th scope="col" className="pc-eyebrow hidden px-3 py-3 text-right sm:table-cell">
              Lifts
            </th>
            <th scope="col" className="pc-eyebrow px-3 py-3 text-right">
              Cams
            </th>
            <th scope="col" className="pc-eyebrow px-4 py-3 text-right">
              {headlineCaption(basis)}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink/10">
          {resorts.map((resort) => {
            const snow = resort.snow_report;
            const base = resortDepthDisplay(snow, now);
            const cams = resort.cams.filter((cam) => cam.is_active).length;
            const resortLifts = lifts[resort.id];
            return (
              <tr key={resort.id}>
                <td className="px-4 py-3">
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
                <td className="hidden px-3 py-3 md:table-cell">
                  <PlaceCell resort={resort} placeColumn={placeColumn} linkedRegionSlugs={linkedRegionSlugs} />
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-right">
                  <Inches
                    value={base.value}
                    formatted={base.formatted}
                    strong
                    label={base.label}
                    title={base.title}
                    srNote={base.srNote}
                  />
                </td>
                <td className="px-3 py-3 text-right">
                  <Inches value={snow?.new_snow_24h} strong />
                  {base.label === "Resort" && isModelEstimate(snow?.source) && snow?.new_snow_24h != null && (
                    <>{" "}<ModelBadge short /></>
                  )}
                </td>
                <td className={`${num} hidden whitespace-nowrap px-3 py-3 text-right sm:table-cell ${hasOpenLifts(resortLifts) ? "text-ink" : "text-bark"}`}>
                  {liftsCellText(resortLifts) ?? "—"}
                </td>
                <td className="px-3 py-3 text-right">
                  {cams > 0 ? (
                    <Link
                      href={`/resorts/${resort.slug}#cameras`}
                      className={`${num} whitespace-nowrap text-forest underline-offset-2 hover:underline`}
                      aria-label={`${cams} ${cams === 1 ? "cam" : "cams"} at ${resort.name}`}
                    >
                      {cams}
                    </Link>
                  ) : (
                    <span aria-label="No cams" className={`${num} text-bark`}>
                      —
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-right">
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
