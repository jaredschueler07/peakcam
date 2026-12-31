import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CamTimelineStrip } from "../components/resort/CamTimelineStrip";

test("multiple camera strips have unique labels and show actual capture times without claiming a fixed interval", () => {
  const strips = ["lodge", "peak"].map((camId) => {
    const frames = ["2026-12-30T23:31:12Z", "2026-12-31T00:00:23Z"].map((capturedAt, id) => ({
      id, camId, capturedAt, url: "/frame.jpg", snow24hAtCapture: 8, keeper: true,
    }));
    return createElement(CamTimelineStrip, {
      key: camId, cams: [], timeline: { camId, hours: 24, frames, lastStorm: frames[1] },
    });
  });
  const html = renderToStaticMarkup(createElement(Fragment, null, ...strips));
  const labels = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(labels.length, 4);
  assert.equal(new Set(labels).size, labels.length);
  for (const id of labels) assert.ok(html.includes('<h3 id="' + id + '"'));
  assert.equal(html.match(/2 frames/g)?.length, 2);
  assert.doesNotMatch(html, /every \d+ h/i);
  assert.match(html, /2026-12-30T23:31:12Z/);
  assert.match(html, /2026-12-31T00:00:23Z/);
});
