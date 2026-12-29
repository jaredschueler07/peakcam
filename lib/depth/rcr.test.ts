import assert from "node:assert/strict";
import test from "node:test";
import { rcrSources } from "./rcr";
import { MAX_BODY } from "./report-body";

const DATE_LINE =
  `if (parent.document.getElementById('snowReportTH_SnowreportRecentSnowSaveDate')) {parent.document.getElementById('snowReportTH_SnowreportRecentSnowSaveDate').innerHTML= "DECEMBER 29, 2026 | 10:11am ";}`;
const BASE_LINE =
  `if (parent.document.getElementById('snowReportNewSnowFallPack')) {parent.document.getElementById('snowReportNewSnowFallPack').innerHTML= "146 ";}`;
const CAMS = {
  fernie: `if (parent.document.getElementById('snowReportCam1url')) {parent.document.getElementById('snowReportCam1url').src= "https://secure.skircr.com/cams/fecam6/image.jpg";}`,
  kimberley: `if (parent.document.getElementById('snowReportCam1url')) {parent.document.getElementById('snowReportCam1url').src= "https://secure.skircr.com/cams/kmcam1/kmcam1.jpg";}`,
  "kicking-horse": `if (parent.document.getElementById('snowReportCam1url')) {parent.document.getElementById('snowReportCam1url').src= "https://secure.skircr.com/cams/khcam5/stairway.jpg";}`,
  nakiska: `if (parent.document.getElementById('snowReportCam3url')) {parent.document.getElementById('snowReportCam3url').src= "https://secure.skircr.com/cams/nacam3/nacam3.jpg";}`,
} as const;

type Slug = keyof typeof CAMS;

function source(slug: Slug) {
  const found = rcrSources.find((s) => s.slug === slug);
  assert.ok(found, slug);
  return found;
}

const feed = (lines: string[], extra = "") => `<html><body><script>${lines.join("\n")}</script>${extra}</body></html>`;
const valid = (slug: Slug, date = DATE_LINE, base = BASE_LINE, extraLines: string[] = []) =>
  feed([date, base, CAMS[slug], ...extraLines]);
test("rcrSources maps canonical URLs and same-origin refresh feeds for all 4 resorts", () => {
  assert.deepEqual(
    rcrSources.map(({ slug, url, feedUrl }) => [slug, url, feedUrl]),
    [
      ["fernie", "https://skifernie.com/conditions/snow-report/", "https://skifernie.com/refresh/refresh.php"],
      ["kimberley", "https://skikimberley.com/conditions/snow-report/", "https://skikimberley.com/refresh/refresh.php"],
      ["kicking-horse", "https://kickinghorseresort.com/conditions/snow-report/", "https://kickinghorseresort.com/refresh/refresh.php"],
      ["nakiska", "https://skinakiska.com/conditions/snow-report/", "https://skinakiska.com/refresh/refresh.php"],
    ],
  );
});

test("RCR binds the metric base and recent snow timestamp to a single resort", () => {
  for (const slug of Object.keys(CAMS) as Slug[]) {
    const { parse } = source(slug);
    assert.deepEqual(parse(valid(slug)), {
      minIn:57, maxIn:57, observedAt:"2026-12-29T16:11:00.000Z", label:"Base",
    });
    const other = slug === "fernie" ? "nakiska" : "fernie";
    assert.equal(parse(valid(other)), null);
    assert.equal(parse(valid(slug, DATE_LINE, BASE_LINE, [CAMS[other]])), null);
  }
});

test("RCR refuses duplicate, commented out, missing, mislabeled or malformed observations", () => {
  const { parse } = source("fernie");
  const good = valid("fernie");
  for (const body of [
    "", "x".repeat(MAX_BODY + 1), valid("fernie", DATE_LINE, BASE_LINE, [BASE_LINE]),
    valid("fernie", DATE_LINE, BASE_LINE, [DATE_LINE]), feed([DATE_LINE, BASE_LINE]),
    good.replace(BASE_LINE, "// " + BASE_LINE), good.replace(BASE_LINE, "/*\n" + BASE_LINE + "\n*/"),
    good.replaceAll("snowReportNewSnowFallPack", "snowReportNewSnowFallYTD"),
    good.replaceAll("RecentSnowSaveDate", "LiftsSaveDate"),
    good.replace("secure.skircr.com", "wrong.example"), good.replace("10:11am", "13:99pm"),
    good.replace("DECEMBER 29", "FEBRUARY 31"), "<!--" + good + "-->",
    ...["0", "1526", "-1", "146in", "87.5", ""].map(x => good.replace("146", x)),
  ]) assert.equal(parse(body), null);
});
