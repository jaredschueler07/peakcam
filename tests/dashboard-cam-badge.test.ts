import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderWithRouter } from "./helpers/render-with-router";
import { DashboardFeed, DashboardWidget } from "../components/dashboard/DashboardWidget";
import type { Cam, ResortWithData, WidgetConfig } from "../lib/types";

const CHECKED = "2026-12-08T12:00:00Z";
const WIDGET: WidgetConfig = { id: "id-x", type: "resort", x: 0, y: 0, w: 4, h: 3 };

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1", resort_id: "r", name: "Summit", elevation: null, embed_type: "youtube", embed_url: null, youtube_id: "abcdefghijk",
    is_active: true, consecutive_failures: 0, auto_disabled: false, last_checked_at: CHECKED, created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

const RESORT = {
  id: "r", name: "Testline Peak", slug: "testline-peak", state: "CO", country: "US", region: "Colorado Rockies", lat: 39.6, lng: -106.4, website_url: null, cam_page_url: null,
  cond_rating: "fair", snotel_station_id: null, x_url: null, facebook_url: null, instagram_url: null, is_active: true, created_at: "2026-01-01T00:00:00Z", snow_report: null, cams: [],
} as ResortWithData;

/** After an explicit request the existing health and viewport behavior still applies. */
function render(_t: TestContext, c: Cam, onScreen: boolean): string {
  return renderWithRouter(createElement(DashboardFeed, { cam: c, inView: onScreen, active: onScreen }));
}

test("dashboard resort and camera widgets need a click even when visible", () => {
  const scope = globalThis as { window?: unknown };
  const had = "window" in scope;
  const before = scope.window;
  scope.window = {};
  try {
    for (const c of [cam(), cam({ embed_type: "iframe", embed_url: IPCAMLIVE }),
      cam({ embed_type: "iframe", embed_url: "https://rtsp.me/embed/view" }),
      cam({ embed_type: "image", embed_url: "https://test.example/a.jpg" })]) {
      for (const html of [
        renderWithRouter(createElement(DashboardWidget, { widget: WIDGET, resolved: { kind: "resort", resort: RESORT, snow: null, cams: [c] } })),
        renderWithRouter(createElement(DashboardWidget, { widget: { ...WIDGET, type: "cam" }, resolved: { kind: "cam", resort: RESORT, cam: c } })),
      ]) {
        assert.match(html, /Load camera/);
        assert.doesNotMatch(html, /<iframe|<img|ytimg|ipcamlive|rtsp\.me/);
      }
    }
  } finally {
    if (had) scope.window = before;
    else delete scope.window;
  }
});

/** The corner badge of the cam tile: its text, and whether it carries the pulsing dot. */
function badge(html: string): { text: string; pulse: boolean } | null {
  const match = html.match(/<span class="absolute left-2 top-2[^"]*">(.*?)<\/span>(?=<div|<\/div>)/);
  if (!match) return null;
  return { text: match[1].replace(/<[^>]+>/g, "").trim(), pulse: /livePulse/.test(match[1]) };
}

const IPCAMLIVE = "https://g1.ipcamlive.com/player/player.php?alias=conejo";

test("a mounted player says Live, with the dot, only when its last health check passed", (t) => {
  const healthy = render(t, cam(), true);
  assert.match(healthy, /<iframe[^>]+youtube\.com\/embed\/abcdefghijk/, "the player is mounted");
  assert.deepEqual(badge(healthy), { text: "Live", pulse: true });
  // Reduced motion: the dot is there and does not pulse.
  assert.match(healthy, /motion-safe:animate-\[livePulse_2s_ease-in-out_infinite\]/);
  assert.doesNotMatch(healthy, /class="[^"]*(?<!:)animate-livePulse/);
});

test("a mounted player that failed its last check, or was never checked, gets no Live pill and no dot", (t) => {
  for (const over of [{ consecutive_failures: 1 }, { consecutive_failures: 2 }, { last_checked_at: null }]) {
    const html = render(t, cam(over), true);
    assert.match(html, /<iframe[^>]+youtube\.com\/embed\/abcdefghijk/, "the player is still mounted: degraded, not hidden");
    assert.equal(badge(html), null, JSON.stringify(over));
    assert.doesNotMatch(html, />Live</);
    assert.doesNotMatch(html, /livePulse/);
  }
});

test("an operator's still is a Still and a poster is a Preview: neither pulses, whatever the probe said", (t) => {
  const image = render(t, cam({ embed_type: "image", youtube_id: null, embed_url: "https://cams.example.com/a.jpg" }), true);
  assert.deepEqual(badge(image), { text: "Still", pulse: false });
  assert.doesNotMatch(image, />Auto</);
  // A provider snapshot behind an iframe player (ipcamlive): the tile shows the still, not the player.
  const snapshot = render(t, cam({ embed_type: "iframe", youtube_id: null, embed_url: IPCAMLIVE }), true);
  assert.doesNotMatch(snapshot, /<iframe/);
  assert.deepEqual(badge(snapshot), { text: "Still", pulse: false });
  // Off screen a YouTube cam shows its poster.
  const poster = render(t, cam(), false);
  assert.doesNotMatch(poster, /<iframe/);
  assert.deepEqual(badge(poster), { text: "Preview", pulse: false });
  for (const html of [image, snapshot, poster]) assert.doesNotMatch(html, /livePulse/);
});
