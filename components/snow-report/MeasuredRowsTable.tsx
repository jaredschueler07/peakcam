import Link from "next/link";
import { hasSnowBase, hasTelemetryValues, type MeasuredRow } from "@/lib/snow-hubs";
import { stateLabel } from "@/lib/hubs";
import { formatMountainTime, formatOfficialReportTime, inches, sourceLabel } from "@/lib/quotable";
import { officialReportDate, type OfficialDepth } from "@/lib/depth/public";
import { hasOpenLifts, liftsCellLabel, liftsCellText, liftsFootnote, liftsMobileText, opensToday } from "@/lib/hub-lifts";
import { OpenPerFeedChip } from "@/components/hubs/OpenPerFeedChip";

/**
 * The ranked "today's numbers" table the per-state snow-report hubs and the
 * pass pages share: the leaderboard layout (rank, resort, base, new snow,
 * source, dated) over lib/snow-hubs.ts MeasuredRow. Server markup only.
 *
 * Lift counts (lib/hub-lifts.ts) come from a current operator feed: an "Open"
 * chip beside the name and the count in its own column from `sm` up, under
 * the name on a phone, with one dated line under the table.
 */

const num = "whitespace-nowrap font-mono text-[13px] font-bold tabular-nums";

function Cell({ value, strong = false }: { value: number | null; strong?: boolean }) {
  if (value == null) return <span className={`${num} text-bark`}>—</span>;
  return <span className={`${num} ${strong && value > 0 ? "text-ink" : "text-bark-dk"}`}>{inches(value)}</span>;
}

function resortLabel(depth: OfficialDepth): string {
  const location = depth.label.replace(/ \(date only\)$/, "");
  return /^(base|base depth|snow base|snow depth|current depth)$/i.test(location) ? "Resort base" : `Resort · ${location}`;
}

function ReportTime({ depth }: { depth: OfficialDepth }) {
  return <time dateTime={officialReportDate(depth)}>{formatOfficialReportTime(depth)}</time>;
}

function BaseCell({ row }: { row: MeasuredRow }) {
  const { depth } = row;
  const tone = depth.value == null ? "text-bark" : hasSnowBase(row) ? "text-ink" : "text-bark-dk";
  return (
    <span className={`${num} ${tone}`} title={depth.title}>
      {depth.formatted}
      {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
    </span>
  );
}

export function MeasuredRowsTable({ rows, placeColumn }: { rows: MeasuredRow[]; placeColumn: "region" | "state" }) {
  const liftsNote = liftsFootnote(rows.map((r) => r.lifts));
  return (
    <>
    <div className="overflow-x-auto rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-ink/15">
            <th scope="col" className="pc-eyebrow px-3 py-3 text-right sm:px-4">#</th>
            <th scope="col" className="pc-eyebrow px-3 py-3">Resort</th>
            <th scope="col" className="pc-eyebrow px-3 py-3 text-right">Base</th>
            <th scope="col" className="pc-eyebrow px-3 py-3 text-right">24 h</th>
            <th scope="col" className="pc-eyebrow hidden px-3 py-3 text-right sm:table-cell">48 h</th>
            <th scope="col" className="pc-eyebrow hidden px-3 py-3 text-right sm:table-cell">Lifts</th>
            <th scope="col" className="pc-eyebrow hidden px-3 py-3 md:table-cell">Source</th>
            <th scope="col" className="pc-eyebrow hidden px-4 py-3 text-right md:table-cell">Dated</th>
            <th scope="col" className="pc-eyebrow hidden px-3 py-3 text-right lg:table-cell">Cams</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink/10">
          {rows.map((row, i) => {
            const showTelemetry = Boolean(row.source && hasTelemetryValues(row));
            const place = placeColumn === "state" ? stateLabel(row.state) : row.region || "—";
            return (
            <tr key={row.slug}>
              <td className={`${num} px-3 py-3 text-right text-bark sm:px-4`}>{i + 1}</td>
              <td className="px-3 py-3">
                <Link href={`/resorts/${row.slug}`} prefetch={false} className="font-bold text-ink underline-offset-2 hover:underline">
                  {row.name}
                </Link>
                {row.lifts && (hasOpenLifts(row.lifts) || opensToday(row.lifts)) && (
                  <>
                    {" "}
                    <OpenPerFeedChip label={liftsCellLabel(row.lifts, row.name)} variant={opensToday(row.lifts) ? "opens-today" : "open"} />
                    <span className={`block text-xs font-bold sm:hidden ${opensToday(row.lifts) ? "text-bark" : "text-forest-dk"}`}>{liftsMobileText(row.lifts)}</span>
                  </>
                )}
                {row.officialDepth ? (
                  <>
                    <span className="block text-xs text-bark">{place}</span>
                    <span className="mt-1 block text-xs text-bark md:hidden">
                      <span className="block font-medium">{resortLabel(row.officialDepth)}</span>
                      <ReportTime depth={row.officialDepth} />
                    </span>
                    {showTelemetry && row.source && (
                      <span className="mt-1 block text-xs text-bark md:hidden">
                        <span className="block font-medium">New snow · {sourceLabel(row.source)}</span>
                        {row.measuredAt && <time dateTime={row.measuredAt}>{formatMountainTime(row.measuredAt)}</time>}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="block text-xs text-bark">
                    {place}
                    <span className="md:hidden">
                      {row.source ? (
                        ` · ${sourceLabel(row.source)}`
                      ) : row.depth.label === "Stale" ? (
                        <> · <span title={row.depth.title}>stale</span></>
                      ) : (
                        " · no report"
                      )}
                    </span>
                  </span>
                )}
              </td>
              <td className="px-3 py-3 text-right"><BaseCell row={row} /></td>
              <td className="px-3 py-3 text-right"><Cell value={row.new24In} strong /></td>
              <td className="hidden px-3 py-3 text-right sm:table-cell"><Cell value={row.new48In} /></td>
              <td className={`${num} hidden whitespace-nowrap px-3 py-3 text-right sm:table-cell ${hasOpenLifts(row.lifts) ? "text-ink" : "text-bark"}`}>
                {liftsCellText(row.lifts) ?? "—"}
              </td>
              <td className="hidden px-3 py-3 text-xs text-bark md:table-cell">
                {row.officialDepth ? (
                  <>
                    <span className="block">{resortLabel(row.officialDepth)}</span>
                    {showTelemetry && row.source && (
                      <span className="block">
                        New snow · {sourceLabel(row.source)}{row.stationName ? ` · ${row.stationName}` : ""}
                      </span>
                    )}
                  </>
                ) : row.source ? (
                  `${sourceLabel(row.source)}${row.stationName ? ` · ${row.stationName}` : ""}`
                ) : row.depth.label === "Stale" ? (
                  row.depth.title ?? "Outdated reading"
                ) : (
                  "no report yet"
                )}
              </td>
              <td className="hidden px-4 py-3 text-right text-xs text-bark md:table-cell">
                {row.officialDepth ? (
                  <>
                    <span className="block whitespace-nowrap">
                      <span className="sr-only">Resort depth </span><ReportTime depth={row.officialDepth} />
                    </span>
                    {showTelemetry && row.source && (
                      <span className="block whitespace-nowrap">
                        <span className="sr-only">New snow </span>{row.measuredAt ? <time dateTime={row.measuredAt}>{formatMountainTime(row.measuredAt)}</time> : "—"}
                      </span>
                    )}
                  </>
                ) : row.measuredAt ? (
                  <time dateTime={row.measuredAt}>{formatMountainTime(row.measuredAt)}</time>
                ) : (
                  "—"
                )}
              </td>
              <td className={`${num} hidden px-3 py-3 text-right text-bark lg:table-cell`}>{row.liveCams}</td>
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
