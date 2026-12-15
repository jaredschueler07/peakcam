import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLift, isPublicSkiLift, publicLiftCounts } from "./lift-access";

// Names from production lift feeds (operator_status payloads, 2026-12-15).
test("free and town people-movers are transport, not ski lifts", () => {
  for (const name of ["Free Gondola – Town to MV", "Lara’s Gondola (free access)", "BreckConnect Gondola", "Cabriolet"]) {
    assert.equal(classifyLift(name), "transport", name);
    assert.equal(isPublicSkiLift(name), false, name);
  }
});

test("lifts the public cannot ride to ski are restricted", () => {
  for (const name of [
    "Wonder Carpet (Ski School Only)",
    "Thunder Gulch Carpet (Ski/Ride School Only)",
    "Wild Mountain Carpet (Ski/Ride School Only)",
    "Admin Carpet 1",
    "Tubing Carpet",
    "Tahoe Tubing Carpet",
    "Tube Park Lift",
    "Bubly Tube Park",
    "Tube Lift",
    "Adventure Ridge Tubing #28",
    "Tubing Hill Not Available This Season",
    "Cloudsplitter Gondola Ride | Winter",
    "Pine Marten (Summer)",
    "Mountain Coaster",
    "Giant Swing",
  ]) {
    assert.equal(classifyLift(name), "restricted", name);
  }
});

test("carpets and conveyors are public but beginner lifts", () => {
  for (const name of ["Chipmunk Carpet", "Adult Magic Carpet", "Beginner Area Lifts", "Discovery Conveyor", "Sunkid", "Ski School Carpet", "#13 Public Magic Carpet"]) {
    assert.equal(classifyLift(name), "beginner", name);
    assert.equal(isPublicSkiLift(name), true, name);
  }
});

test("ski lifts with look-alike words stay ski lifts", () => {
  for (const name of [
    "Born Free Express #8",
    "Lava Tube",
    "Town Lift",
    "Chondola",
    "Village Gondola",
    "Base to Base Gondola to Alpine",
    "Cloudsplitter Gondola",
    "Pine Marten",
    "Skyliner Express",
    "Mid-Station Ski School",
    "Silver Queen Gondola",
  ]) {
    assert.equal(classifyLift(name), "skiing", name);
  }
});

test("publicLiftCounts counts public ski lifts only and names what it left out", () => {
  // Telluride, 2026-12-05: the town gondola alone.
  assert.deepEqual(publicLiftCounts({ "Free Gondola – Town to MV": "open", "Village Express": "closed", "Adult Magic Carpet": "closed" }), {
    open: 0,
    skiingOpen: 0,
    total: 2,
    excluded: ["Free Gondola – Town to MV"],
  });
  // Mt. Bachelor, 2026-12-12.
  assert.deepEqual(publicLiftCounts({ "Chipmunk Carpet": "open", "Little Pine": "open", "Pine Marten": "open", "Skyliner Express": "open", Summit: "closed" }), {
    open: 4,
    skiingOpen: 3,
    total: 5,
    excluded: [],
  });
  assert.equal(publicLiftCounts(null), null);
  assert.equal(publicLiftCounts({}), null);
});
