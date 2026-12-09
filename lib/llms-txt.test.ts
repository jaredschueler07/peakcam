import { test } from "node:test";
import assert from "node:assert/strict";
import { llmsResortLine, type LlmsResort } from "./llms-txt";
import type { Cam, SnowReportSource } from "./types";

const SITE = "https://www.peakcam.io";

function cam(is_active = true): Cam {
  return { id: "c", resort_id: "r", name: "Cam", is_active } as Cam;
}

function resort(source: SnowReportSource, base: number | null, new24: number | null, cams: Cam[] = [cam(), cam()]): LlmsResort {
  return { name: "Shames Mountain", slug: "shames-mountain", cams, snow_report: { base_depth: base, new_snow_24h: new24, source } };
}

test("a weather-model row says so after each snow number", () => {
  assert.equal(
    llmsResortLine(resort("open_meteo", 68, 10), SITE),
    '- [Shames Mountain](https://www.peakcam.io/resorts/shames-mountain): 68" base (model est.), 10" new in 24h (model est.), 2 webcams',
  );
});

test("a station row is printed as before, with no model mark", () => {
  const line = llmsResortLine(resort("snotel", 68, 10), SITE);
  assert.equal(line, '- [Shames Mountain](https://www.peakcam.io/resorts/shames-mountain): 68" base, 10" new in 24h, 2 webcams');
  assert.doesNotMatch(line, /model/);
  for (const source of ["manual", "resort", "pipeline"] as SnowReportSource[]) {
    assert.doesNotMatch(llmsResortLine(resort(source, 68, 10), SITE), /model/, source);
  }
});

test("missing numbers drop out; the cam count is plain and nothing on the line is called live", () => {
  // No new snow: the 24 h fact is left out, and the mark stays on the base.
  assert.equal(llmsResortLine(resort("open_meteo", 40, 0, [cam()]), SITE), '- [Shames Mountain](https://www.peakcam.io/resorts/shames-mountain): 40" base (model est.), 1 webcam');
  // Inactive cams are not counted, and a resort with nothing gets a bare link.
  assert.equal(llmsResortLine(resort("open_meteo", null, null, [cam(false)]), SITE), "- [Shames Mountain](https://www.peakcam.io/resorts/shames-mountain)");
  assert.equal(llmsResortLine({ name: "A", slug: "a", cams: [], snow_report: null }, SITE), "- [A](https://www.peakcam.io/resorts/a)");
  assert.doesNotMatch(llmsResortLine(resort("open_meteo", 68, 10, []), SITE), /live/);
  // audit #7: the count is active catalogue rows, not health-checked cams, so it carries no "live" either.
  assert.doesNotMatch(llmsResortLine(resort("open_meteo", 68, 10), SITE), /live/);
  assert.doesNotMatch(llmsResortLine(resort("snotel", 68, 10), SITE), /live/);
});
