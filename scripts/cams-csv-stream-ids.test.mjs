// Dependency-free checks on data/cams.csv stream ids (runs with plain `node --test`).
// The Dec 15 restore pins 11 rows. Mountain High rotated three streams on Dec 17.
// The replacement IDs below were checked against the resort's own Streams tab,
// exact camera titles and the watch page's live and embeddable verdict on Dec 29.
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
  ["mountain-high", "Upper Chisholm", "kWAbXX6Spbo"],
  ["mountain-high", "Borderline", "mHH2fvPGE6E"],
  ["mountain-high", "West Base", "wERYKNSUFAA"],
  ["mountain-high", "Playground", "JK043cFSnXA"],
  ["mountain-high", "WSC Bullwheel", "58cTDjhnqBk"],
  ["mountain-high", "Yeti's Snowplay", "xSqlQHSc6hA"],
  ["mountain-high", "East Summit", "pyMunW9iHq4"],
  ["mountain-high", "North Lodge", "OicMR8by9XQ"],
  ["la-parva", "Parva Chica", "j-JjlvLkxAQ"],
  ["la-parva", "Escuela de Ski", "SFWOHB7eJRM"],
  ["la-parva", "Cima Tórtolas", "ebY0tHOjaXM"],
  ["la-parva", "Base Alpha", "oCA59qUdDrE"],
  ["la-parva", "Mirador de Fabres", "fiCZYhj2Ymk"],
  ["calabogie-peaks", "Mountain View Cam", "eERczQdXbaM"],
  ["calabogie-peaks", "Calabogie Peaks Resort Cam", "ze5KdRCa8yY"],
  ["arizona-snowbowl", "Arizona Gondola Camera", "PF7oFF3_qTE"],
];

test("the restored rows carry their verified stream ids and are active", () => {
  for (const [slug, name, id] of RESTORED) {
    const matches = cams.filter(c => c.resort_slug === slug && c.name === name && c.is_active === "true");
    assert.equal(matches.length, 1, slug + " / " + name);
    const [row] = matches;
    assert.equal(row.youtube_id, id);
    assert.ok(row, `${slug}/${name} should use ${id}`);
    assert.equal(row.name, name, `${id} should belong to ${slug}/${name}`);
    assert.equal(row.embed_type, "youtube");
    assert.equal(row.embed_url, `https://www.youtube.com/embed/${id}`);
    assert.equal(row.is_active, "true", `${slug}/${name} should be active`);
  }
});

test("retired Mountain High and La Parva stream IDs are absent", () => {
  for (const old of ["LNYP-xJQRvE", "4Y52R7M_aH0", "z52GD2J2IA0", "IXJ24EBzO_s", "Dkx-_pSWjZw", "LYq7Zt-O81Y"]) {
    assert.equal(cams.some(c => c.youtube_id === old || c.embed_url.endsWith("/" + old)), false);
  }
});

test("Heavenly and Roundtop publish the working replacement views without reusing retired names", () => {
  for (const [slug, retired, replacements] of [
    ["heavenly", "Snow Stake", [["Top of Dipper", "heavenlydipper"], ["East Peak", "heavenlyeastpeak"]]],
    ["roundtop", "Summit", [["Roundtop", "roundtop1"], ["Disco", "roundtopdisco"], ["J Bar", "roundtopjbar"]]],
  ]) {
    const active = cams.filter(c => c.resort_slug === slug && c.is_active === "true");
    assert.equal(active.some(c => c.name === retired), false);
    for (const [name, player] of replacements) {
      const url = "https://player.brownrice.com/embed/" + player;
      const views = active.filter(c => c.name === name || c.embed_url === url);
      assert.deepEqual(views.map(c => [c.name, c.embed_type, c.embed_url]), [[name, "iframe", url]]);
    }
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
