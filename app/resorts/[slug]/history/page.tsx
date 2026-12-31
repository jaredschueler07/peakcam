import { serializeJsonLd } from "@/lib/json-ld";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getResortBySlug } from "@/lib/supabase";
import { loadResortHistory } from "@/lib/public-api/data";
import { buildMonthlyClimatology, buildResortHistory, buildSeasonStats, mountainDay } from "@/lib/public-api/history";
import { cumulativeByDay, dayOfSeason, groupBySeason, hemisphereOf } from "@/lib/snow-history";
import { formatDayLabel, inchesLabel, POWDER_DAY_IN, seasonSentence, seasonToDate, snowfallCoverage } from "@/lib/season-stats";
import { breadcrumbListLd, resortBreadcrumb } from "@/lib/resort-pages";
import { SITE_URL } from "@/lib/site";
import { Header } from "@/components/layout/Header";
import { PeakFooter } from "@/components/home/PeakFooter";
import { HubBreadcrumb } from "@/components/hubs/HubBreadcrumb";
import { ResortTabs } from "@/components/resort/ResortTabs";
import { FreshnessSentence } from "@/components/resort/FreshnessSentence";
import { SeasonCurveChart } from "@/components/history/SeasonCurveChart";
import { PastSeasonsTable } from "@/components/history/PastSeasonsTable";
import { MonthlyBars } from "@/components/history/MonthlyBars";
import { SeasonStatTiles } from "@/components/history/SeasonStatTiles";

// /resorts/{slug}/history — the season so far against the station's normal
// band, ten past seasons and the monthly climatology (parity plan P5).
// Rendered on demand with hourly ISR rather than prerendered: each page
// reads ~3,650 daily rows, and 268 of those at build time is what starves
// Supabase. A slug the catalogue does not know is a 404.
export const revalidate = 3600;

function pageUrl(slug: string): string {
  return `${SITE_URL}/resorts/${slug}/history`;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const resort = await getResortBySlug(slug);
  if (!resort) return {};
  const title = `${resort.name} Snow History — Season Snowfall, Past Seasons & Monthly Averages`;
  const description = `Explore available snow history for ${resort.name}, including season snowfall, powder days, past winters and monthly averages.`;
  return {
    title,
    description,
    alternates: { canonical: pageUrl(slug) },
    keywords: [`${resort.name} snow history`, `${resort.name} season snowfall`, `${resort.name} snowfall by month`, `${resort.name} powder days`, "ski resort snow history", "season snowfall vs normal"],
    openGraph: {
      type: "website",
      url: pageUrl(slug),
      title,
      description,
      siteName: "PeakCam",
      images: [{ url: `${SITE_URL}/resorts/${slug}/opengraph-image`, width: 1200, height: 630, alt: title }],
    },
    twitter: { card: "summary_large_image", title, description, images: [`${SITE_URL}/resorts/${slug}/opengraph-image`] },
  };
}

export default async function ResortHistoryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const resort = await getResortBySlug(slug);
  if (!resort) return notFound();

  const now = new Date();
  const data = await loadResortHistory(resort, now);
  const history = buildResortHistory(resort, data, { now });
  const stats = buildSeasonStats(resort, data, { now });
  const monthly = buildMonthlyClimatology(resort, data, { now });

  // The sentence with its links (the API carries only the text).
  const hemisphere = hemisphereOf(resort.lat);
  const today = mountainDay(now);
  const statsRaw = seasonToDate(data.rows, data.normals, today, hemisphere, history.source);
  const station = history.station;
  const sentence = seasonSentence(statsRaw, resort, { kind: history.source === "snotel" ? "snotel" : "model", stationName: station?.name ?? null });
  const coverage = snowfallCoverage(data.rows, history.season.startDate, today);
  const points = history.curve.points.filter((point) => coverage.dates.has(point.date));
  const hasSnowfall = stats.daysMeasured > 0 && points.length > 0;
  const hasArchive = stats.daysMeasured > 0 || history.pastSeasons.length > 0 || monthly.available;

  // Last season's curve, for the thin comparison line on the chart.
  const lastRef = statsRaw.lastYear?.season ?? null;
  const lastRows = lastRef ? groupBySeason(data.rows, hemisphere).find((s) => s.key === lastRef.key) : null;
  const lastCurve = lastRows ? cumulativeByDay(lastRows) : [];
  const lastSeason = lastRows ? {
    label: lastRows.label,
    points: lastRows.rows.filter((r) => r.newSnowIn != null).map((r) => {
      const day = dayOfSeason(r.date, lastRows);
      return { dayOfSeason: day, cumulativeIn: lastCurve[day - 1] };
    }).filter((point) => point.dayOfSeason <= lastCurve.length),
  } : null;

  const url = pageUrl(slug);
  // The page family's trail (lib/resort-pages.ts): Home › state hub › resort › History.
  const breadcrumb = resortBreadcrumb(resort, "history");
  const breadcrumbLd = breadcrumbListLd(breadcrumb);
  const webPageLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url,
    name: `${resort.name} snow history`,
    isPartOf: { "@type": "WebSite", name: "PeakCam", url: SITE_URL },
    about: { "@type": "SkiResort", name: resort.name, url: `${SITE_URL}/resorts/${resort.slug}` },
    ...(history.asOf ? { dateModified: history.asOf } : {}),
  };
  const datasetLd = {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: `${resort.name} daily snow depth and new snow, ${history.season.label} and ${history.pastSeasons.length} past seasons`,
    description: history.source === "snotel"
      ? `Daily snow depth, snow water equivalent and derived new snow at ${station?.name ? `the ${station.name} SNOTEL station` : "the resort's SNOTEL station"}, quality-controlled by PeakCam, with the station's 30-winter cumulative normal.`
      : `Daily weather-model snow depth estimates for ${resort.name} with derived new snow.`,
    url,
    license: `${SITE_URL}/about#terms`,
    creator: { "@type": "Organization", name: "PeakCam", url: SITE_URL },
    distribution: [
      { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: history.apiUrl },
      { "@type": "DataDownload", encodingFormat: "text/markdown", contentUrl: `${url}/index.md` },
    ],
    ...(history.asOf ? { dateModified: history.asOf } : {}),
  };

  const sourceLine =
    history.source === "snotel"
      ? `Measured at ${station?.name ? `the ${station.name} SNOTEL station` : "the resort's SNOTEL station"}${station?.elevationFt ? ` (${Math.round(station.elevationFt).toLocaleString("en-US")} ft)` : ""}, synced every six hours.`
      : history.source === "open_meteo"
        ? "Daily values are weather-model estimates. Weather data by Open-Meteo.com."
        : "No daily record for this resort yet.";

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(webPageLd) }} />
      {hasArchive && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(datasetLd) }} />}
      <Header showSearch={false} />
      <div className="border-b border-bark/30 bg-cream px-4 py-6 md:px-8 md:py-8">
        <div className="mx-auto max-w-5xl">
          <HubBreadcrumb items={breadcrumb} />
          <p className="pc-eyebrow mb-2 mt-5">
            Season {history.season.label} · {stats.daysMeasured === 0 ? "Awaiting daily readings" : history.source === "snotel" ? "SNOTEL-measured" : history.source === "open_meteo" ? "model estimate" : "no data"}
          </p>
          <h1 className="font-display text-4xl font-black leading-[0.95] tracking-[-0.02em] text-ink md:text-5xl [overflow-wrap:anywhere]">
            {resort.name} snow history
          </h1>
          {/* Quotable, dated by the newest station day, links on the resort. */}
          <FreshnessSentence segments={sentence.segments} />
          {hasArchive && <p className="mt-1.5 text-sm text-bark">{sourceLine}</p>}
        </div>
      </div>
      <ResortTabs slug={resort.slug} active="history" />

      <main id="main-content" className="mx-auto max-w-5xl px-4 py-10 md:px-8">

        <section aria-labelledby="season-stats-heading">
          <h2 id="season-stats-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            This season at a glance
          </h2>
          {hasSnowfall ? (
            <>
              <div className="mt-4">
                <SeasonStatTiles stats={stats} coverage={coverage} />
              </div>
              {stats.percentOfNormal.baselineNote && <p className="mt-3 text-sm text-bark-dk">{stats.percentOfNormal.baselineNote}</p>}
            </>
          ) : (
            <div className="mt-4 rounded-[18px] border-[1.5px] border-dashed border-ink/40 bg-cream-50 px-5 py-6 text-[15.5px] text-ink">
              {stats.currentBaseIn != null && stats.asOf && <p>Base depth on {formatDayLabel(stats.asOf)} was {inchesLabel(stats.currentBaseIn)}</p>}
              <p>Season totals and the chart will appear once daily snowfall is available.</p>
              <Link href={`/resorts/${resort.slug}/snow-report`} className="mt-3 inline-block font-bold underline underline-offset-2">
                View the {resort.name} snow report
              </Link>
            </div>
          )}
        </section>

        {hasSnowfall && <section aria-labelledby="season-curve-heading" className="mt-12">
          <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
            <h2 id="season-curve-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
              {history.curve.band.length ? "Snowfall so far vs normal" : "Snowfall so far"}
            </h2>
            <p className="text-sm text-bark">
              {history.curve.band.length
                ? `Band: the middle half of the last ${history.curve.normalYears ?? 30} winters at this station.`
                : "A normal range is unavailable for this season."}
            </p>
          </div>
          <div className="mt-3">
            <SeasonCurveChart season={history.season} points={points} band={history.curve.band} lastSeason={lastSeason} normalYears={history.curve.normalYears} recentYears={history.curve.recentYears} source={history.source} />
          </div>
        </section>}

        {hasArchive && <section aria-labelledby="past-seasons-heading" className="mt-12">
          <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
            <h2 id="past-seasons-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
              {history.pastSeasons.length ? `The last ${history.pastSeasons.length} seasons` : "Past seasons"}
            </h2>
            <p className="text-sm text-bark">{history.source === "snotel" ? "Measured snowfall" : history.source === "open_meteo" ? "Model-estimated snowfall" : "Snowfall"}, newest first. Powder day = {POWDER_DAY_IN} in. or more in a day.</p>
          </div>
          <div className="mt-3">
            {history.pastSeasons.length ? (
              <PastSeasonsTable seasons={history.pastSeasons} threshold={POWDER_DAY_IN} showEnso={hemisphere === "north"} modelEstimated={history.source === "open_meteo"} />
            ) : (
              <div className="rounded-[18px] border-[1.5px] border-dashed border-ink/40 bg-cream-50 px-5 py-8 text-center text-[15.5px] text-ink">
                No past seasons on file yet for {resort.name}.
              </div>
            )}
          </div>
        </section>}

        {hasArchive && <section aria-labelledby="monthly-heading" className="mt-12">
          <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
            <h2 id="monthly-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
              A typical winter, month by month
            </h2>
            {monthly.available && <p className="text-sm text-bark">30-winter averages; the last ten winters marked.</p>}
          </div>
          <div className="mt-3">
            {monthly.available ? (
              <MonthlyBars months={monthly.months} />
            ) : (
              <div className="rounded-[18px] border-[1.5px] border-dashed border-ink/40 bg-cream-50 px-5 py-8 text-center text-[15.5px] text-ink">{monthly.note}</div>
            )}
          </div>
        </section>}

        {hasArchive && <section aria-labelledby="history-about-heading" className="mt-12 max-w-3xl">
          <h2 id="history-about-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            How to read this page
          </h2>
          <div className="mt-4 space-y-4 text-[15.5px] leading-relaxed text-ink">
            <p>
              Daily new snow is the positive change in {history.source === "open_meteo" ? "modeled" : "station"} snow depth from one day to the next, after PeakCam&rsquo;s quality
              control. Settling and melt make it a floor on what fell, never a ceiling, so a season total here will read lower than a
              resort&rsquo;s own snowfall figure. A snow day is one inch or more; a powder day is {POWDER_DAY_IN} in. or more, the same threshold as
              the powder alerts.
            </p>
            <p>
              The normal band is the station&rsquo;s own: the middle half of the {history.curve.normalYears ?? 30} most recent complete winters, with the
              mean dashed. The recent-decade line uses only the last {history.curve.recentYears ?? 10}; when the two disagree by more than 10% the page
              says so rather than picking one. Percent of normal on the resort page is a different number (snow water equivalent against the
              1991&ndash;2020 median).{" "}
              <Link href="/methodology#history" className="font-bold text-ink underline-offset-2 hover:underline">
                How the history and normals are built
              </Link>
              .
            </p>
          </div>
        </section>}

        <nav aria-label="Related pages" className="mt-12 flex flex-wrap gap-3 text-sm">
          <Link href={`/resorts/${resort.slug}`} className="rounded-full border-[1.5px] border-ink bg-cream-50 px-4 py-2 font-bold text-ink shadow-stamp-sm hover:bg-cream">
            {resort.name} today
          </Link>
          <Link href="/snow-report/season-snowfall" className="rounded-full border-[1.5px] border-ink bg-cream-50 px-4 py-2 font-bold text-ink shadow-stamp-sm hover:bg-cream">
            Season snowfall leaderboard
          </Link>
          <Link href="/snow-report/percent-of-normal" className="rounded-full border-[1.5px] border-ink bg-cream-50 px-4 py-2 font-bold text-ink shadow-stamp-sm hover:bg-cream">
            Percent of normal
          </Link>
          <a href={history.apiUrl} className="rounded-full border-[1.5px] border-ink bg-cream-50 px-4 py-2 font-bold text-ink shadow-stamp-sm hover:bg-cream">
            JSON
          </a>
          <a href={`${url}/index.md`} className="rounded-full border-[1.5px] border-ink bg-cream-50 px-4 py-2 font-bold text-ink shadow-stamp-sm hover:bg-cream">
            Markdown
          </a>
        </nav>
      </main>
      <PeakFooter />
    </>
  );
}
