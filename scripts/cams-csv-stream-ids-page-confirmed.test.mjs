// Dependency-free checks on data/cams.csv stream ids (runs with plain `node --test`).
// The Dec 15 2026 page-confirmed restore: each new id is the stream the resort's own
// cam page embeds or links today, was seen playing as an embed, and shows the same view
// as the ended stream it replaces. Donner's Mountain Cam stays off (the resort lists it
// as down for maintenance).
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
  // Dec 22: the current resort embeds matched live, embeddable streams for these views.
  ["fernie", "Cedar Bowl", "kqgWOPB3E2k", "XOeG7cqi_GU"],
  ["fernie", "Lizard Cam", "JFTcqJhhNJM", "KAMmoKIweUM"],
  ["nakiska", "Big Bear", "2mWC52PaK8k", "t_Q_rt8Rpsg"],
  ["donner-ski-ranch", "Deck Cam", "mkJEeiPqZfY", "ArDIIhAHwWE"],
  // Dec 26: rotated again; the observatory page embeds this id and it was live on the Studio check.
  ["cranmore", "Meister Cam (Mount Washington Observatory)", "bt-MB6GF7e8", "j80QDMVrWXQ"],
  ["el-colorado", "Parador Pista", "FWidaf7LWPY", "r3vGVM_gW64"],
  ["volcan-osorno", "Camara VO - Cono VO", "ZnY8VXENFDc", "2uBn7TRSYjI"],
  ["volcan-osorno", "Camara VO - Zona Boleterias", "2bammq8s89w", "BhJ-RasFPTM"],
  // Dec 30: checked in PeakCam's frame. Both previous Magic streams had ended.
  ["magic-mountain", "Magic Mountain Live Webcam", "LQ6IEltIlL0", "1oIZzUYaA8I"],
  ["china-peak", "Summit", "nSiMsuiK6iA", "QDGBc2xzH1w"],
  ["china-peak", "Mid-Mountain", "Qby0EENvksg", "Tu2d8gii-tE"],
  ["china-peak", "Top of Chair 7", "NYodI9Tyqi8", "XY57S1_Dpb0"],
  ["china-peak", "Buckhorn Deck", "8NT8Aoiv0sw", "MXYJ3MO_u1g"],
  ["china-peak", "Boathouse", "h08WRcXaVns", "MPhvhpaC2oY"],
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

test("China Peak keeps one active player per view and its duplicate base stream off", () => {
  const rows = cams.filter(c => c.resort_slug === "china-peak");
  const active = rows.filter(c => c.is_active === "true");
  assert.equal(active.length, 7);
  assert.equal(active.filter(c => c.embed_type === "youtube").length, 5);
  assert.deepEqual(active.filter(c => c.embed_type === "iframe").map(c => [c.name, c.embed_url]), [
    ["Basecam", "https://g1.ipcamlive.com/player/player.php?alias=633360d9d6c1c"],
    ["Landing Cam", "https://g1.ipcamlive.com/player/player.php?alias=672266c33e268"],
  ]);
  assert.equal(active.filter(c => c.kind === "base").length, 1);
  const spare = rows.find(c => c.name === "Base Cam" && c.embed_type === "youtube");
  assert.equal(spare?.youtube_id, "Znnb8l3fHdI");
  assert.equal(spare?.is_active, "false");
  assert.ok(!rows.some(c => c.youtube_id === "uGABP9cNvMk"));
});

test("Magic Mountain retired streams stay out of the catalog", () => {
  assert.ok(!cams.some(c => c.resort_slug === "magic-mountain" && ["BO4v8sDQPRs", "G1cdYtmHh-g"].includes(c.youtube_id)));
});

test("offline Donner cams stay inactive", () => {
  for (const name of ["Mountain Cam"]) {
    for (const row of cams.filter((c) => c.resort_slug === "donner-ski-ranch" && c.name === name)) {
      assert.equal(row.is_active, "false", `donner-ski-ranch/${name} should stay off`);
    }
  }
});
