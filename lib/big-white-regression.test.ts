import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseBigWhiteFrames } from "./big-white.mjs";

function panel(suffix: string, stem: string, digits: string): string {
  return `<article about="/mountain-conditions/webcams/${suffix}" class="webcam-panel"><img src="/sites/default/files/${stem}_${digits}.jpg" /></article>`;
}

describe("parseBigWhiteFrames regressions", () => {
  it("closes HTML5 comment-end-bang (--!>) comments before subsequent panels", () => {
    const html = `<!-- fake ${panel("village-centre", "village", "1")} --!>${panel("cliff", "cliff", "9")}`;
    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      cliff: "https://www.bigwhite.com/sites/default/files/cliff_9.jpg",
    });
  });

  it("recovers after unclosed template inside noscript", () => {
    const html = `<noscript><template>${panel("village-centre", "village", "1")}</noscript>${panel("cliff", "cliff", "9")}`;
    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      cliff: "https://www.bigwhite.com/sites/default/files/cliff_9.jpg",
    });
  });

  it("recovers after unclosed noscript inside template", () => {
    const html = `<template><noscript>${panel("village-centre", "village", "1")}</template>${panel("bullet", "bullet", "7")}`;
    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      bullet: "https://www.bigwhite.com/sites/default/files/bullet_7.jpg",
    });
  });

  it("marks a panel conflicted when an img duplicates src with a non-matching first value", () => {
    const html = [
      `<article about="/mountain-conditions/webcams/village-centre" class="webcam-panel"><img src="/sites/default/files/village_1.jpg" /><img src="https://evil.example/a.jpg" src="/sites/default/files/village_2.jpg" /></article>`,
      `<article about="/mountain-conditions/webcams/cliff" class="webcam-panel"><img src="https://evil.example/a.jpg" src="/sites/default/files/cliff_2.jpg" /><img src="/sites/default/files/cliff_1.jpg" /></article>`,
      panel("bullet", "bullet", "3"),
    ].join("\n");
    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      bullet: "https://www.bigwhite.com/sites/default/files/bullet_3.jpg",
    });
  });

  it("handles uppercase tags/attrs, ASCII whitespace around =, and rejects NBSP class delimiters", () => {
    const html = [
      `<ARTICLE ABOUT = "/mountain-conditions/webcams/easy-street-3" CLASS = "\tfoo\nwebcam-panel\fbar\r"><IMG SRC = "/sites/default/files/hwy33_42.jpg" /></ARTICLE>`,
      `<article about="/mountain-conditions/webcams/cliff" class="foo\u00a0webcam-panel"><img src="/sites/default/files/cliff_1.jpg" /></article>`,
      `<article about="/mountain-conditions/webcams/bullet" about class="webcam-panel"><img src="/sites/default/files/bullet_2.jpg" /></article>`,
      `<article about="/mountain-conditions/webcams/pow" class="webcam-panel" class><img src="/sites/default/files/powpow_3.jpg" /></article>`,
      `<SCRIPT>const x = "${panel("village-centre", "village", "4")}";</SCRIPT>${panel("westridge", "westridge", "5")}`,
    ].join("\n");
    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      hwy33: "https://www.bigwhite.com/sites/default/files/hwy33_42.jpg",
      westridge: "https://www.bigwhite.com/sites/default/files/westridge_5.jpg",
    });
  });

  it("handles deeply alternating template/noscript markup in linear time", () => {
    const crossNested =
      "<noscript><template>".repeat(10_000) +
      "</noscript>".repeat(10_000) +
      panel("tube-park-0", "tubepark", "8");
    assert.deepStrictEqual(parseBigWhiteFrames(crossNested), {
      tubepark: "https://www.bigwhite.com/sites/default/files/tubepark_8.jpg",
    });

    const mismatched =
      "<template>".repeat(10_000) +
      "</noscript>".repeat(10_000) +
      "</template>".repeat(10_000) +
      panel("tube-park-0", "tubepark", "8");
    assert.deepStrictEqual(parseBigWhiteFrames(mismatched), {
      tubepark: "https://www.bigwhite.com/sites/default/files/tubepark_8.jpg",
    });
  });
});
