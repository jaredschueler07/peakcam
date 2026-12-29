import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CameraFrame } from "../components/cam/CameraFrame";
import { isTrustedBrownriceEmbed, isTrustedCamStreamerEmbed } from "../lib/cam-url";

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
  for (const src of [peak.slice(0, -1), peak + "a", peak + "?v=1", peak + "#x", peak + "/", peak.replace("embed", "other"), "https://player.brownrice.com/snapshot/demo"]) {
    assert.equal(isTrustedCamStreamerEmbed(src), false);
    assert.match(render(src), /referrerPolicy="no-referrer"/i);
  }
  for (const host of ["user@camstreamer.com", "camstreamer.com.example.org", "camstreamer.com:8443"]) {
    const src = peak.replace("camstreamer.com", host);
    assert.equal(isTrustedCamStreamerEmbed(src), false);
    assert.equal(render(src), "");
  }
});

test("exact canonical Brownrice live embeds receive only the embedding origin without extra permissions", () => {
  const urls = [
    "https://player.brownrice.com/embed/a",
    "https://live1.brownrice.com/embed/Cam_01-North",
    "https://live2.brownrice.com/embed/" + "A".repeat(80),
    "https://live3.brownrice.com/embed/demo_3",
    "https://live4.brownrice.com/embed/demo-4",
  ];
  for (const src of urls) {
    assert.equal(isTrustedBrownriceEmbed(src), true);
    assert.equal(isTrustedCamStreamerEmbed(src), false);
    const html = render(src);
    assert.match(html, /referrerPolicy="strict-origin"/i);
    assert.match(html, /allow="autoplay; fullscreen"/);
    assert.match(html, /sandbox="allow-scripts allow-same-origin"/);
  }
});

test("the Brownrice referrer exception excludes invalid paths, canonicalization variants, credentials and other hosts", () => {
  const base = "https://player.brownrice.com/embed/demo";
  const sameOriginRejected = [
    "https://player.brownrice.com/embed/",
    "https://player.brownrice.com/embed/" + "a".repeat(81),
    base + "?autoplay=1",
    base + "?",
    base + "#top",
    base + "#",
    base + "/",
    base + "/snapshot",
    base + ".jpg",
    base + "%201",
    "https://player.brownrice.com/snapshot/demo",
    "https://player.brownrice.com/",
    "https://player.brownrice.com:443/embed/demo",
    "HTTPS://player.brownrice.com/embed/demo",
    "https://PLAYER.brownrice.com/embed/demo",
    " " + base,
    base + " ",
    base + "\n",
  ];
  for (const src of sameOriginRejected) {
    assert.equal(isTrustedBrownriceEmbed(src), false);
    const html = render(src);
    assert.match(html, /referrerPolicy="no-referrer"/i);
    assert.match(html, /allow="autoplay; fullscreen"/);
    assert.match(html, /sandbox="allow-scripts allow-same-origin"/);
  }
  const blockedUrls = [
    "http://player.brownrice.com/embed/demo",
    "https://user@player.brownrice.com/embed/demo",
    "https://user:pass@player.brownrice.com/embed/demo",
    "https://player.brownrice.com.example.org/embed/demo",
    "https://player.brownrice.com:8443/embed/demo",
  ];
  for (const src of blockedUrls) {
    assert.equal(isTrustedBrownriceEmbed(src), false);
    assert.equal(render(src), "");
  }
  const otherBrownriceHosts = [
    "https://sub.player.brownrice.com/embed/demo",
    "https://live0.brownrice.com/embed/demo",
    "https://live5.brownrice.com/embed/demo",
    "https://www.brownrice.com/embed/demo",
    "https://brownrice.com/embed/demo",
  ];
  for (const src of otherBrownriceHosts) {
    assert.equal(isTrustedBrownriceEmbed(src), false);
    const html = render(src);
    assert.ok(html === "" || /referrerPolicy="no-referrer"/i.test(html));
  }
});

const wolfCreekBase = "https://live2.brownrice.com/embed/wolfcreektreasure&em=1";

test("the reviewed Wolf Creek Base Brownrice URL receives only the embedding origin without extra permissions", () => {
  assert.equal(isTrustedBrownriceEmbed(wolfCreekBase), true);
  assert.equal(isTrustedCamStreamerEmbed(wolfCreekBase), false);
  const html = render(wolfCreekBase);
  assert.match(html, /src="https:\/\/live2\.brownrice\.com\/embed\/wolfcreektreasure&amp;em=1"/);
  assert.match(html, /referrerPolicy="strict-origin"/i);
  assert.match(html, /allow="autoplay; fullscreen"/);
  assert.match(html, /sandbox="allow-scripts allow-same-origin"/);
});

test("Wolf Creek’s literal path is the only Brownrice suffix exception", () => {
  for (const src of [
    wolfCreekBase.replace("live2.", "player."),
    wolfCreekBase.replace("treasure", "summit"),
    wolfCreekBase.replace("treasure", "TREASURE"),
    wolfCreekBase.replace("&em=1", "?em=1"),
    wolfCreekBase.replace("&", "%26"),
    wolfCreekBase.replace("em=1", "em=0"),
    wolfCreekBase + "&em=1",
    wolfCreekBase + "/",
    wolfCreekBase + "?v=1",
    wolfCreekBase + "#x",
    wolfCreekBase + "\n",
    wolfCreekBase.replace(".com/", ".com:443/"),
  ]) {
    assert.equal(isTrustedBrownriceEmbed(src), false);
    assert.match(render(src), /referrerPolicy="no-referrer"/i);
  }
  assert.equal(render(wolfCreekBase.replace("live2.", "user@live2.")), "");
});
