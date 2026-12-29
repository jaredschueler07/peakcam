import { serializeJsonLd } from "@/lib/json-ld";
import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getAllResorts, getHubLiftsIndex } from "@/lib/supabase";
import { loadHeadlineScores } from "@/lib/headline-scores";
import { Header } from "@/components/layout/Header";
import { PeakFooter } from "@/components/home/PeakFooter";
import { HubBreadcrumb } from "@/components/hubs/HubBreadcrumb";
import { HubSummaryStrip } from "@/components/hubs/HubSummaryStrip";
import { HubAlertCta } from "@/components/hubs/HubAlertCta";
import { HubResortTable } from "@/components/hubs/HubResortTable";
import { HubFeaturedCams } from "@/components/hubs/HubFeaturedCams";
import { HubLineup, type LineupOption } from "@/components/hubs/HubLineup";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { isModelEstimate } from "@/lib/snow-source";
import { HubFaq } from "@/components/hubs/HubFaq";
import { HubLinks } from "@/components/hubs/HubLinks";
import {
  HUB_BASE_PATH,
  groupByRegion,
  hubPath,
  hubSummary,
  hubTopScore,
  listHubs,
  neighbouringStateHubs,
  regionHubsForState,
  resolveHub,
  stateHub,
  stateLabel,
  type Hub,
} from "@/lib/hubs";
import {
  HUB_EDITORIAL,
  buildHubFaq,
  buildHubMetaDescription,
  buildHubParagraphs,
  featuredHubCams,
  featuredHubCamsCaption,
  hubOffSeason,
  hubShareTitle,
  hubSyncLabel,
  hubTitle,
  inHub,
  sortHubTable,
} from "@/lib/hub-copy";
import { SITE_URL } from "@/lib/site";

// 15 minutes, not the usual hour: the lift chips come from the operator index
// (15-minute cache over a 30-minute sync) and an hourly page left the table
// up to an hour behind the resort after first chair (2026-11-21). The page
// makes no third-party request: getAllResorts(), getHubLiftsIndex() and
// loadHeadlineScores() are all cached Supabase reads.
export const revalidate = 900;

// Reject any slug not returned by generateStaticParams at the router layer,
// before the page function runs — otherwise Next's full-route cache would
// store a notFound() render as a 200 for every garbage slug (same reasoning
// as app/resorts/[slug]/page.tsx). Trade-off: a state or region that first
// appears in the DB between deploys 404s until the next build.
export const dynamicParams = false;

// Every state/province/country plus every region with ≥ REGION_HUB_MIN_COUNT
// resorts. Must NOT swallow a listing failure into `[]`: with dynamicParams
// false this list IS the set of hub pages for the deployment, so a transient
// DB blip would silently ship a build with zero hubs. Let it throw and fail
// the build; Vercel keeps serving the previous deployment.
export async function generateStaticParams() {
  const resorts = await getAllResorts();
  const { states, regions } = listHubs(resorts);
  return [...states, ...regions].map((group) => ({ hub: group.hub.slug }));
}

type Params = Promise<{ hub: string }>;

// Share a single cutoff and the observed-day catalog across metadata and page rendering.
const loadHubData = cache(async () => ({
  resorts: await getAllResorts({ observedDates: true }),
  now: new Date(),
}));

const KIND_LABEL: Record<Hub["kind"], string> = {
  state: "State",
  province: "Province",
  country: "Country",
  region: "Mountain region",
};

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { hub: slug } = await params;
  // A failed query throws and is left uncaught on purpose: it fails this ISR
  // revalidation so Next.js keeps the last good metadata instead of caching
  // an empty `{}` at 200.
  const { resorts, now } = await loadHubData();
  const resolved = resolveHub(slug, resorts);
  if (!resolved) return {};

  const { hub, resorts: members, count } = resolved;
  // Season-aware: off-season copy names the coming season instead of a page
  // of 0″ bases. Use the same cutoff as the table and the structured data.
  const description = buildHubMetaDescription(hub, members, now);
  const pageUrl = `${SITE_URL}${hubPath(hub)}`;
  const shareTitle = hubShareTitle(hub);

  return {
    title: { absolute: hubTitle(hub, count) },
    description,
    keywords: [
      `${hub.label} ski webcams`,
      `${hub.label} ski resort webcams`,
      `${hub.label} snow report`,
      `${hub.label} ski conditions`,
      `${hub.label} ski resorts`,
      "live ski cams",
    ],
    alternates: { canonical: pageUrl },
    openGraph: {
      type: "website",
      url: pageUrl,
      title: shareTitle,
      description,
      siteName: "PeakCam",
      images: [{ url: `${pageUrl}/opengraph-image`, width: 1200, height: 630, alt: shareTitle }],
    },
    twitter: {
      card: "summary_large_image",
      title: shareTitle,
      description,
      images: [`${pageUrl}/opengraph-image`],
    },
  };
}

export default async function HubPage({ params }: { params: Params }) {
  const { hub: slug } = await params;
  const { resorts: allResorts, now } = await loadHubData();
  const resolved = resolveHub(slug, allResorts);
  if (!resolved) return notFound();

  const { hub, resorts, count } = resolved;
  // Operator lift counts for the table (fails soft to none).
  const lifts = await getHubLiftsIndex(now, resorts);
  const offSeason = hubOffSeason(resorts, now);
  // Today's Snow Scores (fails soft to none: the page then shows the labelled
  // conditions rating). Off-season resorts are scored too, so an off-season
  // hub gets none of them: no verdicts, and its own cam order.
  const scores = offSeason ? {} : await loadHeadlineScores();
  const summary = hubSummary(resorts, now);
  const table = sortHubTable(resorts, now);
  const stormResorts = offSeason
    ? []
    : table.filter((r) => (r.snow_report?.new_snow_24h ?? 0) >= 6).slice(0, 4);
  const featured = featuredHubCams(resorts, 3, scores, now);
  // Only the fields the chooser searches or renders go to the browser. Real snow and
  // cam counts, no emails, no cam URLs and no second copy of the catalog.
  const lineupOptions: LineupOption[] = table.map((resort) => ({
    id: resort.id,
    name: resort.name,
    slug: resort.slug,
    state: resort.state,
    country: resort.country,
    region: resort.region || null,
    baseIn: resort.snow_report?.base_depth ?? null,
    officialDepth: resort.snow_report?.official_depth ?? null,
    observedDate: resort.snow_report?.observed_date ?? null,
    observedTimeZone: resort.snow_report?.observed_time_zone ?? null,
    updatedAt: resort.snow_report?.updated_at ?? null,
    modelValidAt: resort.snow_report?.model_valid_at ?? null,
    source: resort.snow_report?.source ?? null,
    newSnow24hIn: resort.snow_report?.new_snow_24h ?? null,
    modelEstimate: isModelEstimate(resort.snow_report?.source),
    camCount: resort.cams.filter((cam) => cam.is_active).length,
  }));
  const paragraphs = buildHubParagraphs(hub, resorts, now, scores);
  const faq = buildHubFaq(hub, resorts, now);
  const editorial = HUB_EDITORIAL[hub.slug];
  const pageUrl = `${SITE_URL}${hubPath(hub)}`;
  const title = hubShareTitle(hub);

  // Sideways links. State hubs: neighbouring states that have resorts + the
  // region hubs inside the state. Region hubs: the state hubs it spans.
  const linkedRegionSlugs = new Set(groupByRegion(allResorts).map((group) => group.hub.slug));
  const stateHubs = hub.kind === "region" ? hub.stateCodes.map(stateHub) : neighbouringStateHubs(hub.key, allResorts);
  const regionHubs = hub.kind === "region" ? [] : regionHubsForState(hub.key, allResorts);
  // /opening-dates groups its Northern table by state under the state hub's
  // own slug (lib/openings.ts groupOpeningsByState), so a state hub can link
  // to its section. Region hubs and Southern-hemisphere hubs have no section.
  const openingDatesHref =
    hub.kind !== "region" && resorts.some((r) => r.lat >= 0) ? `/opening-dates#${hub.slug}` : "/opening-dates";

  const kindLine =
    hub.kind === "region"
      ? `${KIND_LABEL.region} · ${hub.stateCodes.map(stateLabel).join(" & ")}`
      : KIND_LABEL[hub.kind];
  const h1 = hub.kind === "region" ? `${hub.label} ski webcams & snow report` : `${hub.label} ski resort webcams & snow report`;

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Ski Cams", item: `${SITE_URL}${HUB_BASE_PATH}` },
      { "@type": "ListItem", position: 3, name: hub.label, item: pageUrl },
    ],
  };

  // Table order, so the list's position mirrors the ranking on the page.
  const listLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `${hub.label} ski resorts on PeakCam`,
    url: pageUrl,
    numberOfItems: table.length,
    itemListOrder: "https://schema.org/ItemListOrderDescending",
    itemListElement: table.map((resort, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: resort.name,
      url: `${SITE_URL}/resorts/${resort.slug}`,
    })),
  };

  // Freshness rides on the WebPage node: dateModified is the newest snow
  // report in the hub — the moment this page's data-bearing content last
  // changed — and is omitted rather than faked when no resort has a report.
  const webPageLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url: pageUrl,
    name: title,
    description: buildHubMetaDescription(hub, resorts, now),
    isPartOf: { "@type": "WebSite", name: "PeakCam", url: SITE_URL },
    ...(summary.newestReportAt ? { dateModified: summary.newestReportAt } : {}),
  };

  const faqLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(listLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(webPageLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(faqLd) }} />
      <Header showSearch={false} />
      <main id="main-content" className="mx-auto max-w-5xl px-5 py-10 md:py-12">
        <HubBreadcrumb items={[{ label: "Home", href: "/" }, { label: "Ski Cams", href: HUB_BASE_PATH }, { label: hub.label }]} />

        <p className="pc-eyebrow mb-3 mt-6">
          {kindLine} · {count} {count === 1 ? "resort" : "resorts"}
        </p>
        <h1 className="font-display text-3xl font-black leading-[0.95] tracking-[-0.02em] text-ink sm:text-4xl md:text-5xl [overflow-wrap:anywhere]">
          {h1}
        </h1>

        {lineupOptions.length > 0 && (
          <div className="mt-6 sm:mt-8">
            <HubLineup hubSlug={hub.slug} hubLabel={hub.label} options={lineupOptions} nowIso={now.toISOString()} />
          </div>
        )}

        {/* The long ranking/SEO introduction sits below the account benefit so
            the primary signup CTA is in the first mobile screen. The exact copy
            is unchanged; only its order on the page moved. */}
        <p className="mt-6 max-w-2xl text-[15.5px] leading-relaxed text-bark sm:text-lg">
          Every {hub.label} resort PeakCam tracks, ranked by base depth, with live cams a click away — and one email the
          morning any of them gets fresh snow. Station and model data refresh every six hours.
        </p>

        <div className="mt-6">
          <HubSummaryStrip summary={summary} syncLabel={summary.resortDepthCount ? "Latest report" : hubSyncLabel(resorts)} offSeason={offSeason} topScore={hubTopScore(resorts, scores)} />
        </div>

        {stormResorts.length > 0 && (
          <div className="pc-on-ink mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] border-[1.5px] border-ink bg-alpen-dk px-4 py-3 text-cream-50 shadow-stamp-sm">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em]">
              Storm watch
            </span>
            {stormResorts.map((r) => (
              <Link
                key={r.slug}
                href={`/resorts/${r.slug}`}
                className="text-sm font-semibold text-cream-50 underline-offset-2 hover:underline"
              >
                {r.name}{" "}
                <span className="font-mono font-bold tabular-nums">
                  +{r.snow_report!.new_snow_24h}″
                </span>
                {isModelEstimate(r.snow_report!.source) && <>{" "}<ModelBadge short tone="cream" /></>}
              </Link>
            ))}
          </div>
        )}

        <div className="mt-6">
          <HubAlertCta hub={hub} resorts={resorts} offSeason={offSeason} />
        </div>

        {featured.length > 0 && (
          <section aria-labelledby="hub-cams-heading" className="mt-12">
            <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
              <h2 id="hub-cams-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
                Featured cams
              </h2>
              <p className="text-sm text-bark">{featuredHubCamsCaption(featured, scores)}</p>
            </div>
            <div className="mt-4">
              <HubFeaturedCams featured={featured} />
            </div>
          </section>
        )}

        <section aria-labelledby="hub-table-heading" className="mt-12">
          <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
            <h2 id="hub-table-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
              All {count} {hub.label} {count === 1 ? "resort" : "resorts"}
            </h2>
            <p className="text-sm text-bark">Deepest base first. Ranges use the lower end. Tap a name for cams, forecast and the full report.</p>
          </div>
          <div className="mt-3">
            <HubResortTable
              resorts={table}
              placeColumn={hub.kind === "region" ? "state" : "region"}
              linkedRegionSlugs={linkedRegionSlugs}
              now={now}
              lifts={lifts}
              scores={scores}
            />
          </div>
        </section>

        <section aria-labelledby="hub-about-heading" className="mt-12 max-w-3xl">
          <h2 id="hub-about-heading" className="font-display text-2xl font-black tracking-[-0.01em] text-ink">
            About skiing {inHub(hub)}
          </h2>
          <div className="mt-4 space-y-4 text-[15.5px] leading-relaxed text-ink">
            {editorial && <p>{editorial}</p>}
            {paragraphs.map((paragraph, i) => (
              <p key={i}>{paragraph}</p>
            ))}
          </div>
        </section>

        <HubFaq faq={faq} label={hub.label} />
        <HubLinks hub={hub} stateHubs={stateHubs} regionHubs={regionHubs} openingDatesHref={openingDatesHref} />
      </main>
      <PeakFooter />
    </>
  );
}
