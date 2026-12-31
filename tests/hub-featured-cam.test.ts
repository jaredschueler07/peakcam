import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HubFeaturedCam } from "../components/hubs/HubFeaturedCam";
import type { Cam } from "../lib/types";

// review r3-5 (audit #9): the hub's featured tile said "Load live feed" and announced "Load the live … cam"
// for every cam, while the badge it shows once opened was already gated on the health check.

const CHECKED = "2026-12-08T12:00:00Z";

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1", resort_id: "r", name: "Peak 8 Summit", elevation: null, embed_type: "youtube", embed_url: null, youtube_id: "abcdefghijk",
    is_active: true, consecutive_failures: 0, auto_disabled: false, last_checked_at: CHECKED, created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

const render = (c: Cam) => renderToStaticMarkup(createElement(HubFeaturedCam, { cam: c, resortSlug: "breckenridge", resortName: "Breckenridge" }));

test("the featured camera name comes from the visible resort, view and action", () => {
  const html = render(cam());
  assert.doesNotMatch(html, /<button[^>]*aria-label=/);
  assert.match(html, /<button[^>]*>.*Breckenridge.*Peak 8 Summit.*Load (?:live )?feed<\/span>.*<\/button>/s);
  assert.match(html, />Load live feed<\/span>/);
});

test("a featured cam that failed its last check, or has never been checked, is offered without the word live", () => {
  for (const over of [{ consecutive_failures: 1 }, { consecutive_failures: 2 }, { auto_disabled: true }, { last_checked_at: null }]) {
    const html = render(cam(over));
    assert.doesNotMatch(html, /<button[^>]*aria-label=/);
    assert.match(html, /<button[^>]*>.*Breckenridge.*Peak 8 Summit.*Load (?:live )?feed<\/span>.*<\/button>/s);
    assert.match(html, />Load feed<\/span>/, JSON.stringify(over));
    assert.doesNotMatch(html, /live/i, JSON.stringify(over));
    // Degraded, not hidden: the poster and the button are still there.
    assert.match(html, /src="\/images\/cam-placeholder.jpg"/);
    assert.doesNotMatch(html, /ytimg|<iframe/);
  }
});

test("the tile's live wording, button and opened badge share one condition, which a failed poster turns off", () => {
  const source = readFileSync(join(__dirname, "..", "components", "hubs", "HubFeaturedCam.tsx"), "utf8");
  assert.match(source, /const live = camLive\(cam\) === true && !posterFailed;/);
  assert.match(source, /\{live \? "Load live feed" : "Load feed"\}/);
  assert.match(source, /\{live && \(/);
});
