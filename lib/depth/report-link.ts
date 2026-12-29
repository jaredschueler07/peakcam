// Fixed vetted human conditions pages for modeled resorts lacking fresh settled depth.
const RESORT_CONDITIONS_URLS: ReadonlyMap<string, string> = new Map([
  ["china-peak", "https://www.skichinapeak.com/get-the-latest"],
  ["bristol-mountain", "https://www.bristolmountain.com/conditions/"],
  ["beech-mountain", "https://www.beechmountainresort.com/mountain/winter-trail-map/"],
  ["mont-tremblant", "https://www.tremblant.ca/mountain-village/mountain-report"],
  ["wildcat", "https://www.skiwildcat.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["belleayre", "https://www.belleayre.com/mountain/conditions/"],
  ["camelback", "https://conditions.camelbackresort.com/conditions/"],
  ["sugar-mountain", "https://skisugar.com/"],
  ["hunter", "https://www.huntermtn.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["snow-summit", "https://www.bigbearmountainresort.com/mountain-information"],
  ["bear-mountain", "https://www.bigbearmountainresort.com/mountain-information"],
  ["snow-valley", "https://www.bigbearmountainresort.com/mountain-information"],
  ["mammoth", "https://www.mammothmountain.com/on-the-mountain/mountain-report"],
  ["jay-peak", "https://digital.jaypeakresort.com/conditions/snow-report/printable-report/"],
  ["massanutten", "https://www.massresort.com/snow-sports/conditions-webcams/"],
]);

export interface ModelDepthNote {
  text: string;
  href: string | null;
  linkLabel: string | null;
}

export function resortConditionsUrl(slug: string): string | null {
  return RESORT_CONDITIONS_URLS.get(slug) ?? null;
}

export function modelDepthNote(input: {
  slug: string;
  resortName: string;
  kind: "station" | "model" | "other";
  baseDepth: number | null;
  hasOfficialDepth: boolean;
  /** Caller-sanitized fallback URL (via safeExternalUrl). */
  safeFallbackUrl: string | null;
}): ModelDepthNote | null {
  if (input.kind !== "model" || input.hasOfficialDepth) return null;
  const conditionsUrl = resortConditionsUrl(input.slug);
  if (conditionsUrl) {
    return {
      text: input.baseDepth == null
        ? "Current resort depth unavailable here. Open-Meteo estimates snowfall."
        : "Current resort depth unavailable here. Open-Meteo estimates snowfall and snow cover.",
      href: conditionsUrl,
      linkLabel: `${input.resortName} conditions ↗`,
    };
  }
  if (input.baseDepth != null) return null;
  return {
    text: "Resort base not reported. Showing Open-Meteo model estimates.",
    href: input.safeFallbackUrl,
    linkLabel: input.safeFallbackUrl ? `${input.resortName} website ↗` : null,
  };
}
