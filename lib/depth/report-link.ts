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
  // These are links for visitors. A listed page need not supply a dated depth.
  ["afton-alps", "https://www.aftonalps.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["alpine-valley", "https://www.alpinevalleyresort.com/snow-report/"],
  ["attitash", "https://www.attitash.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["berkshire-east", "https://www.berkshireeast.com/winter/mountain-conditions"],
  ["big-boulder", "https://www.jfbb.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["black-mountain-of-maine", "https://skiblackmountain.org/mountain-report"],
  ["blue-mountain-ontario", "https://www.bluemountain.ca/mountain/mountain-report"],
  ["boston-mills", "https://www.bmbw.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["bousquet", "https://bousquetmountain.com/lift-trail-status/"],
  ["buffalo-ski-center", "https://www.buffaloskicenter.com/trail-conditions/"],
  ["butternut", "https://skibutternut.com/the-mountain/trails-conditions/condition-report"],
  ["caberfae-peaks", "https://caberfaepeaks.com/snow-report/"],
  ["calabogie-peaks", "https://calabogie.com/trail-status/"],
  ["camden-snow-bowl", "https://camdensnowbowl.com/current-conditions/"],
  ["catamount", "https://catamountski.com/winter/the-mountain/mountain-conditions"],
  ["crabbe-mountain", "https://www.crabbemountain.com/mountain-report/"],
  ["hidden-valley", "https://www.hiddenvalleyski.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["holiday-valley", "https://www.holidayvalley.com/snow-report/"],
  ["jack-frost", "https://www.jfbb.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["kissing-bridge", "https://www.kissingbridge.com/on-the-slopes/slope-conditions"],
  ["liberty-mountain", "https://www.libertymountainresort.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["lost-valley", "https://www.lostvalleyski.com/trails-conditions/"],
  ["mad-river-mountain", "https://www.skimadriver.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["marquette-mountain", "https://www.marquettemountain.com/the-mountain/lift-terrain-status/"],
  ["montage-mountain", "https://www.montagemountainresorts.com/trails/"],
  ["mount-bohemia", "https://www.mtbohemia.com/current-conditions/"],
  ["mount-st-louis-moonstone", "https://www.mountstlouis.com/status/"],
  ["mountain-creek", "https://mountaincreek.com/skiing-riding/mountain-report/snow-overview/"],
  ["mt-abram", "https://www.mtabram.com/winter/mountain-report/"],
  ["nubs-nob", "https://www.nubsnob.com/conditions-tables/"],
  ["paoli-peaks", "https://www.paolipeaks.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["pine-mountain", "https://www.pinemountainresort.com/skiing/snow-report/"],
  ["pleasant-mountain", "https://www.pleasantmountain.com/mountain-report"],
  ["roundtop", "https://www.skiroundtop.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["schuss-mountain", "https://www.shantycreek.com/ski/conditions-cams/"],
  ["snow-creek", "https://www.skisnowcreek.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["spirit-mountain", "https://spiritmt.com/winter/snow-report/"],
  ["swain", "https://swain.com/trail-report/"],
  ["trollhaugen", "https://trollhaugen.com/snow-report/"],
  ["tyrol-basin", "https://tyrolbasin.com/slope-report/"],
  ["west-mountain", "https://westmountain.com/trail-conditions/"],
  ["whitetail", "https://www.skiwhitetail.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["wild-mountain", "https://www.wildmountain.com/mountain-info/snow-report"],
  ["wilmot-mountain", "https://www.wilmotmountain.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["wintergreen", "https://www.wintergreenresort.com/mountain-report-cams/"],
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
    text: "No current base depth is available here. Open-Meteo estimates new snowfall.",
    href: input.safeFallbackUrl,
    linkLabel: input.safeFallbackUrl ? `${input.resortName} website ↗` : null,
  };
}
