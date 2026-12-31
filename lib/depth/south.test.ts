import { test } from "node:test";
import assert from "node:assert/strict";
import { southSources } from "./south";

const [sandia, cataloochee] = southSources;
function page(url: string, title: string, body: string) {
  return '<html><head><title>' + title + '</title><link rel="canonical" href="' + url + '"></head><body>' + body + '</body></html>';
}
const nm = page(sandia.url, "Snow Report &amp; Conditions - Sandia Peak Ski Area",
  "Snowfall & mountain update December 29, 2026: Welcome. Sandia Peak conditions 24-hour snow 0″ 48-hour snow 0″ 7-day snow 1″ Base depth 12″ Season total 18″ Observed Dec 29, 5:20 am MST · Valid until Dec 30, 5:20 am MST " +
  "Sandia Peak conditions Lifts open 2 / 4 Observed Dec 29, 5:20 am MST · Valid until Dec 30, 5:20 am MST");
const nc = page(cataloochee.url, "Snow Report - Cataloochee Ski Area",
  'Snow Report SKI AREA OPEN! Hours of Operation: 8:30 AM – 10:00 PM Updated: 12/29/2026 at 7:00 AM Road Conditions Roadways are clear 22" - 42" Base Machine Worked Packed Powder Surface');

test("Sandia uses the base, observation clock and validity window for the matching mountain day", () => {
  assert.deepEqual(sandia.parse(nm, new Date("2026-12-29T23:00Z")),
    { minIn: 12, maxIn: 12, label: "Base", observedAt: "2026-12-29T12:20:00.000Z" });
  assert.equal(sandia.parse(nm, new Date("2026-12-30T12:20Z")), null);
  for (const input of [nm.replace("Dec 29,", "Dec 26,"), nm.replace("am MST", "am MDT"),
    nm.replace("12″", "12 cm"), nm.replace("Base depth", "New snow"), nm.replace(sandia.url, cataloochee.url)]) {
    assert.equal(sandia.parse(input), null);
  }
});

test("Sandia accepts the short month/day/year update only for the observed mountain day", () => {
  const short = nm.replace("December 29, 2026:", "12/29/26 –");
  const at = new Date("2026-12-29T23:00Z");
  assert.deepEqual(sandia.parse(short, at), sandia.parse(nm, at));
  assert.equal(sandia.parse(short, new Date("2026-12-30T12:20Z")), null);
  for (const date of ["12/28/26", "11/29/26", "13/29/26", "12/29", "12/29/26/27"]) {
    assert.equal(sandia.parse(short.replace("12/29/26", date), at), null);
  }
  assert.equal(sandia.parse(short.replace("Welcome.", "Snowfall & mountain update December 29, 2026:"), at), null);
  assert.equal(sandia.parse(short.replace("Dec 29,", "Dec 30,"), at), null);
  assert.equal(sandia.parse(short.replace("Dec 30,", "Dec 28,"), at), null);
});

test("Cataloochee reports a local-time base range and rejects ambiguous or incorrect readings", () => {
  assert.deepEqual(cataloochee.parse(nc),
    { minIn: 22, maxIn: 42, label: "Base", observedAt: "2026-12-29T12:00:00.000Z" });
  for (const input of [nc.replace("22", "52"), nc.replace("22", "0"), nc.replace("22", "1.22"),
    nc.replace("22", '-22'), nc.replace("12/29", "02/29"), nc.replace("OPEN", "CLOSED"), nc.replace("Base", "Snowfall"),
    nc.replace("Base", 'Base 15" - 32" Base'), nc.replace("Cataloochee", "Other")]) {
    assert.equal(cataloochee.parse(input), null);
  }
});
