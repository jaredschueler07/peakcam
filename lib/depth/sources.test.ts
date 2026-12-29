import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { parse } from "csv-parse/sync";
import { safeHttpsUrl } from "./public";
import { resortConditionsUrl } from "./report-link";
import { depthSources } from "./sources";

// The five zero-depth mismatches from the Dec 23 traffic-ranked audit.
const AUDITED_ZERO_SLUGS = ["camelback", "sugar-mountain", "hunter", "snow-summit", "belleayre"] as const;
// All three Big Bear Mountain Resort mountains share the same official report URL.
const BIG_BEAR_SLUGS = ["snow-summit", "bear-mountain", "snow-valley"] as const;
const BIG_BEAR_URL = "https://www.bigbearmountainresort.com/mountain-information";

test("depthSources registry maps unique active CSV resorts with safe HTTPS URLs and parsers", () => {
  const rows = parse(readFileSync(resolve(__dirname, "../../data/resorts.csv"), "utf8"), { columns: true, skip_empty_lines: true }) as { slug: string; is_active: string }[];
  const bySlug = new Map<string, { slug: string; is_active: string }[]>();
  for (const row of rows) bySlug.set(row.slug, [...(bySlug.get(row.slug) ?? []), row]);
  const seen = new Set<string>();
  const urlBySlug = new Map<string, string>();
  let overlaps = 0;
  assert.ok(depthSources.length > 0, "expected at least one depth source");
  const assertActive = (slug: string) => {
    const m = bySlug.get(slug) ?? [];
    assert.equal(m.length === 1 && m[0].is_active === "true", true, `${slug} must have one active CSV row`);
  };
  for (const src of depthSources) {
    assert.equal(seen.has(src.slug), false, `duplicate slug: ${src.slug}`);
    seen.add(src.slug);
    urlBySlug.set(src.slug, src.url);
    assertActive(src.slug);
    assert.ok(src.url && safeHttpsUrl(src.url) === src.url, `unsafe url for ${src.slug}`);
    if (src.feedUrl !== undefined) assert.ok(src.feedUrl && safeHttpsUrl(src.feedUrl) === src.feedUrl, `unsafe feedUrl for ${src.slug}`);
    assert.equal(typeof src.parse, "function", `missing parser for ${src.slug}`);
    assert.equal(src.parse(""), null, `parser must reject empty input for ${src.slug}`);
    const fallback = resortConditionsUrl(src.slug);
    if (fallback !== null) { overlaps += 1; assert.equal(src.url, fallback, `fallback mismatch for ${src.slug}`); }
  }
  assert.ok(overlaps > 0, "expected at least one overlap with resortConditionsUrl");
  for (const slug of AUDITED_ZERO_SLUGS) {
    assertActive(slug);
    const fb = resortConditionsUrl(slug);
    assert.ok(seen.has(slug), `missing audited zero resort: ${slug}`);
    assert.ok(fb && safeHttpsUrl(fb) === fb, `missing or unsafe fallback for ${slug}`);
    assert.equal(fb, urlBySlug.get(slug), `fallback mismatch for ${slug}`);
  }
  for (const slug of BIG_BEAR_SLUGS) {
    assertActive(slug);
    assert.ok(seen.has(slug), `missing Big Bear resort: ${slug}`);
    assert.equal(urlBySlug.get(slug), BIG_BEAR_URL, `source url mismatch for ${slug}`);
    assert.equal(resortConditionsUrl(slug), BIG_BEAR_URL, `fallback mismatch for ${slug}`);
  }
});
