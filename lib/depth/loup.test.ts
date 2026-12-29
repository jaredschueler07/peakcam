import assert from "node:assert/strict";
import test from "node:test";
import { loupSources } from "./loup";
import { syncOfficialDepths } from "./sync";

const url = "https://skitheloup.org/mountain/conditions-weather/";
const source = loupSources[0];
const base = `<figure class="wp-block-table"><table class="has-fixed-layout"><tbody>
  <tr><td><strong>Base<br>Snow</strong></td><td>Top<br>Snow</td><td>Season<br>Snowfall</td></tr>
  <tr><td><strong>12&#8243;</strong></td><td>1&#8243;</td><td>20&#8243;</td></tr>
  </tbody></table><figcaption class="wp-element-caption">As of 12/28/26</figcaption></figure>`;
const page = `<html><head><title>Conditions &#038; Weather &#8211; Ski The Loup</title>
  <link rel="canonical" href="${url}" /></head><body><svg><title>Toggle Menu</title></svg><article id="post-3390">
  <h3>Snowfall</h3><figure><table><tr><td>Overnight Snowfall</td><td>1″</td></tr></table></figure>
  ${base}
  <h2>Status</h2><figure><table><tr><td>GROOMED</td><td>Open</td></tr></table>
  <figcaption class="wp-element-caption">As of 12/29/26</figcaption></figure></article></body></html>`;

test("Loup Loup reads the base column with only its own Pacific report date", () => {
  assert.equal(source.slug, "loup-loup");
  assert.equal(source.url, url);
  assert.deepEqual(source.parse(page), { minIn: 12, maxIn: 12, observedAt: "2026-12-28T08:00:00.000Z", label: "Base (date only)" });
  assert.equal(source.parse(page.replace("12/28/26", "4/5/2027"))?.observedAt, "2027-04-05T07:00:00.000Z");
  assert.equal(source.parse(page.replace(base, `<!--${base}-->${base}`))?.maxIn, 12);
});

test("Loup Loup rejects ambiguous identity, columns, captions and placeholder depths", () => {
  for (const bad of [
    "", page.replace(url, "https://example.org/"), page.replace("Ski The Loup", "Another Resort"), page.replace("post-3390", "post-123"),
    page.replace(base, base + base), page.replace(base, `<script>${base}</script>`), page.replace(base, "<h2>Closed for the season</h2>" + base),
    page.replace("Base<br>Snow", "Top Snow"), page.replace("Top<br>Snow", "Forecast"), page.replace("12/28/26", "02/30/26"),
    page.replace(/<figcaption[^>]*>As of 12\/28\/26<\/figcaption>/, ""), page.replace("12/28/26", "12/28"),
    ...["0″", "601″", "-1″", "12 cm", "12", "--", "10-12″"].map((d) => page.replace("12&#8243;", d)),
  ]) assert.equal(source.parse(bad), null);
});

test("the newer status date cannot refresh stale Loup Loup snow in sync", async () => {
  const run = (body: string) => syncOfficialDepths({
    sources: loupSources, dryRun: true, now: () => new Date("2026-12-29T22:20:00Z"), domainDelayMs: 0, log: () => {},
    fetchImpl: async (input) => new Response(String(input).endsWith("/robots.txt") ? "User-agent: *\nAllow: /" : body),
  });
  assert.deepEqual((await run(page)).failuresByReason, { stale: 1 });
  assert.equal((await run(page.replace("12/28/26", "12/29/26"))).dryRunOk, 1);
});
