import { serializeJsonLd } from "@/lib/json-ld";
import { getUserConditions } from "@/lib/user-conditions/public-reports";
import type { Metadata } from "next";
import type { OperatorStatusRow } from "@/lib/types";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getAllResortSlugs,
  getLatestOperatorStatusIndex,
  getLatestSnowpackDays,
  getResortBySlug,
  getResortElevationFt,
  getResortOpenings,
  getResortStationsIndex,
  getSnowpackHistory,
} from "@/lib/supabase";
import { resortConditionsView } from "@/lib/public-api/conditions";
import { projectionPassed } from "@/lib/conditions-contract";
import { StatusChip } from "@/components/resort/StatusChip";
import { FreshnessLabels } from "@/components/resort/FreshnessLabels";
import { getWeatherForecast } from "@/lib/weather";
import { getOpenMeteoForecast } from "@/lib/open-meteo";
import { resortSentence, sourceLabel } from "@/lib/quotable";
import { stationFor } from "@/lib/stations";
import { withObservedDate, reportModelValidAt } from "@/lib/provenance";
import { withCurrentSnow } from "@/lib/depth-display";
import { pctOfNormalNullText, pctOfNormalStatus, stateLabel } from "@/lib/resort-copy";
import { breadcrumbListLd, emptySnowHistoryText, resortBreadcrumb, resortTabMarkdownPath, resortTabPath, resortTabUrl, snowReportMeasurement, snowReportTitle } from "@/lib/resort-pages";
import { formatFeet } from "@/lib/resort-profile";
import { SITE_URL } from "@/lib/site";
import { Header } from "@/components/layout/Header";
import { PeakFooter } from "@/components/home/PeakFooter";
import { HubBreadcrumb } from "@/components/hubs/HubBreadcrumb";
import { ResortTabs } from "@/components/resort/ResortTabs";
import { FreshnessSentence } from "@/components/resort/FreshnessSentence";
import { CurrentResortDepth } from "@/components/resort/CurrentResortDepth";
import { freshOfficialDepth } from "@/lib/depth/public";
import { modelDepthNote } from "@/lib/depth/report-link";
import {
  formatDateTimeInZone,
  formatIsoDayUtc,
  formatStationLabel,
  latestModifiedIso,
  safeExternalUrl,
  telemetryDepthMeta,
} from "@/components/resort/SnowDepthDisplay";
import type { SnowHistoryRow } from "@/lib/mcp/types";
import type { WeatherPeriod } from "@/lib/types";

// Same ISR window and static-params contract as the overview
// (app/resorts/[slug]/page.tsx): the set of slugs is fixed per deploy, a
// listing failure fails the build rather than silently emitting zero pages.
export const revalidate = 3600;
export const dynamicParams = false;

export async function generateStaticParams() {
  const slugs = await getAllResortSlugs();
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const resort = await getResortBySlug(slug);
  if (!resort) return {};
  const pageUrl = resortTabUrl(slug, "snow-report");
  const station = stationFor(resort);
  const measured = snowReportMeasurement(resort);
  const description = measured
    ? `Check ${resort.name} base reports, new snow at ${station ? `the ${station.name}` : "an"} NRCS SNOTEL station, seven days of readings, the forecast and on-mountain reports.`
    : measured === false
      ? `${resort.name} snow report with base reports and Open-Meteo weather-model estimates of new snow, a 7-day history, the forecast and on-mountain reports.`
      : `See available snow conditions, recent history, forecasts and on-mountain reports for ${resort.name}.`;
  const title = snowReportTitle(resort.name, measured);
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: pageUrl, types: { "text/markdown": `${SITE_URL}${resortTabMarkdownPath(slug, "snow-report")}` } },
    openGraph: {
      type: "website",
      url: pageUrl,
      title,
      description,
      siteName: "PeakCam",
      images: [{ url: `${SITE_URL}/resorts/${slug}/opengraph-image`, width: 1200, height: 630, alt: title }],
    },
    twitter: { card: "summary_large_image", title, description, images: [`${SITE_URL}/resorts/${slug}/opengraph-image`] },
  };
}

function inches(value: number | string | null | undefined): string {
  if (value == null) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${Number.isInteger(n) ? n : Math.round(n * 10) / 10}″`;
}

function degrees(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "—" : `${Math.round(value)}°`;
}

const TH = "px-3 py-2 text-left font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-bark";
const TD = "px-3 py-2 text-[15px] text-ink";
const TODAY_TH = "px-2 py-2 text-left font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-bark md:px-3";
const TODAY_TD = "px-2 py-2 text-[15px] text-ink md:px-3";

export default async function ResortSnowReportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // The station reading's own day rides on the report (lib/provenance.ts). The day read never rejects; without it the copy below drops the day.
  const [loaded, snowpackDays] = await Promise.all([getResortBySlug(slug), getLatestSnowpackDays()]);
  const now = new Date();
  const resort = loaded && withCurrentSnow(withObservedDate(loaded, snowpackDays), now);
  if (!resort) return notFound();

  const isUS = resort.country === "US";
  const elevationFt = isUS ? null : await getResortElevationFt(resort.id);
  const [history, forecast, userConditions, openings, stationIndex, operatorIndex] = await Promise.all([
    getSnowpackHistory(resort.id, 7),
    isUS ? getWeatherForecast(resort.lat, resort.lng) : getOpenMeteoForecast(resort.lat, resort.lng, elevationFt),
    getUserConditions(resort.id),
    // The opening row feeds the status chip (P6) as well as the no-report sentence.
    getResortOpenings(),
    getResortStationsIndex(),
    getLatestOperatorStatusIndex().catch((): Record<string, OperatorStatusRow> => ({})),
  ]);

  const station = stationFor(resort);
  const opening = openings.find((row) => row.resort_id === resort.id) ?? null;
  const freshness = resortSentence(resort, now, { station, opening });
  // P6: the same contract the overview chip and /api/v1/resorts/{slug}/conditions use.
  const conditions = resortConditionsView(resort, { now, opening, observationStations: stationIndex[resort.id] ?? [], operator: operatorIndex[resort.id] ?? null });
  const snow = resort.snow_report;
  const officialDepth = freshOfficialDepth(snow, now);
  const snowMeta = snow ? telemetryDepthMeta(snow, Boolean(resort.snotel_station_id), station) : null;
  const pageUrl = resortTabUrl(resort.slug, "snow-report");
  const breadcrumb = resortBreadcrumb(resort, "snow-report");
  const measured = snowReportMeasurement(resort);
  const title = snowReportTitle(resort.name, measured);

  // Freshness for the WebPage node: the newest of the report sync timestamp,
  // fresh official observation, or newest history day — never the render time.
  const dateModified = latestModifiedIso([
    snow?.updated_at,
    officialDepth?.observedAt,
    history[0] ? `${history[0].date}T00:00:00Z` : null,
  ]);
  const webPageLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url: pageUrl,
    name: title,
    isPartOf: { "@type": "WebSite", name: "PeakCam", url: SITE_URL },
    about: { "@id": resortTabUrl(resort.slug, "overview") },
    ...(dateModified ? { dateModified } : {}),
  };

  const pct = pctOfNormalStatus(snow, Boolean(resort.snotel_station_id));
  // updated_at is when the sync last read the source, not when the station took the reading.
  const checkedAt = snow ? formatDateTimeInZone(snow.updated_at, conditions.timeZone) : "";
  const modelValidAt = reportModelValidAt(snow);
  const readingDay = snowMeta?.observedDay ?? null;
  const showObservedCol = snowMeta?.kind === "station" || readingDay != null;
  const safeResortUrl = safeExternalUrl(resort.website_url);
  const depthNote = snowMeta ? modelDepthNote({ slug: resort.slug, resortName: resort.name, kind: snowMeta.kind, baseDepth: snowMeta.baseDepth, hasOfficialDepth: Boolean(officialDepth), safeFallbackUrl: safeResortUrl }) : null;
  const source = snow ? sourceLabel(snow.source) : "";
  const rowSource =
    snow?.source === "open_meteo"
      ? "Open-Meteo (est.)"
      : snowMeta?.kind === "station" && snowMeta.stationLabel
        ? `${source} · ${snowMeta.stationLabel}`
        : source;
  const rows: Array<{ label: string; value: string; sourceText: string }> = snow && snowMeta && !resort.snowReadingsStale
    ? [
        ...(snowMeta.baseDepth != null
          ? [{ label: snowMeta.label, value: inches(snowMeta.baseDepth), sourceText: rowSource }]
          : []),
        ...(snow.new_snow_24h != null
          ? [{ label: "New snow, 24 h", value: inches(snow.new_snow_24h), sourceText: snow.source === "open_meteo" ? "Open-Meteo (est.)" : source }]
          : []),
        ...(snow.new_snow_48h != null
          ? [{ label: "New snow, 48 h", value: inches(snow.new_snow_48h), sourceText: snow.source === "open_meteo" ? "Open-Meteo (est.)" : source }]
          : []),
        ...(snow.swe_in != null
          ? [{ label: "Snow water equivalent", value: inches(snow.swe_in), sourceText: source }]
          : []),
        ...(pct.pct != null || (pct.status !== "no_station" && pct.status !== "no_report")
          ? [{ label: "Percent of normal", value: pct.pct == null ? pctOfNormalNullText(pct.status, "—") : `${pct.pct}%`, sourceText: source }]
          : []),
      ]
    : [];

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbListLd(breadcrumb)) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(webPageLd) }} />
      <Header showSearch={false} />
      <div className="border-b border-bark/30 bg-cream px-4 py-6 md:px-8 md:py-8">
        <div className="mx-auto max-w-5xl">
          <HubBreadcrumb items={breadcrumb} />
          {!officialDepth && (
            <p className="pc-eyebrow mb-2 mt-5">
              {measured ? (station ? `NRCS station · ${formatStationLabel(station)}` : "NRCS SNOTEL station") : measured === false ? "Open-Meteo model estimate" : "Snow conditions"}
            </p>
          )}
          <h1 className={`${officialDepth ? "mt-5 " : ""}font-display text-4xl font-black leading-[0.95] tracking-[-0.02em] text-ink md:text-5xl [overflow-wrap:anywhere]`}>
            {resort.name} snow report
          </h1>
          <p className="mt-1.5 text-sm text-bark">
            {resort.region} · {stateLabel(resort)}
          </p>
          {officialDepth && (
            <CurrentResortDepth
              depth={officialDepth}
              timeZone={conditions.timeZone}
              resortName={resort.name}
              headingAs="h2"
              headingId="official-depth-heading"
              className="mt-5"
            />
          )}
          <FreshnessSentence segments={freshness.segments} />
          {conditions.contract.status.value && (
            <p className="mt-3 flex flex-wrap items-center gap-3">
              <StatusChip status={conditions.contract.status.value} sentence={conditions.sentence} source={conditions.contract.status.source} liftDayState={conditions.contract.liftDay?.state} projectionPassed={projectionPassed(conditions.contract, conditions.localDate)} />
              <span className="text-sm text-bark-dk">{conditions.sentence}</span>
            </p>
          )}
        </div>
      </div>
      <ResortTabs slug={resort.slug} active="snow-report" />

      <main id="main-content" className="mx-auto max-w-5xl space-y-12 px-4 py-10 md:px-8">
        <section aria-labelledby="today-heading">
          <h2 id="today-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            {resort.snowReadingsStale ? "Last observation" : officialDepth && snowMeta?.kind === "station"
              ? "Station readings"
              : officialDepth && snowMeta?.kind === "model"
                ? "Model estimates"
                : "Today’s numbers"}
          </h2>
          {snow && snowMeta ? (
            <>
              <p className="mt-2 text-sm text-bark">
                Source: {snow.source === "open_meteo" ? "Open-Meteo model estimate" : source}
                {snowMeta.kind === "station" && snowMeta.stationLabel ? ` (${snowMeta.stationLabel})` : ""}.{" "}
                {readingDay ? (
                  <>
                    Daily reading for <time dateTime={readingDay}>{formatIsoDayUtc(readingDay)}</time>;{" "}
                  </>
                ) : modelValidAt ? (
                  <>
                    Model valid <time dateTime={modelValidAt}>{formatDateTimeInZone(modelValidAt, conditions.timeZone)}</time>;{" "}
                  </>
                ) : snowMeta.kind === "station" ? (
                  "Observation day unavailable; "
                ) : null}
                {snow.source === "open_meteo" ? (modelValidAt ? "last checked" : "Estimate read") : readingDay ? "last checked" : "Last checked"}{" "}
                <time dateTime={snow.updated_at}>{checkedAt}</time>.
                {snowMeta.kind === "station" && snowMeta.baseDepth == null ? " Station depth is currently unavailable." : ""}
              </p>
              {depthNote && (
                <p className="mt-3 rounded-xl border border-dashed border-bark/40 bg-cream-50 px-4 py-3 text-sm text-bark-dk">
                  {depthNote.text}
                  {depthNote.href && depthNote.linkLabel && (
                    <>
                      {" "}
                      <a
                        href={depthNote.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-bold text-ink underline underline-offset-2 hover:text-alpen-dk"
                      >
                        {depthNote.linkLabel}
                      </a>
                    </>
                  )}
                </p>
              )}
              {rows.length > 0 ? (
                <div role="region" aria-label="Current snow measurements" tabIndex={0} className="mt-4 overflow-x-auto rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp-sm">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr className="border-b-[1.5px] border-ink">
                        <th scope="col" className={TODAY_TH}>Measure</th>
                        <th scope="col" className={TODAY_TH}>Value</th>
                        <th scope="col" className={TODAY_TH}>Source</th>
                        {showObservedCol && <th scope="col" className={`${TH} hidden md:table-cell`}>Observed</th>}
                        <th scope="col" className={`${TH} hidden md:table-cell`}>Last checked</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.label} className="border-b border-dashed border-bark/40 last:border-b-0">
                          <th scope="row" className={`${TODAY_TD} font-bold`}>{row.label}</th>
                          <td className={`${TODAY_TD} font-mono tabular-nums`}>{row.value}</td>
                          <td className={`${TODAY_TD} text-bark`}>{row.sourceText}</td>
                          {showObservedCol && (
                            <td className={`${TD} hidden whitespace-nowrap text-bark md:table-cell`}>
                              {readingDay ? <time dateTime={readingDay}>{formatIsoDayUtc(readingDay)}</time> : "Unavailable"}
                            </td>
                          )}
                          <td className={`${TD} hidden whitespace-nowrap text-bark md:table-cell`}><time dateTime={snow.updated_at}>{checkedAt}</time></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <FreshnessLabels contract={conditions.contract} />
            </>
          ) : officialDepth ? (
            <p className="mt-3 text-[15.5px] text-ink">No station or model readings yet.</p>
          ) : (
            <p className="mt-3 text-[15.5px] text-ink">No snow report yet this season. The first station reading or model run appears here within six hours of the sync picking it up.</p>
          )}
        </section>

        <section aria-labelledby="history-heading">
          <h2 id="history-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            Last {history.length || 7} days
          </h2>
          <HistoryTable rows={history} measured={measured} />
        </section>

        <section aria-labelledby="forecast-heading">
          <h2 id="forecast-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            Forecast
          </h2>
          <ForecastTable periods={forecast} isUS={isUS} />
        </section>

        <section aria-labelledby="reports-heading">
          <h2 id="reports-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            On-mountain reports
          </h2>
          <p className="mt-3 text-[15.5px] text-ink">
            {userConditions.length === 0
              ? "No user-submitted conditions reports in the last 48 hours."
              : `${userConditions.length} user-submitted conditions report${userConditions.length === 1 ? "" : "s"} in the last 48 hours.`}{" "}
            <Link href={`${resortTabPath(resort.slug, "overview")}#conditions-report`} className="font-bold text-ink underline-offset-2 hover:underline">
              Read or add one on the overview
            </Link>
            .
          </p>
        </section>

        <section aria-labelledby="station-heading" className="max-w-3xl">
          <h2 id="station-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            Where these numbers come from
          </h2>
          <p className="mt-3 text-[15.5px] leading-relaxed text-ink">
            {measured ? (
              <>
                Depth, new snow and snow water equivalent come from {station ? `the ${station.name}` : "an"} NRCS SNOTEL station
                {station?.elevationFt != null ? ` at ${formatFeet(station.elevationFt)}` : ""}. PeakCam checks the readings every six hours for unusual values and sudden changes. Conditions higher on the mountain can differ.
              </>
            ) : measured === false ? (
              <>
                Open-Meteo estimates depth and new snow for {resort.name} with a weather model. PeakCam refreshes these estimates every six hours. Weather data by Open-Meteo.com.
              </>
            ) : (
              "Each available figure lists its source and the time PeakCam last checked it."
            )}{" "}
            <Link href={measured ? "/methodology#snotel" : measured === false ? "/methodology#limits" : "/methodology"} className="font-bold text-ink underline-offset-2 hover:underline">
              {measured ? "How PeakCam reads the sensors" : measured === false ? "How model estimates work" : "How PeakCam reports snow"}
            </Link>
            .
          </p>
        </section>
      </main>
      <PeakFooter />
    </>
  );
}

function HistoryTable({ rows, measured }: { rows: SnowHistoryRow[]; measured: boolean | null }) {
  if (!rows.length) {
    return <p className="mt-3 text-[15.5px] text-ink">{emptySnowHistoryText(measured)}</p>;
  }
  const station = rows[0].station_id;
  return (
    <>
      <div role="region" aria-label="Recent snow history" tabIndex={0} className="mt-4 overflow-x-auto rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp-sm">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b-[1.5px] border-ink">
              <th scope="col" className={TH}>Date</th>
              <th scope="col" className={TH}>Snow depth</th>
              <th scope="col" className={TH}>SWE</th>
              <th scope="col" className={TH}>Precip (accum.)</th>
              <th scope="col" className={TH}>High / low</th>
              <th scope="col" className={TH}>QC</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.date} className="border-b border-dashed border-bark/40 last:border-b-0">
                <th scope="row" className={`${TD} font-bold`}><time dateTime={r.date}>{formatIsoDayUtc(r.date)}</time></th>
                <td className={`${TD} font-mono`}>{inches(r.snow_depth_in)}</td>
                <td className={`${TD} font-mono`}>{inches(r.swe_in)}</td>
                <td className={`${TD} font-mono`}>{inches(r.precip_accum_in)}</td>
                <td className={`${TD} font-mono`}>{degrees(r.temp_max_f)} / {degrees(r.temp_min_f)}</td>
                <td className={`${TD} text-bark`}>{r.qc_flag}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-sm text-bark">
        {station === "open-meteo"
          ? "Weather-model estimates (Open-Meteo), one row per day."
          : `Daily readings from NRCS station ${station}; suspect rows are kept and flagged.`}
      </p>
    </>
  );
}

function ForecastTable({ periods, isUS }: { periods: WeatherPeriod[] | null; isUS: boolean }) {
  if (!periods || !periods.length) {
    return <p className="mt-3 text-[15.5px] text-ink">Forecast unavailable right now; it returns on the next hourly refresh.</p>;
  }
  return (
    <>
      <div role="region" aria-label="Forecast periods" tabIndex={0} className="mt-4 overflow-x-auto rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp-sm">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b-[1.5px] border-ink">
              <th scope="col" className={TH}>Day</th>
              <th scope="col" className={TH}>Forecast</th>
              <th scope="col" className={TH}>High / low</th>
              <th scope="col" className={TH}>Est. snow</th>
              <th scope="col" className={TH}>Precip chance</th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p, i) => (
              <tr key={`${p.dow}-${i}`} className="border-b border-dashed border-bark/40 last:border-b-0">
                <th scope="row" className={`${TD} font-bold`}>{p.dow}</th>
                <td className={TD}>{p.shortForecast}</td>
                <td className={`${TD} font-mono`}>{degrees(p.high)} / {degrees(p.low)}</td>
                <td className={`${TD} font-mono`}>{inches(p.snowInches)}</td>
                <td className={`${TD} font-mono`}>{p.precipProbability == null ? "—" : `${Math.round(p.precipProbability)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-sm text-bark">
        {isUS
          ? "National Weather Service point forecast. Snow amounts are keyword estimates from the forecast text, not a quantitative precipitation forecast."
          : "Open-Meteo model forecast for the resort's coordinates. Snow amounts are model estimates."}
      </p>
    </>
  );
}
