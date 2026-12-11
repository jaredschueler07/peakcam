import { test } from "node:test";
import assert from "node:assert";
import { camDisplayName, camElevationFt, camElevationText, withResolvedCamNames } from "./cam-name";

/** Only the fields the naming logic reads; the real rows carry ~20 more. */
function cam(over: Partial<{ name: string; embed_url: string | null; youtube_id: string | null }>) {
  return { name: "", embed_url: null, youtube_id: null, ...over };
}

test("a real name wins, trimmed", () => {
  assert.strictEqual(camDisplayName(cam({ name: "  Summit Express  " })), "Summit Express");
});

test("a blank name falls back to the feed URL's filename", () => {
  assert.strictEqual(
    camDisplayName(cam({ name: "   ", embed_url: "https://cams.example.com/CP/base_lodge.png" })),
    "base lodge",
  );
});

test("a URL with no filename falls back to the host", () => {
  assert.strictEqual(
    camDisplayName(cam({ embed_url: "https://www.cams.example.com/" })),
    "cams.example.com",
  );
});

test("a YouTube-only cam falls back to the stream id, then the generic label", () => {
  assert.strictEqual(camDisplayName(cam({ youtube_id: "dQw4w9WgXcQ" })), "dQw4w9WgXcQ");
  assert.strictEqual(camDisplayName(cam({})), "Live cam");
});

test("callers that would rather omit the element get an empty string", () => {
  assert.strictEqual(camDisplayName(cam({}), ""), "");
});

test("the data edge resolves derivable names but never invents a generic one", () => {
  const rows = [
    cam({ name: "Peak 8" }),
    cam({ name: "", embed_url: "https://cams.example.com/AGS.jpg" }),
    cam({ name: "" }),
  ];
  const resolved = withResolvedCamNames(rows);

  assert.deepStrictEqual(
    resolved.map((c) => c.name),
    ["Peak 8", "AGS", ""],
  );
  // Untouched rows keep their identity, so React sees stable props.
  assert.strictEqual(resolved[0], rows[0]);
  // …and the generic label stays a presentation decision.
  assert.strictEqual(camDisplayName(resolved[2]), "Live cam");
});

test("camElevationFt formats a numeric elevation with its unit and drops everything else", () => {
  assert.strictEqual(camElevationFt("9000"), "9,000′");
  assert.strictEqual(camElevationFt(" 11450 "), "11,450′", "surrounding whitespace is trimmed");
  assert.strictEqual(camElevationFt("6,225 ft"), "6,225′", "approach cam format parses cleanly");
  assert.strictEqual(camElevationFt("8,500′"), "8,500′");
  assert.strictEqual(camElevationFt("850"), "850′");
  assert.strictEqual(camElevationFt(""), null, "a blank cell is not 0′");
  assert.strictEqual(camElevationFt("   "), null, "whitespace is not an elevation, even though it is truthy");
  assert.strictEqual(camElevationFt(null), null);
  assert.strictEqual(camElevationFt("summit"), null, "junk is dropped, not printed as NaN′ or verbatim");
  assert.strictEqual(camElevationFt("0"), null);
  assert.strictEqual(camElevationFt("-40"), null);
  // Audit #15: every production value is a bare digit string like this one,
  // which the homepage tile printed as "11068" with no separator and no unit.
  assert.strictEqual(camElevationFt("11068"), "11,068′");
});

test("camElevationText is the same reading spelled with ft, for JSON-LD and markdown", () => {
  assert.strictEqual(camElevationText("11068"), "11,068 ft");
  assert.strictEqual(camElevationText("11,000 ft"), "11,000 ft", "an already-formatted label is unchanged");
  assert.strictEqual(camElevationText("6225ft"), "6,225 ft");
  assert.strictEqual(camElevationText("8,500′"), "8,500 ft");
  assert.strictEqual(camElevationText("850.4"), "850 ft");
  for (const none of ["", "   ", null, "summit", "0", "-40"]) {
    assert.strictEqual(camElevationText(none), null, `${JSON.stringify(none)} is not an elevation`);
  }
  // One parser: the two formats never disagree about whether a cell is usable.
  for (const cell of ["9000", " 11450 ", "6,225 ft", "", "summit", "0", null]) {
    assert.strictEqual(camElevationText(cell) === null, camElevationFt(cell) === null);
  }
});

// Number() reads more than a person would call a number of feet, and the
// positive check ran before the rounding: "0.4" printed "0′", "0x100" "256′".
test("a cam elevation is plain decimal digits that round to at least one foot", () => {
  for (const cell of ["0.4", "0.49", "0.0", "00", "0 ft"]) {
    assert.strictEqual(camElevationFt(cell), null, `${cell} rounds to zero`);
    assert.strictEqual(camElevationText(cell), null, `${cell} rounds to zero`);
  }
  for (const cell of ["0x100", "0b11", "0o17", "1e3", "+850", ".5", "5.", "1.2.3", "Infinity", "NaN", "１２３"]) {
    assert.strictEqual(camElevationFt(cell), null, `${cell} is not plain decimal digits`);
    assert.strictEqual(camElevationText(cell), null, `${cell} is not plain decimal digits`);
  }
  assert.strictEqual(camElevationFt("9".repeat(400)), null, "a digit run too long to be a finite number");
  // A decimal still rounds to whole feet, and the first value that rounds up to one foot is kept.
  assert.strictEqual(camElevationFt("850.4"), "850′");
  assert.strictEqual(camElevationFt("850.5"), "851′");
  assert.strictEqual(camElevationFt("0.5"), "1′");
  assert.strictEqual(camElevationText("13,050.0 ft"), "13,050 ft");
});
