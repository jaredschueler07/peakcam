import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, retiredRowsFilter, toDateOrNull, toOpeningRecord, toVerifiedOpening } from "./seed-resort-openings.mjs";

// Importing the seeder must never touch the database: main() only runs when
// the file is the process entry point.

test("toDateOrNull: blank is null, a real day passes, anything else throws with the slug and column", () => {
  assert.equal(toDateOrNull("", "confirmed_open", "mammoth"), null);
  assert.equal(toDateOrNull(undefined, "confirmed_open", "mammoth"), null);
  assert.equal(toDateOrNull("2026-11-13", "confirmed_open", "mammoth"), "2026-11-13");
  assert.throws(() => toDateOrNull("11/13/2026", "confirmed_open", "mammoth"), /mammoth: confirmed_open "11\/13\/2026"/);
  assert.throws(() => toDateOrNull("2026-11-13T00:00:00Z", "projected_open", "vail"), /vail: projected_open/);
  assert.throws(() => toDateOrNull("2026-02-30", "projected_open", "vail"), /vail: projected_open/);
  assert.throws(() => toDateOrNull("2025-02-29", "confirmed_open", "alta"), /alta: confirmed_open/);
});

test("toOpeningRecord maps a CSV line to a resort_openings row and rejects a dateless one", () => {
  const record = toOpeningRecord("resort-uuid", {
    slug: "mammoth",
    season: "2026-27",
    projected_open: "",
    confirmed_open: "2026-11-13",
    closing_date: "",
    source_url: "https://www.mammothmountain.com/",
    notes: "",
  });
  assert.equal(record.resort_id, "resort-uuid");
  assert.equal(record.season, "2026-27");
  assert.equal(record.projected_open, null);
  assert.equal(record.confirmed_open, "2026-11-13");
  assert.equal(record.closing_date, null);
  assert.equal(record.source_url, "https://www.mammothmountain.com/");
  assert.equal(record.notes, null);
  assert.match(record.updated_at, /^\d{4}-\d{2}-\d{2}T/);

  // Retracting a date means deleting the line (the seed then retires the
  // row), not blanking every column.
  assert.throws(
    () => toOpeningRecord("resort-uuid", { slug: "mammoth", projected_open: "", confirmed_open: "", closing_date: "" }),
    /mammoth: row has no projected_open, confirmed_open or closing_date — delete the line/
  );
  assert.throws(() => toOpeningRecord("resort-uuid", { slug: "" }), /no slug/);
});

test("retiredRowsFilter selects every row whose resort is not in the CSV, quoted like fetchResortIds", () => {
  assert.equal(
    retiredRowsFilter(["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"]),
    "resort_id=not.in.(%2211111111-1111-1111-1111-111111111111%22,%2222222222-2222-2222-2222-222222222222%22)"
  );
  // Quotes and backslashes cannot break out of the operand.
  assert.equal(retiredRowsFilter(['a"b\\c']), "resort_id=not.in.(%22abc%22)");
  // An empty keep-list would match the whole table; the seeder never gets
  // here (it returns early with no records), but the helper refuses anyway.
  assert.throws(() => retiredRowsFilter([]), /refusing to match every row/);
});

test("parseCsv keeps quoted commas inside a field and trims every cell", () => {
  const rows = parseCsv(
    'slug,season,projected_open,confirmed_open,closing_date,source_url,notes\n' +
      'mammoth,2026-27,,2026-11-13,,https://example.com/a,"Opens Nov 13, weather permitting"\n' +
      ' vail , 2026-27 ,2026-11-13,,,https://example.com/b,\n'
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].notes, "Opens Nov 13, weather permitting");
  assert.equal(rows[1].slug, "vail");
  assert.equal(rows[1].season, "2026-27");
  assert.equal(rows[1].notes, "");
  assert.deepEqual(parseCsv("slug,season\n"), [], "a header alone is no rows");
});

test("toVerifiedOpening (migration 038): a person-verified first public day, never a future one, and an empty cell changes nothing", () => {
  const row = { slug: "whitewater", confirmed_open: "2026-12-11", closing_date: "", source_url: "https://whitewatermountainresort.com/conditions/" };
  // No column, or an empty cell: the database's verified_open (perhaps the lift feed's) is left alone.
  assert.equal(toVerifiedOpening(row, "2026-12-15"), null);
  assert.equal(toVerifiedOpening({ ...row, verified_open: "" }, "2026-12-15"), null);
  // Whitewater, no lift feed: opened Dec 11 after the Dec 4 date was postponed.
  const v = toVerifiedOpening({ ...row, verified_open: "2026-12-11" }, "2026-12-15");
  assert.equal(v.verified_open, "2026-12-11");
  assert.match(v.verified_open_evidence, /verified by a person.*whitewatermountainresort\.com/);
  // Same-day verification is fine; a day still ahead is an announcement.
  assert.equal(toVerifiedOpening({ ...row, verified_open: "2026-12-15" }, "2026-12-15").verified_open, "2026-12-15");
  assert.throws(() => toVerifiedOpening({ ...row, verified_open: "2026-12-16" }, "2026-12-15"), /whitewater: verified_open 2026-12-16 is after today/);
  assert.throws(() => toVerifiedOpening({ ...row, verified_open: "12/11/2026" }, "2026-12-15"), /whitewater: verified_open/);
  assert.throws(() => toVerifiedOpening({ ...row, closing_date: "2026-04-04", verified_open: "2026-12-11" }, "2026-12-15"), /after its closing_date/);
  // A person's check: a first day by default, open-by when the first day is not known.
  assert.equal(v.verified_open_basis, "first_day");
  assert.equal(v.verified_open_source, "day_of_check");
  const by = toVerifiedOpening({ ...row, slug: "nakiska", verified_open: "2026-11-21", verified_open_basis: "open_by" }, "2026-12-15");
  assert.equal(by.verified_open_basis, "open_by");
  assert.match(by.verified_open_evidence, /first day unknown/);
  assert.throws(() => toVerifiedOpening({ ...row, verified_open: "2026-12-11", verified_open_basis: "announced" }, "2026-12-15"), /must be first_day or open_by/);
});

test("a CSV line's verified_open never reaches the bulk upsert, so an empty cell cannot erase a feed-verified day", () => {
  const record = toOpeningRecord("resort-uuid", { slug: "telluride", season: "2026-27", projected_open: "", confirmed_open: "2026-12-11", closing_date: "", source_url: "", notes: "", verified_open: "" });
  assert.equal("verified_open" in record, false);
  assert.equal("verified_open_evidence" in record, false);
  assert.equal("verified_open_basis" in record, false);
  assert.equal("verified_open_source" in record, false);
});
