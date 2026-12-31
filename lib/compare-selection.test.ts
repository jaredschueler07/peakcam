import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCompareHref, compareTitle, parseCompareSlugs, resolveCompareResorts } from "./compare-params";

test("repeated and comma-separated resort keys preserve selection order and identify missing resorts", () => {
  const catalog = [{ slug: "vail" }, { slug: "breckenridge" }, { slug: "arapahoe-basin" }];
  const params = new URLSearchParams("resorts=Vail,unknown&resorts=arapahoe-basin,vail,breckenridge");
  const { resorts, missingSlugs } = resolveCompareResorts(catalog, parseCompareSlugs(params.getAll("resorts")));
  assert.deepEqual(resorts, [catalog[0], catalog[2], catalog[1]]);
  assert.deepEqual(missingSlugs, ["unknown"]);
  assert.equal(buildCompareHref(resorts.map((resort) => resort.slug)), "/compare?resorts=vail,arapahoe-basin,breckenridge");
});

test("server and in-place comparison titles cover empty, single and multiple selections", () => {
  assert.equal(compareTitle(0), "Compare Ski Resorts | PeakCam");
  assert.equal(compareTitle(1), "Compare 1 Resort | PeakCam");
  assert.equal(compareTitle(2), "Compare 2 Resorts | PeakCam");
  assert.equal(compareTitle(4), "Compare 4 Resorts | PeakCam");
});
