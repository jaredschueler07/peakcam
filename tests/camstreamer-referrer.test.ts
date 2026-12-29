import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CameraFrame } from "../components/cam/CameraFrame";
import { isTrustedCamStreamerEmbed } from "../lib/cam-url";

const peak = "https://camstreamer.com/embed/CGe2VBFnva0Xtz4cUkELesjftjTPM4nEJIByGTj7";
const render = (src: string) => renderToStaticMarkup(createElement(CameraFrame, { src, title: "Bear Peak", className: "frame" }));

test("Bear Peak's YouTube redirect and the direct Base player receive only the embedding origin", () => {
  for (const src of [peak, "https://www.youtube.com/embed/f_OUEF4csuo?autoplay=1&mute=1"]) {
    const html = render(src);
    assert.match(html, /referrerPolicy="strict-origin"/i);
    assert.match(html, /allow="autoplay; encrypted-media; fullscreen; picture-in-picture"/);
    assert.match(html, /sandbox="allow-scripts allow-same-origin"/);
  }
});

test("the referrer exception excludes other paths, query strings, credentials and origins", () => {
  for (const src of [peak.slice(0, -1), peak + "a", peak + "?v=1", peak + "#x", peak + "/", peak.replace("embed", "other"), "https://player.brownrice.com/embed/demo"]) {
    assert.equal(isTrustedCamStreamerEmbed(src), false);
    assert.match(render(src), /referrerPolicy="no-referrer"/i);
  }
  for (const host of ["user@camstreamer.com", "camstreamer.com.example.org", "camstreamer.com:8443"]) {
    const src = peak.replace("camstreamer.com", host);
    assert.equal(isTrustedCamStreamerEmbed(src), false);
    assert.equal(render(src), "");
  }
});
