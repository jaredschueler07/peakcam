import { serializeJsonLd } from "@/lib/json-ld";
import { getAllResorts } from "@/lib/supabase";
import { loadHeadlineScores } from "@/lib/headline-scores";
import { SnowReportPage } from "@/components/snow-report/SnowReportPage";
import type { HeadlineScoreIndex } from "@/lib/headline-rating";
import type { ResortWithData } from "@/lib/types";

import { SITE_URL } from "@/lib/site";

// The Snow Score read caches for 15 minutes, which lowers the page's interval to 900 s.
export const revalidate = 3600;

export const metadata = {
  title: "Ski Resort Snow Report — Live Base Depth & Trail Conditions",
  alternates: { canonical: `${SITE_URL}/snow-report` },
  description:
    "Compare live snow conditions across 300+ ski resorts in North & South America. " +
    "Base depth, 24h & 48h fresh snow, open trails, lift status, and powder day alerts — updated hourly.",
  keywords: [
    "ski snow report",
    "live base depth",
    "fresh snow report",
    "ski trail conditions",
    "lift status",
    "powder day",
    "ski resort conditions today",
    "North America snow report",
    "South America snow report",
    "Chile ski snow report",
    "Argentina ski snow report",
    "ski resort base depth comparison",
  ],
  openGraph: {
    title: "Ski Resort Snow Report — Live Base Depth & Conditions",
    description: "Compare live snow conditions, base depths, and powder alerts for 300+ ski resorts across North & South America.",
    url: `${SITE_URL}/snow-report`,
    type: "website" as const,
    siteName: "PeakCam",
    images: [{ url: `${SITE_URL}/opengraph-image`, width: 1200, height: 630, alt: "Ski Resort Snow Report" }],
  },
  twitter: {
    card: "summary_large_image" as const,
    title: "Live Ski Snow Report",
    description: "Base depth, fresh snow, and lift status for 300+ ski resorts. Updated hourly.",
    images: [`${SITE_URL}/opengraph-image`],
  },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebPage",
  name: "Snow Report — PeakCam",
  description:
    "Compare live snow conditions across 300+ ski resorts in North & South America. Base depth, fresh snow, trail counts, and lift status at a glance.",
  url: `${SITE_URL}/snow-report`,
  isPartOf: {
    "@type": "WebSite",
    name: "PeakCam",
    url: SITE_URL,
  },
};

export default async function SnowReport() {
  // Let a fetch failure propagate — it fails this ISR revalidation so
  // Next.js keeps serving the last good page instead of caching an empty
  // snow report at 200. The Snow Scores fail soft: without them the table is
  // the conditions-rating one.
  const [resorts, headlineScores]: [ResortWithData[], HeadlineScoreIndex] = await Promise.all([getAllResorts({ observedDates: true }), loadHeadlineScores()]);
  const nowIso = new Date().toISOString();

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <main id="main-content">
        <SnowReportPage resorts={resorts} headlineScores={headlineScores} nowIso={nowIso} />
      </main>
    </>
  );
}
