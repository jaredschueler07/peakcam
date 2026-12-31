"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { isOffSeason } from "@/lib/map-utils";
import { useHydrated } from "@/lib/use-hydrated";
import { parseResortSlugsParam, parseThresholdParam, suggestMoreResorts } from "@/lib/alerts/client";
import { PowderAlertForm, type AlertResort, type PowderAlertSubscription } from "./PowderAlertForm";

/**
 * Headline + lede for /alerts. The server renders it in the Suspense fallback
 * (so the static HTML carries the h1 for crawlers) and the client renders it
 * again once the query string is known — with the same props in the common
 * case, so nothing visibly changes.
 */
export function AlertsIntro({ offSeason }: { offSeason: boolean }) {
  return (
    <>
      <h1 className="font-display text-4xl font-black text-ink">
        {offSeason ? "First snow is coming. Hear about it first." : "Never miss a storm day."}
      </h1>
      <p className="my-5 text-lg text-bark">
        {offSeason
          ? "Pick your mountains and a fresh-snow threshold — we email you the morning it happens."
          : "Choose your mountains and how much fresh snow makes the trip worthwhile. We’ll email you when conditions meet your threshold."}
      </p>
    </>
  );
}

/**
 * What the static HTML of /alerts holds where AlertsPageContent renders once
 * the browser has the query string: the intro and the real picker, inside a
 * disabled fieldset. useSearchParams makes Next client-render
 * AlertsPageContent on this static route, so the prerendered page carries
 * this Suspense fallback instead; until 2026-12-09 that was an empty box, a
 * signup page with no field in its HTML. The fieldset keeps every control in
 * the accessibility tree but unusable: React replaces this markup rather than
 * hydrating it, so anything typed or picked here would be lost in the swap.
 */
export function AlertsFallback({ resorts, offSeason }: { resorts: AlertResort[]; offSeason: boolean }) {
  return (
    <>
      <AlertsIntro offSeason={offSeason} />
      <fieldset
        disabled
        aria-label="Powder alert signup (loading)"
        className="min-w-0 rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp"
      >
        <PowderAlertForm resorts={resorts} source="alerts_page" />
      </fieldset>
    </>
  );
}

/**
 * The interactive half of /alerts. Reads `?resort=slug,slug` and `?threshold=`
 * on the client only (useSearchParams) so the page itself stays static.
 */
export function AlertsPageContent({ resorts, initialOffSeason }: { resorts: AlertResort[]; initialOffSeason: boolean }) {
  const params = useSearchParams();
  const hydrated = useHydrated();
  const slugs = useMemo(() => parseResortSlugsParam(params?.get("resort") ?? null), [params]);
  const threshold = parseThresholdParam(params?.get("threshold") ?? null);
  // Keep the season consistent during a visit, including on deep links.
  const [now] = useState(() => new Date());
  const first = slugs.length > 0 ? resorts.find((r) => r.slug === slugs[0]) : undefined;
  // A deep link to an Andes resort in July is in season even though the
  // northern default says otherwise.
  const offSeason = first ? isOffSeason(first.lat, now) : initialOffSeason;
  const [subscription, setSubscription] = useState<PowderAlertSubscription | null>(null);
  const suggestions = useMemo(
    () => (subscription ? suggestMoreResorts(resorts, subscription.resortIds) : []),
    [resorts, subscription]
  );

  // A request-rendered page can resolve the query string before Suspense
  // shows its fallback. Don't offer a picker that loses the first selection.
  if (!hydrated) return <AlertsFallback resorts={resorts} offSeason={initialOffSeason} />;

  return (
    <>
      <AlertsIntro offSeason={offSeason} />
      <div className="rounded-[18px] border-[1.5px] border-ink bg-cream-50 shadow-stamp">
        <PowderAlertForm
          key={slugs.join(",")}
          resorts={resorts}
          preselectedSlugs={slugs}
          preselectedThreshold={threshold}
          source="alerts_page"
          onDone={setSubscription}
          doneExtra={suggestions.length > 0 ? <MoreMountains resorts={suggestions} /> : null}
        />
      </div>
    </>
  );
}

// The subscribe endpoint never edits an address that is already subscribed
// (lib/alerts/subscribe-core.ts), so re-posting with more resorts would only
// re-send the manage link. Additions go through that link; these chips point
// at the resort pages so the suggestion is still worth a click.
function MoreMountains({ resorts }: { resorts: AlertResort[] }) {
  return (
    <div className="mt-6 border-t border-ink/15 pt-5 text-left">
      <h3 className="font-display text-lg font-bold text-ink">Add more mountains</h3>
      <p className="mt-1 text-sm text-bark">
        The link in your email adds or removes mountains in one click. A few worth watching:
      </p>
      <ul className="mt-3 flex flex-wrap gap-1.5">
        {resorts.map((r) => (
          <li key={r.id}>
            <Link
              href={`/resorts/${r.slug}`}
              className="inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-bark bg-cream-50 px-3 py-1.5 pointer-coarse:min-h-11 text-[13px] font-bold text-ink hover:border-ink"
            >
              {r.name}
              <span className="font-normal text-bark">· {r.state}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
