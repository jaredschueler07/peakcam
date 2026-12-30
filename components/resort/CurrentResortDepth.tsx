"use client";

import { freshOfficialDepth, safeHttpsUrl } from "@/lib/depth/public";
import { useForecastTime } from "@/lib/use-forecast-time";
import { OfficialDepthCallout, type OfficialDepthCalloutProps } from "./SnowDepthDisplay";

/** The server validates the initial report. A cached or open tab can outlive it. */
export function CurrentResortDepth(props: OfficialDepthCalloutProps) {
  const now = useForecastTime();
  if (now === null || freshOfficialDepth({ official_depth: props.depth }, new Date(now))) {
    return <OfficialDepthCallout {...props} />;
  }
  const href = safeHttpsUrl(props.depth.url);
  return (
    <p className="mt-5 text-sm text-bark-dk" data-testid="expired-resort-depth">
      The last resort depth is no longer current.{" "}
      {href && (
        <a href={href} target="_blank" rel="noopener noreferrer" className="font-bold underline underline-offset-2 hover:text-ink">
          Check the resort’s snow report ↗
        </a>
      )}
    </p>
  );
}
