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
  for (const name of ["Chipmunk Carpet", "Adult Magic Carpet", "Beginner Area Lifts", "Discovery Conveyor", "Sunkid", "Ski School Carpet", "#12 Ski School Magic Carpet", "Ski and Ride School Carpet", "#13 Public Magic Carpet"]) {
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
    "Schoolhouse Lift",
    "Schoolyard Express 17",
    "Soli Parks Tow",
    "TELUS Park Chair",
    "Strawberry Park Express",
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

test("ski-school learning lifts and non-lift status lines never count as public skiing", () => {
  // Keystone's "Mid-Station Ski School" is a learning carpet at the ski-school area (Vail's 2016 release lists
  // "Mid-Station Carpet" among beginner learning areas); its status page gives no public-access note, so it is
  // left out rather than counted. Bogus Basin and China Peak list routes and placeholders beside their lifts.
  for (const name of [
    "Mid-Station Ski School",
    "Ski & Ride School",
    "Thunder Gulch Carpet (Ski/Ride School Only)",
    "Uphill Access Routes",
    "Uphill at The Ski Bowl",
    "Terrain Parks",
    "South Quad - Bike Park",
    "*",
    "Tubing Hill Not Available This Season",
  ]) {
    assert.equal(classifyLift(name), "restricted", name);
  }
  // Keystone, 2026-11-20: the ski-school carpet alone is not public skiing.
  assert.deepEqual(publicLiftCounts({ "Mid-Station Ski School": "open", "River Run Gondola": "closed" }), {
    open: 0,
    skiingOpen: 0,
    total: 1,
    excluded: ["Mid-Station Ski School"],
  });
});
