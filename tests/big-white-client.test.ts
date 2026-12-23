import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CamEmbed } from "../components/cam/CamEmbed";
import { CamPlayer } from "../components/cam/CamPlayer";
import { LiveWebcams } from "../components/home/LiveWebcams";
import { BIG_WHITE_PAGE } from "../lib/big-white.mjs";
import { cameraPreview, providerStill, structuredDataStill } from "../lib/cam-preview";
import { bigWhiteFrameUrl, bigWhiteSourceUrl, camEmbedSrc } from "../lib/cam-url";
import { camLine as compactCamLine } from "../lib/public-api/markdown";
import { serializeCam } from "../lib/public-api/serialize";
import { SITE_URL } from "../lib/site";
import type { Cam } from "../lib/types";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const BLACK_FOREST_STALE = "https://www.bigwhite.com/sites/default/files/blackforest_505.jpg";
const BLACK_FOREST_STABLE = `${SITE_URL}/cam-frames/big-white/blackforest`;
const OTHER_IMG = "https://cams.example/summit.jpg";

function makeCam(patch: Partial<Cam> = {}): Cam {
  return {
    id: "bw-blackforest", resort_id: "big-white", name: "Black Forest", elevation: "5643",
    embed_type: "image", embed_url: BLACK_FOREST_STALE, youtube_id: null, is_active: true,
    auto_disabled: false, consecutive_failures: 0, last_checked_at: "2026-12-23T12:00:00Z",
    created_at: "2026-01-01T00:00:00Z", ...patch,
  };
}

function activeBigWhiteRows(): Array<{ url: string; stem: string }> {
  const csv = readFileSync(join(__dirname, "..", "data", "cams.csv"), "utf8");
  return csv.split(/\r?\n/).flatMap((line) => {
    const cols = line.split(",");
    if (cols[0] !== "big-white" || cols[6] !== "true") return [];
    const match = (cols[4] ?? "").match(/^https:\/\/www\.bigwhite\.com\/sites\/default\/files\/([a-z0-9]+)_\d{1,9}\.jpg$/);
    assert.ok(match, `unexpected active Big White CSV URL: ${cols[4]}`);
    return [{ url: cols[4], stem: match[1] }];
  });
}

test("active Big White CSV cams resolve to stable frames, listing source, and no capture time", () => {
  const rows = activeBigWhiteRows();
  assert.equal(rows.length, 12);
  assert.equal(new Set(rows.map((r) => r.stem)).size, 12);
  for (const { url, stem } of rows) {
    const expected = `${SITE_URL}/cam-frames/big-white/${stem}`;
    const cam = makeCam({ embed_url: url, still_url: "https://archive.example/old.jpg", still_captured_at: "2026-10-01T00:00:00Z" });
    assert.equal(bigWhiteFrameUrl(url), expected);
    assert.equal(camEmbedSrc(cam), expected);
    assert.equal(bigWhiteSourceUrl(cam), BIG_WHITE_PAGE);
    assert.deepEqual(providerStill(cam), { cam, src: expected, label: "Camera still", capturedAt: null });
    assert.equal(cameraPreview(cam)?.src, expected);
    assert.equal(cameraPreview(cam)?.capturedAt, null);
    assert.equal(structuredDataStill(cam), expected);
    const out = serializeCam(cam, { slug: "big-white" });
    assert.equal(out.stillUrl, expected);
    assert.equal(out.capturedAt, null);
    assert.equal(out.sourceUrl, BIG_WHITE_PAGE);
    const line = compactCamLine(out);
    assert.ok(line.includes(`still: ${expected}`) && line.includes(`source: ${BIG_WHITE_PAGE}`) && !line.includes("sites/default/files/"));
  }
});

test("non-image types, unreviewed URLs, health gates, and other providers keep existing behavior", () => {
  const withQuery = `${BLACK_FOREST_STALE}?v=1`;
  const other = makeCam({ embed_url: OTHER_IMG });
  const link = makeCam({ embed_type: "link" });
  const yt = makeCam({ embed_type: "youtube", youtube_id: "dQw4w9WgXcQ" });
  assert.equal(bigWhiteSourceUrl(makeCam()), BIG_WHITE_PAGE);
  for (const cam of [link, makeCam({ embed_type: "iframe" }), yt, makeCam({ embed_url: withQuery }), other]) {
    assert.equal(bigWhiteSourceUrl(cam), null);
  }
  assert.equal(camEmbedSrc(link), BLACK_FOREST_STALE);
  assert.equal(camEmbedSrc(makeCam({ embed_url: withQuery })), withQuery);
  assert.equal(camEmbedSrc(other), OTHER_IMG);
  assert.equal(providerStill(makeCam({ embed_url: "http://www.bigwhite.com/sites/default/files/blackforest_505.jpg" })), null);
  assert.equal(providerStill(link), null);
  assert.equal(providerStill(other)?.src, OTHER_IMG);
  assert.equal(structuredDataStill(makeCam({ consecutive_failures: 1 })), null);
  assert.equal(serializeCam(link, { slug: "big-white" }).sourceUrl, BLACK_FOREST_STALE);
  assert.equal(serializeCam(makeCam({ embed_url: withQuery }), { slug: "big-white" }).sourceUrl, withQuery);
  assert.equal(serializeCam(yt, { slug: "big-white" }).sourceUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(serializeCam(other, { slug: "other" }).sourceUrl, OTHER_IMG);
});

test("rendered components use stable Big White frames and validate external links", () => {
  const embed = renderToStaticMarkup(createElement(CamEmbed, { cam: makeCam(), resortSlug: "big-white", variant: "tile" }));
  assert.ok(embed.includes(`src="${BLACK_FOREST_STABLE}"`) && !embed.includes("sites/default/files/"));
  assert.ok(renderToStaticMarkup(createElement(CamEmbed, { cam: makeCam({ embed_type: "link", embed_url: "https://cams.example/summit" }), resortSlug: "other", variant: "tile" })).includes('href="https://cams.example/summit"'));
  const bad = renderToStaticMarkup(createElement(CamEmbed, { cam: makeCam({ embed_type: "link", embed_url: "javascript:alert(1)" }), resortSlug: "other", variant: "tile" }));
  assert.ok(!bad.includes("href=") && bad.includes("Camera unavailable"));
  const player = renderToStaticMarkup(createElement(CamPlayer, { cam: makeCam(), resortSlug: "big-white", resortName: "Big White Ski Resort", index: 0 }));
  assert.ok(player.includes('src="/images/cam-placeholder.jpg"') && !player.includes("sites/default/files/"));
  assert.ok(!renderToStaticMarkup(createElement(LiveWebcams, { cams: [makeCam()], resortCount: 318 })).includes("sites/default/files/"));
});
