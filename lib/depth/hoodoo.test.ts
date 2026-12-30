import assert from "node:assert/strict";
import test from "node:test";
import { hoodooSource } from "./hoodoo";

const HEADER = "Date and time, Temp(F) 5700',Humi(%) 5700',Wind_Spd(mph) 5700',Wind_Dir(deg) 5700',Barometer(in) 5700',Snow_depth(in) 5000',Temp(F) 5000',Rain(0.01\") 4800'";
const row = (ts: string, depth: string, temp = "30.8") =>
  `${ts}, ${temp}, 90.0, 20.0, 180.0, 29.2, ${depth}, 32.0, 0`;
const csv = (rows: string[], header = HEADER, eol = "\r\n") => `${header}${eol}${rows.join(eol)}${eol}`;
const tsAt = (i: number) =>
  `2026 12/29 ${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;

test("hoodooSource metadata and basic rounding parse", () => {
  assert.equal(hoodooSource.slug, "hoodoo");
  assert.equal(hoodooSource.url, "https://hoodoo.com/the-mountain/mountain-conditions/");
  assert.equal(hoodooSource.feedUrl, "https://santiampsp.org/wx/Hoodoo_Butte_12_hour_summary.CSV");
  const body = csv([row("2026 12/29 16:20", "39.6"), row("2026 12/29 16:25", " 39.8 ")]);
  assert.deepEqual(hoodooSource.parse(body, new Date("2030-01-01T00:00:00Z")), {
    minIn: 40,
    maxIn: 40,
    observedAt: "2026-12-30T00:25:00.000Z",
    label: "Ski patrol sensor (5,000 ft)",
  });
  assert.equal(hoodooSource.parse(csv([row("2026 07/15 10:00", "0.5")]))?.minIn, 1);
  assert.equal(hoodooSource.parse(csv([row("2026 07/15 10:00", "0.5")]))?.observedAt, "2026-07-15T17:00:00.000Z");
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "600")]))?.maxIn, 600);
});

test("skips trailing blank depths within 15 minutes and allows non-consecutive intervals", () => {
  const ok = csv([row("2026 12/29 16:00", "39.4"), row("2026 12/29 16:15", "     ")]);
  assert.deepEqual(hoodooSource.parse(ok), {
    minIn: 39,
    maxIn: 39,
    observedAt: "2026-12-30T00:00:00.000Z",
    label: "Ski patrol sensor (5,000 ft)",
  });
  const stale = csv([row("2026 12/29 16:00", "39.4"), row("2026 12/29 16:20", "     ")]);
  assert.equal(hoodooSource.parse(stale), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "     ")])), null);
});

test("does not skip past bad, zero, negative, or impossible depths", () => {
  for (const bad of ["0", "0.4", "-1", "NaN", "Infinity", "600.1", "601", "abc", "1e2", '"39.8"']) {
    assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:20", "39.8"), row("2026 12/29 16:25", bad)])), null, bad);
    assert.equal(
      hoodooSource.parse(csv([row("2026 12/29 16:15", "39.8"), row("2026 12/29 16:20", bad), row("2026 12/29 16:25", "")])),
      null,
      `blank after ${bad}`,
    );
  }
});

test("rejects malformed headers, rows, and size limits", () => {
  assert.equal(hoodooSource.parse(""), null);
  assert.equal(hoodooSource.parse(HEADER), null);
  assert.equal(hoodooSource.parse(csv([])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "39.8")], HEADER.replace("Snow_depth(in)", "Snow_depth(cm)"))), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "39.8")], HEADER.replace("Date and time", '"Date and time"'))), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:20", "39.8"), "", row("2026 12/29 16:25", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv(["2026 12/29 16:25, 39.8"])), null);
  assert.equal(hoodooSource.parse(csv([`${row("2026 12/29 16:25", "39.8")}, 0`])), null);
  const rows160 = Array.from({ length: 160 }, (_, i) => row(tsAt(i), "39.8"));
  assert.equal(hoodooSource.parse(csv(rows160))?.observedAt, "2026-12-29T21:15:00.000Z");
  assert.equal(hoodooSource.parse(csv([...rows160, row(tsAt(160), "39.8")])), null);
  const base = `${HEADER}\r\n${row("2026 12/29 16:25", "39.8")}`;
  assert.equal(hoodooSource.parse(base.padEnd(64 * 1024, " "))?.minIn, 40);
  assert.equal(hoodooSource.parse(base.padEnd(64 * 1024 + 1, " ")), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "39.8", "é".repeat(33_000))])), null);
});

test("rejects invalid, non-5-minute, duplicate, out-of-order, and ambiguous timestamps", () => {
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:24", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026-12-29 16:25", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25:00", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 02/29 12:00", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 03/08 02:30", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 11/01 01:30", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "39.8"), row("2026 12/29 16:25", "39.8")])), null);
  assert.equal(hoodooSource.parse(csv([row("2026 12/29 16:25", "39.8"), row("2026 12/29 16:20", "39.8")])), null);
});
