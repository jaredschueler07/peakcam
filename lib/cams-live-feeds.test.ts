import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "csv-parse/sync";
import { cameraPreview } from "./cam-preview";
import { camEmbedSrc } from "./cam-url";
import type { Cam } from "./types";

// The Dec 26 2026 feed check found these cams live. Each one must reach a
// visitor: a player from an approved origin plus a provider still, or, for the
// EarthCam share pages PeakCam has no still for, a link out.
type Row = Record<string, string>;
const rows = parse(readFileSync(resolve(__dirname, "../data/cams.csv"), "utf-8"), {
  columns: true, skip_empty_lines: true, trim: true, relax_column_count: true,
}) as Row[];
const active = (slug: string): Cam[] => rows
  .filter((r) => r.resort_slug === slug && r.is_active === "true")
  .map((r) => ({ ...r, embed_url: r.embed_url || null, youtube_id: r.youtube_id || null, is_active: true }) as unknown as Cam);

const PREVIEWS: Record<string, string[]> = {
  "afton-alps": ["aftonaframe", "aftonterrain", "aftonhighlandschalet"],
  "big-boulder": ["bigboulderlpark", "bigboulder1"],
  "boston-mills": ["bostonmills1", "bostonmills2", "brandywine2"],
  "hidden-valley": ["hiddenvalleymobase"],
  "jack-frost": ["jackfrost2"],
  "laurel-mountain": ["laurelmainlodge"],
  "mad-river-mountain": ["madriver2"],
  "mt-brighton": ["brightonlodge", "brightonpark"],
  "wilmot-mountain": ["wilmotwalts"],
  snowriver: ["alias=jacksoncreeksummit", "alias=brbtop"],
  quechee: ["_sqmJgM7X3c"],
  cranmore: ["bt-MB6GF7e8"],
  "nordic-valley": ["Pkcqc6t4Tmg"],
};

test("each feed confirmed live has an approved player and a provider still", () => {
  for (const [slug, feeds] of Object.entries(PREVIEWS)) {
    const cams = active(slug);
    for (const feed of feeds) {
      const matches = cams.filter((cam) => {
        const src = camEmbedSrc(cam);
        if (!src) return false;
        const url = new URL(src);
        return feed.startsWith("alias=")
          ? url.searchParams.get("alias") === feed.slice("alias=".length)
          : url.pathname.split("/").at(-1) === feed;
      });
      assert.equal(matches.length, 1, `${slug}/${feed} unique active player`);
      assert.ok(cameraPreview(matches[0])?.src.includes(feed), `${slug}/${feed} still`);
    }
  }
});

test("Bretton Woods' EarthCam pages open as links", () => {
  const links = active("bretton-woods").filter((c) => c.embed_type === "link");
  assert.deepEqual(links.map((c) => c.name).sort(), ["Base Lodge", "Presidential Range"]);
  for (const cam of links) assert.equal(new URL(camEmbedSrc(cam)!).origin, "https://share.earthcam.net");
});

test("the Brandywine trail map cam stays out while its stream is offline", () => {
  const cams = active("boston-mills");
  assert.deepEqual(cams.filter((cam) => /brandywine/i.test(cam.name)).map((cam) => cam.name), ["Brandywine Terrain Park"]);
  assert.ok(!rows.some((r) => r.is_active === "true" && /\bbrandywine1\b/i.test(r.embed_url)));
});
