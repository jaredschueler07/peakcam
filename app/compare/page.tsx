import { cache } from "react";
import type { Metadata } from "next";
import { getAllResorts } from "@/lib/supabase";
import { loadHeadlineScores } from "@/lib/headline-scores";
import type { HeadlineScoreIndex } from "@/lib/headline-rating";
import { ComparePage } from "@/components/compare/ComparePage";
import { compareTitle, isCompareIndexable, parseCompareSlugs, resolveCompareResorts } from "@/lib/compare-params";
import type { ResortWithData } from "@/lib/types";

import { SITE_URL as BASE_URL } from "@/lib/site";

export const revalidate = 3600;

/**
 * `resorts` can arrive as a comma list (`?resorts=vail,alta`) OR as a repeated
 * key (`?resorts=vail&resorts=alta`), which Next.js surfaces as a string[].
 * Both go through `parseCompareSlugs`.
 */
interface Props {
  searchParams: Promise<{ resorts?: string | string[] }>;
}

async function readComparison({ searchParams }: Props) {
  // Let Next defer this page until a request supplies the search parameters.
  // parseCompareSlugs already handles missing, repeated and malformed values.
  const params = await searchParams;
  return loadComparison(...parseCompareSlugs(params?.resorts));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slugs, resorts } = await readComparison(props);
  const description =
    "Side-by-side snow depth, new snow, trail counts, and webcam comparison for ski resorts across North & South America.";
  const pageUrl = `${BASE_URL}/compare`;
  return {
    title: { absolute: compareTitle(resorts.length) },
    description,
    // Canonicalize to the bare /compare URL regardless of ?resorts= — the
    // query param produces unbounded combinations that shouldn't each be
    // treated as a distinct indexable page.
    alternates: { canonical: pageUrl },
    // The canonical alone was not enough: Google indexed `/compare?resorts=x`
    // stubs and ranked them instead of /resorts/x for "<resort> cam" queries.
    // noindex is a directive; `follow` keeps the resort links crawlable so
    // the signals still flow to the pages that should rank.
    ...(isCompareIndexable(slugs) ? {} : { robots: { index: false, follow: true } }),
    // The root layout's openGraph is replaced, not merged, once a page sets
    // its own — so siteName is repeated here.
    openGraph: {
      type: "website",
      url: pageUrl,
      title: "Compare Ski Resorts Side by Side",
      description,
      siteName: "PeakCam",
      images: [{ url: `${BASE_URL}/opengraph-image`, width: 1200, height: 630, alt: "Compare Ski Resorts Side by Side" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "Compare Ski Resorts Side by Side",
      description,
      images: [`${BASE_URL}/opengraph-image`],
    },
  };
}

// Share the lookup between metadata and the page for this request. Primitive
// slug arguments give React the same cache key for both calls.
const loadComparison = cache(async (...slugs: string[]) => {
  // This route reads `searchParams`, which makes it dynamic (server-rendered
  // per request) regardless of the `revalidate` export above — there is no
  // cached ISR entry for a DB outage to fall back to. The failure is caught
  // rather than allowed to propagate, but it is never swallowed: `loadFailed`
  // drives an explicit "couldn't load" notice, so the page can't silently
  // render as an empty comparison. Anything else that throws while rendering
  // still lands on the route's error.tsx boundary.
  let allResorts: ResortWithData[] = [];
  // loadHeadlineScores() never throws: a score outage leaves the index empty and
  // every verdict on the conditions rating, and is not a failed load.
  let headlineScores: HeadlineScoreIndex = {};
  let loadFailed = false;
  try {
    [allResorts, headlineScores] = await Promise.all([getAllResorts({ observedDates: true }), loadHeadlineScores()]);
  } catch {
    loadFailed = true;
    console.warn("[PeakCam] Could not fetch resorts for compare page.");
  }
  if (!Array.isArray(allResorts)) allResorts = [];

  return { slugs, allResorts, headlineScores, loadFailed, ...resolveCompareResorts(allResorts, slugs) };
});

export default async function ComparePageRoute(props: Props) {
  const { allResorts, resorts, missingSlugs, loadFailed, headlineScores } = await readComparison(props);
  return (
    <main id="main-content">
      <ComparePage
        allResorts={allResorts}
        initialResorts={resorts}
        missingSlugs={loadFailed ? [] : missingSlugs}
        loadFailed={loadFailed}
        headlineScores={headlineScores}
      />
    </main>
  );
}
