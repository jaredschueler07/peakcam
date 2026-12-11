import { hasFreshSnowForecast } from "@/lib/snow-forecast";
import { availableCameras } from "@/lib/cam-preview";
import { SITE_URL } from "@/lib/site";
import { getAllResorts, getLatestScoresIndex, getResortOpenings } from "@/lib/supabase";
import { homeSentence, scoreLeadersSentence } from "@/lib/quotable";
import { scoreLeaders } from "@/lib/public-api/score";
import { FEATURED_LIMIT, isFeaturedCandidate, pickFeatured } from "@/lib/featured-resorts";
import { serializeScoreLight } from "@/lib/public-api/serialize";
import type { FeaturedScores } from "@/components/browse/BrowsePage";
import { getRadarFrames } from "@/lib/weather-radar";
import { BrowsePage } from "@/components/browse/BrowsePage";
import { PeakHero } from "@/components/home/PeakHero";
import { PowderTicker } from "@/components/home/PowderTicker";
import { LiveWebcams } from "@/components/home/LiveWebcams";
import { SnowCams } from "@/components/home/SnowCams";
import { PeakFooter } from "@/components/home/PeakFooter";
import { FeatureShowcase } from "@/components/home/FeatureShowcase";
import { pickShowcaseResort } from "@/lib/home-showcase";
import { powderTickerRows } from "@/lib/powder-ticker";
import type { ResortWithData } from "@/lib/types";

export const revalidate = 3600;

export const metadata = {
  title: "Live Ski Resort Webcams, Snow Reports & Conditions",
  description:
    "Browse live webcams, real-time snow reports, base depths, and trail conditions for 300+ ski resorts across North & South America. " +
    "Compare powder days, check lift status, and plan your next ski trip with PeakCam.",
  keywords: [
    "live ski resort webcams",
    "ski resort snow report",
    "powder day alerts",
    "ski resort conditions",
    "live mountain webcam",
    "base depth report",
    "trail conditions skiing",
    "lift status ski resort",
    "ski resort weather forecast",
    "North America ski resorts",
    "South America ski resorts",
    "Chile ski webcams",
    "Argentina ski webcams",
    "ski cam live stream",
    "best powder days",
  ],
  alternates: { canonical: SITE_URL },
  openGraph: {
    title: "Live Ski Resort Webcams, Snow Reports & Conditions",
    description:
      "Browse live webcams, real-time snow reports, and powder alerts for 300+ ski resorts across North & South America.",
    url: SITE_URL,
    type: "website" as const,
    siteName: "PeakCam",
    images: [{ url: `${SITE_URL}/opengraph-image`, width: 1200, height: 630, alt: "PeakCam — live ski resort webcams and snow reports" }],
  },
  twitter: {
    card: "summary_large_image" as const,
    title: "PeakCam — Live Ski Webcams & Snow Reports",
    description: "Real-time powder alerts, base depths, and live cams for 300+ ski resorts from the Rockies to the Andes.",
    images: [`${SITE_URL}/opengraph-image`],
  },
};

export default async function Home() {
  // Fetch resorts and the radar frames in parallel. Resort fetch failures are
  // allowed to propagate: throwing here fails this ISR revalidation, so
  // Next.js keeps serving the last good cached page instead of caching an
  // empty state at 200. Radar is best-effort so a RainViewer outage never
  // blocks the page (or the sidebar map's radar layer).
  const [resorts, radarFrames, openings, scoreIndex] = await Promise.all([
    getAllResorts(),
    getRadarFrames().catch(() => []),
    // Only the off-season sentence reads these; a missing table is already
    // handled inside getResortOpenings (returns []), a failed query fails the
    // revalidation like getAllResorts.
    getResortOpenings(),
    // P7: today's Snow Score per resort for the "Best right now" strip; a
    // failed read means the strip falls back to the rating order, not a 500.
    getLatestScoresIndex().catch(() => null),
  ]);

  // "Where's it good?": the strip ranks on the score when any resort has one,
  // under a sentence dated by the score day (lib/quotable.ts scoreLeadersSentence).
  const featured: FeaturedScores | null = scoreIndex && Object.keys(scoreIndex).length
    ? (() => {
        const scores = Object.fromEntries(Object.entries(scoreIndex).map(([id, row]) => [id, serializeScoreLight(row)]));
        const now = new Date();
        // The sentence names exactly the resorts on the cards below it, in the
        // cards' order: both come from pickFeatured (lib/featured-resorts.ts),
        // which breaks score ties on new snow. When the strip shows nothing
        // (every pick rated poor) the sentence falls back to the gated leaders.
        const shown = pickFeatured(resorts, scores, now);
        const leaders = shown.length
          ? shown.map((r) => ({ name: r.name, slug: r.slug, score: Math.round(Number(scoreIndex[r.id].score)), date: scoreIndex[r.id].date }))
          : scoreLeaders(resorts.filter((r) => isFeaturedCandidate(r, now)), scoreIndex);
        return { scores, sentence: { segments: scoreLeadersSentence(leaders, FEATURED_LIMIT).segments } };
      })()
    : null;

  // The quotable line under the wordmark: dated by the newest report, not by
  // this render. `new Date()` is used only to decide which openings are still
  // ahead, and ISR re-renders hourly so it tracks the calendar within a day.
  const freshness = homeSentence(resorts, openings, new Date());

  // One list for the ticker and the "Pow Day" banner: 8″ or more in the latest
  // report, model rows flagged, resorts whose dates say they are not operating
  // left out (lib/powder-ticker.ts).
  const powderRows = powderTickerRows(resorts, openings, new Date());

  // Collect featured cams for the webcams section (first 4 embeddable healthy cams)
  const featuredCams = resorts
    .flatMap((r) => availableCameras(r.cams).filter((c) => c.embed_type !== "link"))
    .slice(0, 4);

  // Snow cams — resorts with a fresh hourly snow forecast, pick best embeddable cam per resort
  const snowCams = resorts
    .filter((r) => hasFreshSnowForecast(r.snow_report))
    .map((r) => {
      // Prefer YouTube > iframe > image for best live experience
      const activeCams = availableCameras(r.cams).filter((c) => c.embed_type !== "link");
      const best =
        activeCams.find((c) => c.embed_type === "youtube") ??
        activeCams.find((c) => c.embed_type === "iframe") ??
        activeCams.find((c) => c.embed_type === "image") ??
        activeCams[0];
      return best ? { cam: best, resort: r } : null;
    })
    .filter(Boolean) as { cam: (typeof resorts)[0]["cams"][0]; resort: ResortWithData }[];

  // Server-rendered ItemList of every resort: the browse grid now paginates
  // client-side ("Show more"), so crawlers get the full catalog from here and
  // from the per-resort SSG pages, not from the grid HTML.
  const resortListJsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "Ski resorts on PeakCam",
    numberOfItems: resorts.length,
    itemListElement: resorts.map((r, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: r.name,
      url: `${SITE_URL}/resorts/${r.slug}`,
    })),
  };

  return (
    <>
      <main>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(resortListJsonLd) }}
        />
        <PeakHero resortCount={resorts.length} freshness={{ segments: freshness.segments }} />
        <PowderTicker rows={powderRows} />
        <BrowsePage
          resorts={resorts}
          powderRows={powderRows}
          radarFrames={radarFrames}
          featured={featured}
          afterFeatured={<FeatureShowcase resort={pickShowcaseResort(resorts, scoreIndex, new Date())} />}
        />
        {/* No <Suspense> around these two: neither suspends (plain client
            components; SnowCams reads its clock through useSyncExternalStore
            with a server snapshot), and a boundary made React ship each
            section as a hidden segment after the footer that only an inline
            script swapped in, so it never appeared without JavaScript. */}
        {snowCams.length > 0 && <SnowCams snowCams={snowCams} />}
        <LiveWebcams cams={featuredCams} resortCount={resorts.length} />
      </main>
      <PeakFooter />
    </>
  );
}
