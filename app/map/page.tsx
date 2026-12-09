import type { Metadata } from "next";
import Link from "next/link";
import { getAllResorts } from "@/lib/supabase";
import { getRadarFrames } from "@/lib/weather-radar";
import { isOffSeason } from "@/lib/map-utils";
import { isModelEstimate } from "@/lib/snow-source";
import { FullPageMap } from "./FullPageMap";

import { SITE_URL } from "@/lib/site";

export const revalidate = 3600;

export const metadata: Metadata = {
  title: "Interactive Ski Resort Map",
  description:
    "Explore 300+ ski resorts across North & South America on an interactive map with live snow conditions, base depth, weather radar, and terrain visualization.",
  openGraph: {
    title: "Interactive Ski Resort Map",
    description:
      "Explore ski resorts on an interactive map with live snow data and weather radar.",
    url: `${SITE_URL}/map`,
    type: "website",
    siteName: "PeakCam",
    images: [{ url: `${SITE_URL}/opengraph-image`, width: 1200, height: 630, alt: "Interactive Ski Resort Map" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Interactive Ski Resort Map",
    description:
      "Explore ski resorts on an interactive map with live snow data and weather radar.",
    images: [`${SITE_URL}/opengraph-image`],
  },
  alternates: { canonical: `${SITE_URL}/map` },
};

export default async function MapPage() {
  // Resort fetch failures propagate so a failed ISR revalidation keeps
  // serving the last good page instead of caching an empty map at 200.
  const [resorts, radarFrames] = await Promise.all([
    getAllResorts(),
    getRadarFrames().catch(() => []),
  ]);

  const now = new Date();

  return (
    <main id="main-content">
      {/* The map canvas carries no heading of its own; this is the page's one
          h1 for assistive tech and crawlers (the sr-only nav below is an h2). */}
      <h1 className="sr-only">Ski Resort Map — Snow Conditions &amp; Webcams</h1>
      {/* Screen-reader equivalent for the map (WCAG 1.1.1). The MapLibre canvas
          (and the whole client-only FullPageMap subtree) exposes no accessible
          representation of its markers, so this server component renders the
          same resorts — with conditions — as a navigable list. Rendered here
          (not inside FullPageMap) so it lands in the SSR HTML, available to
          assistive tech before/without the client map. */}
      <nav aria-label="Ski resorts shown on the map" className="sr-only">
        <h2>Ski resorts on the map</h2>
        <ul>
          {resorts.map((r) => {
            const off = isOffSeason(r.lat, now);
            const base = r.snow_report?.base_depth;
            return (
              <li key={r.slug}>
                <a href={`/resorts/${r.slug}`}>
                  {r.name} — {r.region}, {r.state}.{" "}
                  {off
                    ? "Off-season."
                    : `${r.cond_rating} conditions${base != null ? `, ${base} inch base${isModelEstimate(r.snow_report?.source) ? " (model estimate)" : ""}` : ""}.`}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      {/* The map is client-only (MapLibre needs window and WebGL), so without
          JavaScript the page below never gets past "Loading map…". This is
          the one visible thing such a visitor gets; with scripts on it is
          never rendered. */}
      <noscript>
        <p className="border-b-[1.5px] border-ink bg-cream-50 px-5 py-4 text-sm text-ink">
          The interactive map needs JavaScript. Every resort on it is also in the{" "}
          <Link href="/" className="font-bold underline">resort directory</Link> and the{" "}
          <Link href="/snow-report" className="font-bold underline">snow report</Link>.
        </p>
      </noscript>
      <FullPageMap resorts={resorts} radarFrames={radarFrames} />
    </main>
  );
}
