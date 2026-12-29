import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { STATE_NAMES } from "./hubs";
import { searchResorts } from "./resort-search";

const source = readFileSync(new URL("../data/resorts.csv", import.meta.url), "utf8");
assert.ok(!source.includes('"'), "Use a CSV parser once quoted fields are present");
const [header, ...rows] = source.trim().split(/\r?\n/).map(line => line.split(","));
const resorts = rows.map(row => {
  const get = (field: string) => row[header.indexOf(field)];
  return { name: get("name"), slug: get("slug"), state: get("state"), country: get("country"), region: get("region") };
});
const find = (query: string) => searchResorts(resorts, query).map(r => r.slug);

test("every full name and slug returns its own resort first", () => {
  for (const r of resorts) {
    assert.equal(find(r.name)[0], r.slug, r.name);
    assert.equal(find(r.slug)[0], r.slug, r.slug);
  }
});

test("the Big Bear brand includes all three mountain pages in a stable order", () => {
  const mountains = ["bear-mountain", "snow-summit", "snow-valley"];
  for (const query of ["Big Bear", "Big-Bear", "bigbear", "Big Bear Mountain Resort", "BBMR", "Big Bear CA"]) {
    assert.deepEqual(find(query), mountains, query);
  }
  assert.deepEqual(find("Big Bear Lake"), mountains.slice(0, 2));
  assert.deepEqual(find("Bear Mountain"), ["bear-mountain"]);
  const options = resorts.filter(r => mountains.includes(r.slug)).reverse().map(({ name, slug }) => ({ name, slug }));
  assert.deepEqual(searchResorts(options, "Big Bear").map(r => r.slug), mountains);
});

test("Brighton prioritizes Utah and supports an explicit location for either mountain", () => {
  assert.deepEqual(find("Brighton"), ["brighton", "mt-brighton"]);
  for (const query of ["Brighton Resort", "brighton UT", "Brighton, Utah"]) assert.deepEqual(find(query), ["brighton"]);
  for (const query of ["Mt Brighton", "Mount Brighton", "brighton michigan"]) assert.deepEqual(find(query), ["mt-brighton"]);
  assert.deepEqual(find("big cottonwood canyon").sort(), ["brighton", "solitude"]);
});

test("state and province names and codes do not leak other regions into the results", () => {
  for (const code of new Set(resorts.map(r => r.state))) {
    const expected = resorts.filter(r => r.state === code).map(r => r.slug).sort();
    for (const query of [code, STATE_NAMES[code] ?? code]) assert.deepEqual(find(query).sort(), expected, query);
  }
  assert.deepEqual(find("Whistler CA"), []);
  assert.deepEqual(find("Whistler Canada"), ["whistler-blackcomb"]);
});

test("exact regions remain complete even when a resort name starts with the same words", () => {
  for (const region of new Set(resorts.map(r => r.region).filter(Boolean))) {
    const matches = new Set(find(region));
    for (const r of resorts.filter(r => r.region === region)) assert.ok(matches.has(r.slug), region + " / " + r.slug);
  }
});

test("common names, nicknames, accented names and bounded typo recovery", () => {
  for (const [query, slug] of Object.entries({
    Vail: "vail", Alta: "alta", Breck: "breckenridge", "A-Basin": "arapahoe-basin", Squaw: "palisades-tahoe",
    "Las Lenas": "las-lenas", "Vail Colorado": "vail", Mammtoh: "mammoth", Vial: "vail", "Brightno": "brighton",
  })) assert.equal(find(query)[0], slug, query);
  assert.deepEqual(find("Vail"), ["vail"]);
  assert.deepEqual(find("qzxxy"), []);
  assert.deepEqual(find("x".repeat(1500)), []);
  assert.deepEqual(searchResorts(resorts, "  "), resorts);
});
