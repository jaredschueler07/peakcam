import { test } from "node:test";
import assert from "node:assert/strict";
import { localDay, resortClockZone } from "./resort-timezone";
import { localClock, localHour } from "./operator-day";
import { pairForecasts } from "./forecast/score";

test("resortClockZone pins BC and AB to fixed UTC offsets from their 2026 transitions", () => {
  assert.equal(resortClockZone(new Date("2026-03-08T09:59:59.999Z"), "America/Vancouver"), "America/Vancouver");
  assert.equal(resortClockZone(new Date("2026-03-08T10:00:00Z"), "America/Vancouver"), "Etc/GMT+7");
  assert.equal(resortClockZone(new Date("2025-12-23T07:05:00Z"), "America/Vancouver"), "America/Vancouver");

  assert.equal(resortClockZone(new Date("2026-03-08T08:59:59.999Z"), "America/Edmonton"), "America/Edmonton");
  assert.equal(resortClockZone(new Date("2026-03-08T09:00:00Z"), "America/Edmonton"), "Etc/GMT+6");
  assert.equal(resortClockZone(new Date("2025-12-23T06:05:00Z"), "America/Edmonton"), "America/Edmonton");

  assert.equal(resortClockZone(new Date("2026-12-23T07:05:00Z"), "America/Los_Angeles"), "America/Los_Angeles");
  assert.equal(resortClockZone(new Date("2026-12-23T06:05:00Z"), "America/Denver"), "America/Denver");
  assert.equal(resortClockZone(new Date("invalid"), "America/Vancouver"), "America/Vancouver");
});

test("localDay, localHour, and localClock roll over on permanent BC/AB offsets and keep controls", () => {
  const zones: string[] = [];
  const RealDTF = Intl.DateTimeFormat;
  Intl.DateTimeFormat = new Proxy(RealDTF, {
    construct(target, args, newTarget) {
      const tz = (args[1] as Intl.DateTimeFormatOptions | undefined)?.timeZone;
      if (tz) zones.push(tz);
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    const van = new Date("2026-12-23T07:05:00Z");
    assert.equal(localDay(van, "America/Vancouver"), "2026-12-23");
    assert.equal(localHour(van, "America/Vancouver"), 0);
    assert.equal(localClock(van, "America/Vancouver"), "00:05");
    assert.equal(localClock(van, "Etc/GMT+7"), "00:05");
    assert.equal(localDay(van, "America/Los_Angeles"), "2026-12-22");
    assert.equal(localHour(van, "America/Los_Angeles"), 23);
    assert.equal(localClock(van, "America/Los_Angeles"), "23:05");

    const edm = new Date("2026-12-23T06:05:00Z");
    assert.equal(localDay(edm, "America/Edmonton"), "2026-12-23");
    assert.equal(localHour(edm, "America/Edmonton"), 0);
    assert.equal(localClock(edm, "America/Edmonton"), "00:05");
    assert.equal(localDay(edm, "America/Denver"), "2026-12-22");
    assert.equal(localHour(edm, "America/Denver"), 23);
    assert.equal(localClock(edm, "America/Denver"), "23:05");

    assert.equal(zones.filter((z) => z === "Etc/GMT+7").length, 3);
    assert.equal(zones.filter((z) => z === "Etc/GMT+6").length, 3);
    assert.ok(!zones.includes("America/Vancouver") && !zones.includes("America/Edmonton"));

    assert.equal(localDay(new Date("2025-12-23T07:05:00Z"), "America/Vancouver"), "2025-12-22");
    assert.equal(localDay(new Date("2025-12-23T06:05:00Z"), "America/Edmonton"), "2025-12-22");

    const measured = new Map([["2026-12-24", 10]]);
    const runs = [{ id: "g", point: "summit" as const, model: "gfs", issuedAt: "2026-12-23T07:05:00Z", horizonDays: 1, daily: [{ date: "2026-12-24", snowfallCm: 9, tempMaxC: null, tempMinC: null, precipProb: null, windGustKmh: null, weatherCode: null }] }];
    zones.length = 0;
    assert.equal(pairForecasts(measured, runs, [1], "America/Vancouver").length, 1);
    assert.ok(!zones.includes("America/Vancouver"));
    assert.equal(pairForecasts(measured, runs, [1], "America/Los_Angeles").length, 0);
    assert.equal(pairForecasts(measured, runs, [1], "Invalid/Zone").length, 1);
  } finally {
    Intl.DateTimeFormat = RealDTF;
  }
});
