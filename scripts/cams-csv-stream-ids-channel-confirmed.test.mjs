// Dependency-free checks on data/cams.csv stream ids (runs with plain `node --test`).
// The Dec 15 2026 channel-confirmed restore: each new id is a live, embeddable stream on
// the operator's own YouTube channel whose picture matched the ended stream's view and the
// resort's current cam page. Grand Targhee's other frozen stills stay off.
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
  ["snow-king", "Mid Mtn", "26IuQ0tUzKQ", "JWflsXXpHRQ"],
  ["snow-king", "Town View Jackson Hole", "qT6o6mtIjxg", "9ID7fhbc_s0"],
  ["snow-king", "Cowboy Coaster & Alpine Slide", "yQmKtrJGHTM", "AaTf07Lvz1A"],
  ["grand-targhee", "Dreamcatcher", "h5l7GbpXV_U", "gtrdream.jpg"],
  // Dec 26: rotated again; the resort page embeds this id and it was live on the Studio check.
  ["nordic-valley", "Nordic Valley Webcam", "Pkcqc6t4Tmg", "lmJzKC4KT6Y"],
  ["el-colorado", "Mirador Cima", "VjSgejxGFEc", "xr0iN3zNe8U"],
];

test("the restored rows carry their verified stream ids and are active", () => {
  for (const [slug, name, id, oldId] of RESTORED) {
    const row = cams.find((c) => c.resort_slug === slug && c.youtube_id === id);
    assert.ok(row, `${slug}/${name} should use ${id}`);
    assert.equal(row.name, name, `${id} should belong to ${slug}/${name}`);
    assert.equal(row.embed_type, "youtube");
    assert.equal(row.embed_url, `https://www.youtube.com/embed/${id}`);
    assert.equal(row.is_active, "true", `${slug}/${name} should be active`);
    assert.ok(!cams.some((c) => c.resort_slug === slug && (c.youtube_id === oldId || c.embed_url.includes(oldId))),
      `${slug}/${name} should no longer reference the ended ${oldId}`);
  }
});

test("frozen Grand Targhee stills stay inactive", () => {
  for (const row of cams.filter((c) => c.resort_slug === "grand-targhee" && c.embed_type === "image")) {
    assert.equal(row.is_active, "false", `grand-targhee/${row.name} should stay off`);
  }
});
