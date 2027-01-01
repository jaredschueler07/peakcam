import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CameraFrame } from "../components/cam/CameraFrame";
import { cameraFrameSrc } from "../lib/cam-url";
import cameraOrigins from "../lib/cam-frame-origins.json";
import config from "../next.config";

test("only reviewed provider origins are framed, including the exact Ski Cooper port", () => {
  for (const src of ["https://rtsp.me/embed/view", "https://skicooper.com:8443/cam", "https://www.youtube.com/embed/abcdefghijk"]) {
    const html = renderToStaticMarkup(createElement(CameraFrame, { src, title: "Summit", className: "cam" }));
    assert.match(html, /sandbox="allow-scripts allow-same-origin"/);
    assert.doesNotMatch(html, /clipboard|gyroscope|accelerometer|allow-top-navigation|allow-popups|allow-forms|allow-downloads/);
  }
  for (const src of ["https://rtsp.me.example.org/", "https://user@rtsp.me/", "http://rtsp.me/", "https://skicooper.com/", "https://www.youtube.com/", "https://www.peakcam.io/"]) {
    assert.equal(cameraFrameSrc(src), null);
    assert.equal(renderToStaticMarkup(createElement(CameraFrame, { src, title: "Summit", className: "cam" })), "");
  }
});

test("the enforced CSP follows the player list and the public optimizer has no remote providers", async () => {
  const headers = (await config.headers!()).flatMap((entry) => entry.headers);
  const policy = headers.find((h) => h.key === "Content-Security-Policy")!.value;
  assert.equal(policy.split("; ").find((rule) => rule.startsWith("frame-src ")), "frame-src " + cameraOrigins.join(" "));
  assert.deepEqual(config.images?.remotePatterns, []);
  assert.match(readFileSync("app/account/page.tsx", "utf8"), /<Image unoptimized referrerPolicy="no-referrer"/);
});

test("PostHog does not resume identified profiles, collect page text or send signup domains", () => {
  const provider = readFileSync("lib/posthog.tsx", "utf8");
  assert.match(provider, /persistence: "memory"/);
  assert.match(provider, /person_profiles: "never"/);
  assert.match(provider, /autocapture: false/);
  assert.match(provider, /disable_session_recording: true/);
  assert.doesNotMatch(provider + readFileSync("components/auth/AuthForm.tsx", "utf8"), /PostHogAuthSync|\.identify\(|email_domain/);
});

test("PostHog skips remote configuration and sanitizes outgoing events", () => {
  const provider = readFileSync("lib/posthog.tsx", "utf8");
  const options = provider.match(/^\s*posthog\.init\(POSTHOG_KEY, \{([\s\S]*?)^\s*\}\);/m)?.[1];
  assert.ok(options, "expected PostHog initialization options");
  assert.match(options, /^\s*advanced_disable_flags: true,/m);
  assert.match(options, /^\s*before_send: sanitizeCaptureEvent,/m);
});
