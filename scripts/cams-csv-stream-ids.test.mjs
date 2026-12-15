// Dependency-free checks on data/cams.csv stream ids (runs with plain `node --test`).
// The Dec 15 2026 restore pins the 11 rows whose YouTube streams were rotated by
// Mountain High, Calabogie Peaks and Arizona Snowbowl. Each new id was checked
// against the resort's own cam page and played as an embed before it went in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CSV = fileURLToPath(new URL("../data/cams.csv", import.meta.url));

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

const cams = parseCsv(readFileSync(CSV, "utf-8"));

const RESTORED = [
  ["mountain-high", "Upper Chisholm", "LNYP-xJQRvE"],
  ["mountain-high", "Borderline", "4Y52R7M_aH0"],
  ["mountain-high", "West Base", "wERYKNSUFAA"],
  ["mountain-high", "Playground", "JK043cFSnXA"],
  ["mountain-high", "WSC Bullwheel", "58cTDjhnqBk"],
  ["mountain-high", "Yeti's Snowplay", "xSqlQHSc6hA"],
  ["mountain-high", "East Summit", "z52GD2J2IA0"],
  ["mountain-high", "North Lodge", "OicMR8by9XQ"],
  ["calabogie-peaks", "Mountain View Cam", "eERczQdXbaM"],
  ["calabogie-peaks", "Calabogie Peaks Resort Cam", "ze5KdRCa8yY"],
  ["arizona-snowbowl", "Arizona Gondola Camera", "PF7oFF3_qTE"],
];

test("the restored rows carry their verified stream ids and are active", () => {
  for (const [slug, name, id] of RESTORED) {
    const row = cams.find((c) => c.resort_slug === slug && c.youtube_id === id);
    assert.ok(row, `${slug}/${name} should use ${id}`);
    assert.equal(row.name, name, `${id} should belong to ${slug}/${name}`);
    assert.equal(row.embed_type, "youtube");
    assert.equal(row.embed_url, `https://www.youtube.com/embed/${id}`);
    assert.equal(row.is_active, "true", `${slug}/${name} should be active`);
  }
});

test("every youtube row's embed_url points at its own youtube_id", () => {
  for (const c of cams.filter((c) => c.embed_type === "youtube" && c.embed_url)) {
    assert.ok(c.embed_url.includes(c.youtube_id), `${c.resort_slug}/${c.name}: ${c.embed_url} vs ${c.youtube_id}`);
  }
});

test("no stream id is used twice within a resort", () => {
  const seen = new Set();
  for (const c of cams.filter((c) => c.embed_type === "youtube")) {
    const key = `${c.resort_slug}|${c.youtube_id}`;
    assert.ok(!seen.has(key), `duplicate stream ${key}`);
    seen.add(key);
  }
});
